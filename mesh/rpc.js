import { LEGACY_COORDINATION_SYMBOL, MESH_ISOLATED_SYMBOL, LEGACY_HANDOFF_STATE_SYMBOL, MAX_BOUNDED_SESSIONS, MAX_MESH_LEASE_TTL_MS, MESH_SYMBOL, MIN_MESH_LEASE_TTL_MS } from "./constants.js";
import { getActiveMeshHandoff } from "./handoff.js";
import { canonicalMeshDirectory, getMeshState, isRecord, strictLeaseScope, strictMeshDirectory } from "./internal.js";
import { MeshLeaseCapacityError, acquireSessionLease, getBlockingSessionLease, isSessionRemediating, isSessionWaitingOnUser } from "./lease.js";
import { MESH_STATE_RPC_DEFINITION } from "./rpc-definition.js";
// ---------------------------------------------------------------------------
// 7. V2.2.7+ Startup-Safe Cross-Process RPC Helper
// ---------------------------------------------------------------------------
/** Expiry timestamps of remote interaction lease releases (keeps the Map value a plain callable). */
const remoteLeaseExpiry = new WeakMap();
export async function callMeshRpcResult(input) {
    if (typeof input.rpcGetter !== "function")
        return { ok: false, code: "unavailable" };
    const signal = input.signal;
    if (signal?.aborted)
        return { ok: false, code: "cancelled" };
    const timeoutMs = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
        ? input.timeoutMs
        : 1200;
    let timer;
    let onAbort;
    // Internal controller: the peer sees only this signal and it is aborted on
    // timeout, cancellation and finalization (cooperative handlers only).
    const controller = new AbortController();
    try {
        let fn;
        try {
            // Peer plugin not installed or still loading (v2.2.7+) degrades to standalone mode.
            fn = input.rpcGetter(input.contract)?.[input.method];
        }
        catch {
            return { ok: false, code: "unavailable" };
        }
        if (typeof fn !== "function")
            return { ok: false, code: "unavailable" };
        const callOptions = input.target === "server"
            ? { signal: controller.signal }
            : // An explicit (even invalid/empty) directory is always forwarded so the host rejects it;
                // only an omitted directory means legacy no-location.
                {
                    ...(input.directory !== undefined ? { location: { directory: input.directory } } : {}),
                    signal: controller.signal,
                };
        const cancelNow = (resolve) => {
            controller.abort();
            resolve({ kind: "cancelled" });
        };
        const outcome = await Promise.race([
            Promise.resolve()
                .then(() => fn(input.payload, callOptions))
                .then((value) => ({ kind: "value", value }), (error) => ({ kind: "error", error })),
            new Promise((resolve) => {
                timer = setTimeout(() => {
                    controller.abort();
                    resolve({ kind: "timeout" });
                }, timeoutMs);
                // The deadline is awaited: it must stay ref'd so a zero-handle process still settles
                // the race; `finally` always clears it.
            }),
            new Promise((resolve) => {
                if (!signal)
                    return;
                onAbort = () => cancelNow(resolve);
                signal.addEventListener("abort", onAbort, { once: true });
                // An abort between the initial check and listener installation fires no event.
                if (signal.aborted)
                    cancelNow(resolve);
            }),
        ]);
        if (outcome.kind === "timeout")
            return { ok: false, code: "timeout" };
        if (outcome.kind === "cancelled")
            return { ok: false, code: "cancelled" };
        if (outcome.kind === "error") {
            const raw = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
            return { ok: false, code: "error", message: raw.slice(0, 200) };
        }
        if (input.validate && !input.validate(outcome.value))
            return { ok: false, code: "invalid_output" };
        return { ok: true, value: outcome.value };
    }
    finally {
        if (timer !== undefined)
            clearTimeout(timer);
        if (signal && onAbort)
            signal.removeEventListener("abort", onAbort);
        // Signal the underlying operation on every exit path (no-op if already aborted).
        if (!controller.signal.aborted)
            controller.abort();
    }
}
export async function callMeshRpc(input) {
    const result = await callMeshRpcResult(input);
    return result.ok ? result.value : undefined;
}
function validRpcToken(value, max) {
    if (typeof value !== "string" || value.length === 0 || value.length > max)
        return false;
    for (let i = 0; i < value.length; i++) {
        const c = value.charCodeAt(i);
        if (c <= 0x1f || c === 0x7f)
            return false;
    }
    return true;
}
/** Legacy calls without a location stay compatible; an explicit location must match the host. */
function rpcLocationMatches(hostDir, callOptions) {
    const location = isRecord(callOptions) ? callOptions.location : undefined;
    const requested = isRecord(location) ? location.directory : undefined;
    if (requested === undefined)
        return true;
    const canonical = typeof requested === "string" ? strictMeshDirectory(requested) : undefined;
    if (canonical === undefined)
        return false;
    // Exact scope: a wildcard host rejects any explicit location; a scoped host needs an exact match.
    return hostDir !== "*" && canonical === hostDir;
}
/**
 * Owner admission: the handler's registered owner, or a genuinely registered ACTIVE
 * peer in the same canonical directory scope. No string allowlist.
 *
 * Residual risk (accepted V2 compatibility limitation): any plugin running in the
 * same process can self-register a peer ID via `registerMeshPeer`, so this is a
 * consistency/anti-spoof guard against unregistered or malformed owners, not an
 * authentication boundary between same-process plugins.
 */
function rpcOwnerAllowed(owner, hostOwner, hostDir) {
    if (owner === hostOwner)
        return true;
    for (const { descriptor, count } of getMeshState().peersByKey.values()) {
        if (count <= 0 || descriptor.id !== owner)
            continue;
        // Exact scope in both directions: a wildcard peer never gains admission to a scoped
        // host, and a wildcard host admits only wildcard peers.
        if (descriptor.directory === hostDir)
            return true;
    }
    return false;
}
function emitInteractionUpdated(reg, sessionID) {
    try {
        // Official surface first (`events.emit`); legacy top-level `emit` only as fallback.
        const events = reg?.events;
        const official = events?.emit;
        const receiver = typeof official === "function" ? events : reg;
        const emit = typeof official === "function" ? official : reg?.emit;
        if (typeof emit !== "function")
            return;
        const pending = emit.call(receiver, "updated", {
            sessionID,
            kind: "user_interaction",
        });
        if (pending && typeof pending.then === "function") {
            pending.then(undefined, () => { });
        }
    }
    catch {
        // Event publication is best-effort and must never fail the lease call.
    }
}
export async function registerMeshStateRpc(input) {
    if (typeof input.rpcRegister !== "function")
        return async () => { };
    const state = getMeshState();
    // Explicit invalid/relative directory must not widen to the global scope.
    const dir = input.directory === undefined ? canonicalMeshDirectory(undefined) : strictLeaseScope(input.directory);
    if (dir === undefined)
        return async () => { };
    const standbysByDir = (state.rpcStandbysByDir ??= new Map());
    const activeHostDir = state.rpcHostsByDir.has(dir)
        ? dir
        : dir === "*" && state.rpcHostsByDir.size === 1
            ? state.rpcHostsByDir.keys().next().value
            : dir !== "*" && state.rpcHostsByDir.has("*")
                ? "*"
                : undefined;
    if (activeHostDir !== undefined) {
        const candidate = {
            owner: input.owner,
            // Store the queued key so promotion re-resolves to the same host slot.
            directory: activeHostDir,
            rpcRegister: input.rpcRegister,
            disposed: false,
        };
        const queue = standbysByDir.get(activeHostDir) ?? [];
        queue.push(candidate);
        standbysByDir.set(activeHostDir, queue);
        return async () => {
            if (candidate.disposed)
                return;
            candidate.disposed = true;
            const list = standbysByDir.get(activeHostDir);
            if (list) {
                const idx = list.indexOf(candidate);
                if (idx >= 0)
                    list.splice(idx, 1);
                if (list.length === 0)
                    standbysByDir.delete(activeHostDir);
            }
            if (candidate.activeDispose) {
                const fn = candidate.activeDispose;
                candidate.activeDispose = undefined;
                await fn();
            }
        };
    }
    let reg;
    const hostEntry = {
        owner: input.owner,
        releaseAll: () => {
            for (const [k, rel] of state.remoteInteractionLeases) {
                if (k.startsWith(`${dir}::`)) {
                    state.remoteInteractionLeases.delete(k);
                    try {
                        rel();
                    }
                    catch { }
                }
            }
        },
    };
    const promoteStandbys = async () => {
        const queue = standbysByDir.get(dir);
        while (queue && queue.length > 0 && !state.rpcHostsByDir.has(dir)) {
            const next = queue.shift();
            if (!next || next.disposed)
                continue;
            if (queue.length === 0)
                standbysByDir.delete(dir);
            next.activeDispose = await registerMeshStateRpc({
                rpcRegister: next.rpcRegister,
                owner: next.owner,
                // The queued key may be the legacy "*" slot; re-enter via the omitted-directory path.
                directory: (next.directory ?? dir) === "*" ? undefined : (next.directory ?? dir),
            });
            if (next.disposed && next.activeDispose) {
                const fn = next.activeDispose;
                next.activeDispose = undefined;
                await fn();
            }
            else if (state.rpcHostsByDir.has(dir)) {
                break;
            }
        }
        if (queue && queue.length === 0 && standbysByDir.get(dir) === queue) {
            standbysByDir.delete(dir);
        }
    };
    state.rpcHostsByDir.set(dir, hostEntry);
    try {
        reg = await input.rpcRegister(MESH_STATE_RPC_DEFINITION, {
            sessionState: async (arg, callOptions) => {
                const sid = validRpcToken(arg?.sessionID, 256) && rpcLocationMatches(dir, callOptions) ? arg.sessionID : "";
                const waitingOnUser = sid ? isSessionWaitingOnUser(sid) : false;
                const remediating = sid ? isSessionRemediating(sid) : false;
                const blocker = sid ? getBlockingSessionLease(sid, "orchestration_dispatch") : undefined;
                const handoff = sid ? getActiveMeshHandoff(sid) : undefined;
                return {
                    waitingOnUser,
                    remediating,
                    ...(blocker ? { blockingOwner: blocker.owner, blockingKind: blocker.kind } : {}),
                    ...(handoff ? { activeHandoffId: handoff.handoffId } : {}),
                };
            },
            setInteractionLease: async (arg, callOptions) => {
                const sid = arg?.sessionID;
                if (!validRpcToken(sid, 256) || !rpcLocationMatches(dir, callOptions))
                    return { ok: false };
                const owner = arg.owner === undefined ? input.owner : arg.owner;
                if (!validRpcToken(owner, 128) || !rpcOwnerAllowed(owner, input.owner, dir))
                    return { ok: false };
                const ttl = arg.ttlMs;
                if (ttl !== undefined && !(typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0))
                    return { ok: false };
                const leaseKey = `${dir}::${sid}::${owner}`;
                const existing = state.remoteInteractionLeases.get(leaseKey);
                let changed = false;
                if (existing) {
                    state.remoteInteractionLeases.delete(leaseKey);
                    try {
                        existing();
                    }
                    catch { }
                    changed = true;
                }
                if (arg?.active) {
                    let release;
                    try {
                        release = acquireSessionLease({
                            sessionID: sid,
                            owner,
                            kind: "user_interaction",
                            ttlMs: ttl,
                            reason: arg.reason,
                        });
                    }
                    catch (error) {
                        if (changed)
                            emitInteractionUpdated(reg, sid);
                        if (error instanceof MeshLeaseCapacityError)
                            return { ok: false };
                        throw error;
                    }
                    // HI-M05: fail closed at capacity. Only expired remote leases are pruned; a live one is never evicted.
                    const now = Date.now();
                    if (state.remoteInteractionLeases.size >= MAX_BOUNDED_SESSIONS) {
                        for (const [key, rel] of state.remoteInteractionLeases) {
                            const expiry = remoteLeaseExpiry.get(rel);
                            if (expiry !== undefined && expiry <= now) {
                                state.remoteInteractionLeases.delete(key);
                                try {
                                    rel();
                                }
                                catch { }
                            }
                        }
                        if (state.remoteInteractionLeases.size >= MAX_BOUNDED_SESSIONS) {
                            try {
                                release();
                            }
                            catch { }
                            if (changed)
                                emitInteractionUpdated(reg, sid);
                            return { ok: false };
                        }
                    }
                    const clampedTtl = typeof ttl === "number"
                        ? Math.min(MAX_MESH_LEASE_TTL_MS, Math.max(MIN_MESH_LEASE_TTL_MS, ttl))
                        : MAX_MESH_LEASE_TTL_MS;
                    remoteLeaseExpiry.set(release, now + clampedTtl);
                    state.remoteInteractionLeases.set(leaseKey, release);
                    changed = true;
                }
                if (changed)
                    emitInteractionUpdated(reg, sid);
                return { ok: true };
            },
        });
    }
    catch {
        if (state.rpcHostsByDir.get(dir) === hostEntry) {
            state.rpcHostsByDir.delete(dir);
        }
        // Standbys queued during the pending await must not be orphaned.
        try {
            await promoteStandbys();
        }
        catch { }
        if (!state.rpcHostsByDir.has(dir))
            hostEntry.releaseAll();
        return async () => { };
    }
    let disposed = false;
    return async () => {
        if (disposed)
            return;
        disposed = true;
        if (state.rpcHostsByDir.get(dir) === hostEntry) {
            state.rpcHostsByDir.delete(dir);
        }
        try {
            await reg?.dispose?.();
        }
        catch { }
        await promoteStandbys();
        if (!state.rpcHostsByDir.has(dir)) {
            hostEntry.releaseAll();
        }
    };
}
export function resetMeshStateForTests() {
    const g = globalThis;
    delete g[MESH_SYMBOL];
    delete g[MESH_ISOLATED_SYMBOL];
    delete g[LEGACY_COORDINATION_SYMBOL];
    delete g[LEGACY_HANDOFF_STATE_SYMBOL];
}

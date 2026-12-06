import { COORDINATION_SYMBOL, MESH_VERSION } from "./constants.js";
import { getMeshState, isRecord, ownData, strictLeaseScope, strictMeshDirectory } from "./internal.js";
/** Safe read of the coordination slot: never throws, never invokes foreign accessors. */
function readCoordinationSlot() {
    try {
        const value = globalThis[COORDINATION_SYMBOL];
        return value === undefined || value === null ? { present: false } : { present: true, value };
    }
    catch {
        return { present: true, value: undefined };
    }
}
/** Plain, extensible, non-Proxy object whose guardian/smartQuestions keys are absent or own writable data. */
function isUsableLegacyRoot(value) {
    if (!isRecord(value) || !Object.isExtensible(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        return false;
    for (const key of ["guardian", "smartQuestions"]) {
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (desc && (!("value" in desc) || desc.writable !== true || desc.configurable !== true))
            return false;
    }
    return true;
}
/**
 * Mirrors peers into the shared `opencode.coordination.v1` slot read by Guardian/SmartQuestions
 * (R36). A cross-plugin coordination slot, not a Hi wire version; its `version: 1` is that contract's.
 */
function syncCoordinationRegistry(state) {
    const g = globalThis;
    const slot = readCoordinationSlot();
    // Foreign/frozen/Proxy/throwing slot: ignore and never mutate.
    if (slot.present && !isUsableLegacyRoot(slot.value))
        return;
    let hasGuardian = false;
    let hasSmartQuestions = false;
    for (const { descriptor, count } of state.peersByKey.values()) {
        if (count <= 0)
            continue;
        if (descriptor.id === "opencode-guardian" || descriptor.capabilities.includes("policy.gate")) {
            hasGuardian = true;
        }
        if (descriptor.id === "opencode-smart-questions" || descriptor.capabilities.includes("interaction.ask")) {
            hasSmartQuestions = true;
        }
    }
    if (!hasGuardian && !hasSmartQuestions) {
        if (slot.present) {
            const existing = slot.value;
            delete existing.guardian;
            delete existing.smartQuestions;
            if (Object.keys(existing).length === 0) {
                try {
                    delete g[COORDINATION_SYMBOL];
                }
                catch { }
            }
        }
        return;
    }
    let root;
    if (slot.present) {
        root = slot.value;
    }
    else {
        root = {};
        try {
            g[COORDINATION_SYMBOL] = root;
        }
        catch {
            return;
        }
    }
    if (hasGuardian) {
        root.guardian = { version: 1, supportsHandoff: true };
    }
    else {
        delete root.guardian;
    }
    if (hasSmartQuestions) {
        root.smartQuestions = { version: 1, mainAgentOnly: true, supportsAutoSelect: true };
    }
    else {
        delete root.smartQuestions;
    }
}
// ---------------------------------------------------------------------------
// 1. Peer & Capability Discovery
// ---------------------------------------------------------------------------
// HI-M06H: structural deep clone of plain data (arrays/plain objects); other values pass through.
function cloneValue(value, depth = 0) {
    if (depth > 16 || value === null || typeof value !== "object")
        return value;
    if (Array.isArray(value))
        return value.map((v) => cloneValue(v, depth + 1));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        return value;
    const out = {};
    for (const [k, v] of Object.entries(value))
        out[k] = cloneValue(v, depth + 1);
    return out;
}
function cloneDescriptor(d) {
    return {
        ...d,
        capabilities: [...d.capabilities],
        ...(d.metadata ? { metadata: cloneValue(d.metadata) } : {}),
    };
}
function buildActivePeerView(handles, legacy) {
    const live = [...handles.values()];
    const capabilities = new Set();
    const onSessionForgets = new Set();
    if (legacy && legacy.count > 0 && legacy.descriptor.version === MESH_VERSION) {
        for (const cap of legacy.descriptor.capabilities)
            capabilities.add(cap);
        for (const cb of legacy.onSessionForgets)
            onSessionForgets.add(cb);
    }
    for (const h of live) {
        for (const cap of h.descriptor.capabilities)
            capabilities.add(cap);
        if (h.onSessionForget)
            onSessionForgets.add(h.onSessionForget);
    }
    const primary = live.length > 0 ? live[live.length - 1].descriptor : legacy.descriptor;
    return {
        descriptor: {
            ...primary,
            capabilities: [...capabilities],
        },
        onSessionForgets,
    };
}
function reconcileLegacyBaseline(entry) {
    if (!entry.legacy)
        return undefined;
    const handlesSize = entry.handles instanceof Map ? entry.handles.size : 0;
    // Reconcile against legacy disposers that decremented `entry.count` without updating `entry.legacy`.
    const liveCount = Math.min(entry.legacy.count, Math.max(0, entry.count - handlesSize));
    if (liveCount <= 0) {
        entry.legacy = undefined;
        return undefined;
    }
    entry.legacy.count = liveCount;
    return entry.legacy;
}
export function registerMeshPeer(input) {
    if (!input || typeof input.id !== "string" || !input.id.trim())
        return () => { };
    // Fail closed on wire version: only exact MESH_VERSION (or omitted) may register.
    if (input.version !== undefined && input.version !== MESH_VERSION)
        return () => { };
    const state = getMeshState();
    // Explicit invalid/relative directory is a no-op registration, never global "*".
    const dir = strictLeaseScope(input.directory);
    if (dir === undefined)
        return () => { };
    const key = `${dir}::${input.id}`;
    const existing = state.peersByKey.get(key);
    const handles = existing?.handles instanceof Map
        ? existing.handles
        : new Map();
    const legacy = existing && !(existing.handles instanceof Map) && existing.count > 0
        ? existing.descriptor.version === MESH_VERSION
            ? {
                count: existing.count,
                descriptor: existing.descriptor,
                onSessionForgets: new Set(existing.onSessionForgets ?? []),
            }
            : undefined // foreign/old-version baseline never contributes capabilities or callbacks
        : existing
            ? reconcileLegacyBaseline(existing)
            : undefined;
    const forgetCb = typeof input.onSessionForget === "function" ? input.onSessionForget : undefined;
    const descriptor = {
        id: input.id,
        version: input.version ?? MESH_VERSION,
        directory: dir,
        capabilities: [...new Set(input.capabilities)],
        ...(input.metadata ? { metadata: cloneValue(input.metadata) } : {}),
    };
    const token = Symbol("mesh-peer-handle");
    handles.set(token, { descriptor, onSessionForget: forgetCb });
    const derived = buildActivePeerView(handles, legacy);
    state.peersByKey.set(key, {
        descriptor: derived.descriptor,
        count: (legacy?.count ?? 0) + handles.size,
        onSessionForgets: derived.onSessionForgets,
        handles,
        ...(legacy ? { legacy } : {}),
    });
    syncCoordinationRegistry(state);
    let disposed = false;
    return () => {
        if (disposed)
            return;
        disposed = true;
        const current = state.peersByKey.get(key);
        if (!current)
            return;
        if (current.handles instanceof Map) {
            const liveLegacy = reconcileLegacyBaseline(current);
            current.handles.delete(token);
            const nextCount = (liveLegacy?.count ?? 0) + current.handles.size;
            if (nextCount > 0) {
                const nextView = buildActivePeerView(current.handles, liveLegacy);
                current.descriptor = nextView.descriptor;
                current.onSessionForgets = nextView.onSessionForgets;
                current.count = nextCount;
            }
            else {
                state.peersByKey.delete(key);
            }
        }
        else if (current.count > 1) {
            if (forgetCb)
                current.onSessionForgets?.delete(forgetCb);
            current.count -= 1;
        }
        else {
            state.peersByKey.delete(key);
        }
        syncCoordinationRegistry(state);
    };
}
export function getMeshPeers(options) {
    const state = getMeshState();
    let targetDir;
    if (options?.directory !== undefined) {
        targetDir = strictMeshDirectory(options.directory);
        // Explicit invalid/relative directory matches nothing (never widens to "*").
        if (targetDir === undefined)
            return [];
    }
    const out = [];
    for (const { descriptor, count } of state.peersByKey.values()) {
        if (count <= 0)
            continue;
        if (descriptor.version !== MESH_VERSION)
            continue;
        if (targetDir &&
            targetDir !== "*" &&
            descriptor.directory !== "*" &&
            descriptor.directory !== targetDir) {
            continue;
        }
        if (options?.capability && !descriptor.capabilities.includes(options.capability)) {
            continue;
        }
        out.push(cloneDescriptor(descriptor));
    }
    return out;
}
export function hasMeshCapability(capability, directory) {
    if (getMeshPeers({ directory, capability }).length > 0)
        return true;
    // The legacy global registry is process-wide and carries no directory, so a
    // directory-scoped query must not be satisfied by it.
    // Any explicit directory (including invalid/empty/null) is scoped: never fall back to the
    // process-wide legacy registry. Only an omitted directory may use it.
    if (directory !== undefined)
        return false;
    const slot = readCoordinationSlot();
    if (!slot.present || !isRecord(slot.value))
        return false;
    // Descriptor-only reads: foreign accessors are never invoked.
    if (capability === "policy.gate" && ownData(slot.value, "guardian"))
        return true;
    if (capability === "interaction.ask" && ownData(slot.value, "smartQuestions"))
        return true;
    return false;
}

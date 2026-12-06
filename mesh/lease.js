import { DEFAULT_HANDOFF_TTL_MS, MAX_BOUNDED_SESSIONS, MAX_MESH_LEASE_TTL_MS, MIN_MESH_LEASE_TTL_MS } from "./constants.js";
import { getActiveMeshHandoff } from "./handoff.js";
import { getMeshState } from "./internal.js";
const LEASE_PRIORITY = {
    user_interaction: 30,
    active_remediation: 20,
    orchestration_dispatch: 10,
};
export const DEFAULT_LEASE_TTL_MS = {
    user_interaction: 120_000,
    active_remediation: 45_000,
    orchestration_dispatch: 15_000,
};
// ---------------------------------------------------------------------------
// 3. Coordinated Session Leases (Idle, Form Wait & Remediation Arbitration)
// ---------------------------------------------------------------------------
function pruneExpiredLeases(state, sessionID, now = Date.now()) {
    const leases = state.leasesBySession.get(sessionID);
    if (!leases)
        return undefined;
    for (const [key, lease] of leases) {
        if (lease.expiresAt <= now) {
            leases.delete(key);
        }
    }
    if (leases.size === 0) {
        state.leasesBySession.delete(sessionID);
        return undefined;
    }
    return leases;
}
export class MeshLeaseCapacityError extends Error {
    constructor() {
        super(`mesh session lease capacity (${MAX_BOUNDED_SESSIONS}) exhausted by active leases`);
        this.name = "MeshLeaseCapacityError";
    }
}
function pruneAllExpiredLeases(state, now) {
    for (const sessionID of state.leasesBySession.keys()) {
        pruneExpiredLeases(state, sessionID, now);
    }
}
export function acquireSessionLease(input) {
    const sID = String(input.sessionID ?? "");
    if (!sID)
        return () => { };
    const state = getMeshState();
    const now = Date.now();
    // Non-finite / non-positive values fall back to the kind default; finite
    // positive values are clamped into [MIN, MAX].
    const requested = typeof input.ttlMs === "number" && Number.isFinite(input.ttlMs) && input.ttlMs > 0
        ? input.ttlMs
        : DEFAULT_LEASE_TTL_MS[input.kind];
    const ttl = Math.min(MAX_MESH_LEASE_TTL_MS, Math.max(MIN_MESH_LEASE_TTL_MS, requested));
    let leases = pruneExpiredLeases(state, sID, now);
    if (!leases) {
        if (state.leasesBySession.size >= MAX_BOUNDED_SESSIONS) {
            // Reclaim expired/empty entries first; never evict a live lease.
            pruneAllExpiredLeases(state, now);
        }
        if (state.leasesBySession.size >= MAX_BOUNDED_SESSIONS) {
            throw new MeshLeaseCapacityError();
        }
        leases = new Map();
        state.leasesBySession.set(sID, leases);
    }
    const key = `${input.owner}::${input.kind}`;
    const lease = {
        sessionID: sID,
        owner: input.owner,
        kind: input.kind,
        priority: LEASE_PRIORITY[input.kind],
        acquiredAt: now,
        expiresAt: now + ttl,
        ...(input.reason ? { reason: input.reason } : {}),
    };
    leases.set(key, lease);
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        const current = state.leasesBySession.get(sID);
        if (!current)
            return;
        if (current.get(key) === lease) {
            current.delete(key);
        }
        if (current.size === 0) {
            state.leasesBySession.delete(sID);
        }
    };
}
export function getBlockingSessionLease(sessionID, callerKind, callerOwner) {
    const sID = String(sessionID ?? "");
    if (!sID)
        return undefined;
    const state = getMeshState();
    const leases = pruneExpiredLeases(state, sID);
    const callerPriority = LEASE_PRIORITY[callerKind];
    let highest;
    if (leases) {
        for (const lease of leases.values()) {
            if (callerOwner && lease.owner === callerOwner && lease.kind === callerKind)
                continue;
            if (lease.priority > callerPriority) {
                if (!highest || lease.priority > highest.priority) {
                    highest = lease;
                }
            }
        }
    }
    if (highest)
        return { ...highest };
    // If a question handoff is currently active in the session, treat it as user_interaction (priority 30)
    if (callerPriority < LEASE_PRIORITY.user_interaction) {
        const activeHandoff = getActiveMeshHandoff(sID);
        const isOwnHandoff = callerOwner !== undefined &&
            (activeHandoff?.source === callerOwner ||
                (callerOwner === "opencode-guardian" && activeHandoff?.source === "guardian") ||
                (callerOwner === "guardian" && activeHandoff?.source === "opencode-guardian") ||
                (callerOwner === "opencode-hi" && activeHandoff?.source === "hi") ||
                (callerOwner === "hi" && activeHandoff?.source === "opencode-hi"));
        if (activeHandoff && !isOwnHandoff) {
            return {
                sessionID: sID,
                owner: activeHandoff.source,
                kind: "user_interaction",
                priority: LEASE_PRIORITY.user_interaction,
                acquiredAt: Date.now(),
                expiresAt: Date.now() + DEFAULT_HANDOFF_TTL_MS,
                reason: `handoff:${activeHandoff.handoffId}`,
            };
        }
    }
    return undefined;
}
export function isSessionWaitingOnUser(sessionID) {
    const sID = String(sessionID ?? "");
    if (!sID)
        return false;
    const state = getMeshState();
    const leases = pruneExpiredLeases(state, sID);
    if (leases) {
        for (const lease of leases.values()) {
            if (lease.kind === "user_interaction")
                return true;
        }
    }
    return getActiveMeshHandoff(sID) !== undefined;
}
export function isSessionRemediating(sessionID) {
    const sID = String(sessionID ?? "");
    if (!sID)
        return false;
    const state = getMeshState();
    const leases = pruneExpiredLeases(state, sID);
    if (!leases)
        return false;
    for (const lease of leases.values()) {
        if (lease.kind === "active_remediation")
            return true;
    }
    return false;
}

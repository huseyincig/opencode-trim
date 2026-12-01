import { realpathSync } from "node:fs";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { types } from "node:util";
import { LEGACY_HANDOFF_STATE_SYMBOL, MAX_BOUNDED_SESSIONS, MESH_ISOLATED_SYMBOL, MESH_SYMBOL, MESH_VERSION } from "./constants.js";
export function isRecord(value) {
    return Boolean(value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        !types.isProxy(value));
}
export function ownData(obj, key) {
    if (!isRecord(obj))
        return undefined;
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    return desc && "value" in desc ? desc.value : undefined;
}
export function canonicalMeshDirectory(directory) {
    if (typeof directory !== "string" || !directory.trim() || directory.includes("\0")) {
        return "*";
    }
    const trimmed = directory.trim();
    if (!isAbsolute(trimmed))
        return "*";
    try {
        return realpathSync(trimmed);
    }
    catch {
        try {
            return resolvePath(trimmed);
        }
        catch {
            return "*";
        }
    }
}
/**
 * Strict directory canonicalization: rejects empty, whitespace, NUL-bearing,
 * relative or unresolvable input. Never returns the `"*"` wildcard.
 */
export function strictMeshDirectory(directory) {
    if (typeof directory !== "string" || !directory.trim() || directory.includes("\0")) {
        return undefined;
    }
    const trimmed = directory.trim();
    if (!isAbsolute(trimmed))
        return undefined;
    try {
        return realpathSync(trimmed);
    }
    catch {
        try {
            return resolvePath(trimmed);
        }
        catch {
            return undefined;
        }
    }
}
/**
 * Security-sensitive lease scope: an omitted directory keeps the legacy `"*"`
 * wildcard, but an explicitly supplied invalid/relative directory is rejected
 * (undefined) instead of silently widening to global scope.
 */
export function strictLeaseScope(directory) {
    // Only an omitted (undefined) directory is legacy-unscoped; null and any other
    // explicit invalid value is rejected.
    if (directory === undefined)
        return "*";
    return strictMeshDirectory(directory);
}
export function isMeshVersionCompatible(version) {
    return typeof version === "number" && Number.isInteger(version) && version === MESH_VERSION;
}
export function setBoundedMap(map, key, value, max = MAX_BOUNDED_SESSIONS, onEvict) {
    if (map.has(key))
        map.delete(key);
    map.set(key, value);
    while (map.size > max) {
        const oldest = map.keys().next().value;
        if (oldest === undefined)
            break;
        const evicted = map.get(oldest);
        map.delete(oldest);
        if (onEvict) {
            try {
                onEvict(evicted);
            }
            catch {
                // eviction cleanup must never break the caller
            }
        }
    }
}
function freshMeshState() {
    return {
        version: MESH_VERSION,
        peersByKey: new Map(),
        provenanceBySession: new Map(),
        leasesBySession: new Map(),
        interventionsBySession: new Map(),
        roleResolversByKey: new Map(),
        skillProvidersByKey: new Map(),
        promptSkillClaims: new Map(),
        rpcHostsByDir: new Map(),
        remoteInteractionLeases: new Map(),
    };
}
const REQUIRED_MESH_MAP_FIELDS = [
    "peersByKey",
    "provenanceBySession",
    "leasesBySession",
    "interventionsBySession",
    "roleResolversByKey",
    "skillProvidersByKey",
    "promptSkillClaims",
    "rpcHostsByDir",
    "remoteInteractionLeases",
];
/** Own, writable DATA property value; accessors are never invoked. */
function ownWritableData(obj, key) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc || !("value" in desc) || desc.writable !== true)
        return undefined;
    return { value: desc.value };
}
/**
 * A state we may adopt: extensible plain object (Object.prototype or null prototype),
 * not a Proxy, whose `version` is exactly v2 and whose every required map field is an
 * own writable data property holding a Map. Reads use descriptors only, so getters on
 * a foreign object are never executed, and an adopted state is never repaired in place.
 */
function isAdoptableMeshState(value) {
    if (!isRecord(value) || !Object.isExtensible(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        return false;
    const version = ownWritableData(value, "version");
    if (!version || !isMeshVersionCompatible(version.value))
        return false;
    for (const field of REQUIRED_MESH_MAP_FIELDS) {
        const entry = ownWritableData(value, field);
        if (!entry || !(entry.value instanceof Map))
            return false;
    }
    return true;
}
export function getMeshState() {
    const g = globalThis;
    let state;
    const isolated = g[MESH_ISOLATED_SYMBOL];
    const primary = g[MESH_SYMBOL];
    if (isAdoptableMeshState(isolated)) {
        // Isolation is sticky: once a valid isolated state exists it stays authoritative.
        state = isolated;
    }
    else if (primary === undefined || primary === null) {
        state = freshMeshState();
        g[MESH_SYMBOL] = state;
    }
    else if (isAdoptableMeshState(primary)) {
        state = primary;
    }
    else {
        // Foreign/frozen/Proxy/incompatible primary: never mutate it. A stale or invalid
        // isolated slot is replaced with a fresh v2 state, never adopted.
        state = freshMeshState();
        g[MESH_ISOLATED_SYMBOL] = state;
    }
    return state;
}
export function getLegacyHandoffState() {
    const g = globalThis;
    let state = g[LEGACY_HANDOFF_STATE_SYMBOL];
    if (!state || typeof state !== "object") {
        state = {
            activeHandoffsBySession: new Map(),
            closedHandoffIds: new Map(),
        };
        g[LEGACY_HANDOFF_STATE_SYMBOL] = state;
    }
    if (!(state.activeHandoffsBySession instanceof Map)) {
        state.activeHandoffsBySession = new Map();
    }
    if (!(state.closedHandoffIds instanceof Map)) {
        state.closedHandoffIds = new Map();
    }
    if (state.consumedHandoffIds instanceof Set && state.consumedHandoffIds.size > 0) {
        const now = Date.now();
        for (const id of state.consumedHandoffIds) {
            state.closedHandoffIds.set(id, now);
        }
        state.consumedHandoffIds.clear();
    }
    return state;
}

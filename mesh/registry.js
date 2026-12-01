import { LEGACY_COORDINATION_SYMBOL, MESH_VERSION } from "./constants.js";
import { getMeshState, strictLeaseScope, strictMeshDirectory } from "./internal.js";
function syncLegacyCoordinationRegistry(state) {
    const g = globalThis;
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
        if (g[LEGACY_COORDINATION_SYMBOL]) {
            delete g[LEGACY_COORDINATION_SYMBOL].guardian;
            delete g[LEGACY_COORDINATION_SYMBOL].smartQuestions;
            if (Object.keys(g[LEGACY_COORDINATION_SYMBOL]).length === 0) {
                delete g[LEGACY_COORDINATION_SYMBOL];
            }
        }
        return;
    }
    const root = (g[LEGACY_COORDINATION_SYMBOL] ??= {});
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
export function registerMeshPeer(input) {
    const state = getMeshState();
    // Explicit invalid/relative directory is a no-op registration, never global "*".
    const dir = strictLeaseScope(input.directory);
    if (dir === undefined)
        return () => { };
    const key = `${dir}::${input.id}`;
    const existing = state.peersByKey.get(key);
    const onSessionForgets = existing?.onSessionForgets ?? new Set();
    const forgetCb = typeof input.onSessionForget === "function" ? input.onSessionForget : undefined;
    if (forgetCb)
        onSessionForgets.add(forgetCb);
    const descriptor = {
        id: input.id,
        version: input.version ?? MESH_VERSION,
        directory: dir,
        capabilities: [...new Set(input.capabilities)],
        ...(input.metadata ? { metadata: cloneValue(input.metadata) } : {}),
    };
    state.peersByKey.set(key, {
        descriptor,
        count: (existing?.count ?? 0) + 1,
        onSessionForgets,
    });
    syncLegacyCoordinationRegistry(state);
    let disposed = false;
    return () => {
        if (disposed)
            return;
        disposed = true;
        const current = state.peersByKey.get(key);
        if (!current)
            return;
        if (forgetCb)
            current.onSessionForgets?.delete(forgetCb);
        if (current.count > 1) {
            current.count -= 1;
        }
        else {
            state.peersByKey.delete(key);
        }
        syncLegacyCoordinationRegistry(state);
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
    const g = globalThis;
    if (capability === "policy.gate" && g[LEGACY_COORDINATION_SYMBOL]?.guardian)
        return true;
    if (capability === "interaction.ask" && g[LEGACY_COORDINATION_SYMBOL]?.smartQuestions)
        return true;
    return false;
}

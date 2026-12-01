import { clearActiveMeshHandoff } from "./handoff.js";
import { getMeshState, strictMeshDirectory } from "./internal.js";
/**
 * Forgets all mesh state for a session. With an explicit `directory`, remote leases, interventions and
 * peer callbacks are limited to that directory (an invalid directory is a no-op, never widened);
 * omitted `directory` keeps the legacy global behavior.
 */
export function forgetMeshSession(sessionID, directory) {
    if (!sessionID)
        return;
    let dir;
    if (directory !== undefined) {
        dir = strictMeshDirectory(directory);
        if (dir === undefined)
            return;
    }
    const state = getMeshState();
    state.provenanceBySession.delete(sessionID);
    state.leasesBySession.delete(sessionID);
    const intervention = state.interventionsBySession.get(sessionID);
    if (dir === undefined || (intervention && (intervention.directory === dir || intervention.directory === "*"))) {
        state.interventionsBySession.delete(sessionID);
    }
    for (const key of state.promptSkillClaims.keys()) {
        if (key.startsWith(`${sessionID}::`)) {
            state.promptSkillClaims.delete(key);
        }
    }
    for (const [key, release] of state.remoteInteractionLeases) {
        const match = dir === undefined ? key.includes(`::${sessionID}::`) : key.startsWith(`${dir}::${sessionID}::`);
        if (match) {
            state.remoteInteractionLeases.delete(key);
            try {
                release();
            }
            catch { }
        }
    }
    clearActiveMeshHandoff(sessionID);
    for (const peer of state.peersByKey.values()) {
        if (peer.count <= 0 || !(peer.onSessionForgets instanceof Set))
            continue;
        if (dir !== undefined && peer.descriptor.directory !== dir && peer.descriptor.directory !== "*")
            continue;
        for (const cb of peer.onSessionForgets) {
            try {
                cb(sessionID);
            }
            catch { }
        }
    }
}

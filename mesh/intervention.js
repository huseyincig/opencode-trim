import { MAX_BOUNDED_SESSIONS } from "./constants.js";
import { canonicalMeshDirectory, getMeshState, setBoundedMap } from "./internal.js";
export function recordMeshIntervention(record) {
    if (!record.sessionID)
        return;
    const state = getMeshState();
    setBoundedMap(state.interventionsBySession, record.sessionID, {
        ...record,
        directory: canonicalMeshDirectory(record.directory),
        ruleIds: [...record.ruleIds],
        updatedAt: record.updatedAt || Date.now(),
    }, MAX_BOUNDED_SESSIONS);
}
export function getLatestMeshIntervention(sessionID, maxAgeMs = 60_000) {
    if (!sessionID)
        return undefined;
    const state = getMeshState();
    const entry = state.interventionsBySession.get(sessionID);
    if (!entry)
        return undefined;
    if (Date.now() - entry.updatedAt > maxAgeMs) {
        state.interventionsBySession.delete(sessionID);
        return undefined;
    }
    return { ...entry, ruleIds: [...entry.ruleIds] };
}
export function clearMeshIntervention(sessionID) {
    if (!sessionID)
        return;
    getMeshState().interventionsBySession.delete(sessionID);
}

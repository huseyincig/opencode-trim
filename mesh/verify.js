import { DEFAULT_PROVENANCE_TTL_MS, MESH_METADATA_KEY } from "./constants.js";
import { getMeshState, isMeshVersionCompatible, isRecord } from "./internal.js";
import { extractMetadataRecord, extractOwnMetadataRecord } from "./metadata.js";
import { SYNTHETIC_MESH_KINDS, meshClaimDigest, meshContentDigest } from "./stamp.js";
export function verifyMeshMetadata(sessionID, valueOrMetadata, expectedKind, expectedOwner) {
    if (!sessionID)
        return false;
    const meta = extractMetadataRecord(valueOrMetadata);
    if (!meta)
        return false;
    return verifyMeshMetadataRecord(sessionID, meta, expectedKind, expectedOwner, valueOrMetadata);
}
function verifyMeshMetadataRecord(sessionID, meta, expectedKind, expectedOwner, candidate) {
    const state = getMeshState();
    // "global" is the stamp-side bucket for an empty sessionID; it is never a
    // valid verification scope and is never merged into a concrete session (HI-M04).
    if (!sessionID || sessionID === "global")
        return false;
    const sessionTokens = state.provenanceBySession.get(sessionID);
    if (!sessionTokens)
        return false;
    const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
    const primaryToken = typeof meshEnv?.token === "string" ? meshEnv.token : undefined;
    const legacyToken = typeof meta["opencode-guardian-provenance"] === "string"
        ? meta["opencode-guardian-provenance"]
        : undefined;
    if (!primaryToken && !legacyToken)
        return false;
    const record = (primaryToken ? sessionTokens.get(primaryToken) : undefined) ??
        (legacyToken ? sessionTokens.get(legacyToken) : undefined);
    if (!record)
        return false;
    const expiry = record.expiresAt ?? record.createdAt + DEFAULT_PROVENANCE_TTL_MS;
    if (Date.now() >= expiry) {
        if (primaryToken && sessionTokens.get(primaryToken) === record)
            sessionTokens.delete(primaryToken);
        else if (legacyToken)
            sessionTokens.delete(legacyToken);
        if (sessionTokens.size === 0 && state.provenanceBySession.get(sessionID) === sessionTokens) {
            state.provenanceBySession.delete(sessionID);
        }
        return false;
    }
    if (record.contentDigest !== undefined) {
        if (meshEnv &&
            !(typeof meshEnv.contentDigest === "string" && meshEnv.contentDigest.toLowerCase() === record.contentDigest)) {
            return false;
        }
        if (meshContentDigest(candidate) !== record.contentDigest)
            return false;
    }
    else if (meshEnv && meshEnv.contentDigest !== undefined) {
        return false;
    }
    if (meshEnv) {
        if (!isMeshVersionCompatible(meshEnv.v))
            return false;
        if (typeof meshEnv.owner === "string" && meshEnv.owner !== record.owner)
            return false;
        if (typeof meshEnv.kind === "string" && meshEnv.kind !== record.kind)
            return false;
        if (typeof meshEnv.synthetic === "boolean" && meshEnv.synthetic !== record.synthetic)
            return false;
        // Bind the capability token to the claims it was minted with; fall back to
        // plain claim fields for backward compatibility with sibling bridge.ts copies
        // that omit `claimDigest`.
        if (typeof record.claimDigest === "string") {
            if (meshClaimDigest(meshEnv) !== record.claimDigest)
                return false;
        }
        else {
            // Canonical sibling records carry only `{owner,kind,synthetic,createdAt}`;
            // a claim field is compared only when the ledger record actually holds it.
            if (record.protected !== undefined &&
                typeof meshEnv.protected === "boolean" &&
                meshEnv.protected !== record.protected) {
                return false;
            }
            if (record.boundedBy !== undefined &&
                meshEnv.boundedBy !== undefined &&
                meshEnv.boundedBy !== record.boundedBy) {
                return false;
            }
            if (record.taskID !== undefined &&
                meshEnv.taskID !== undefined &&
                meshEnv.taskID !== record.taskID) {
                return false;
            }
            if (record.sanitizedBy !== undefined && meshEnv.sanitizedBy !== undefined) {
                if (!Array.isArray(meshEnv.sanitizedBy) ||
                    meshEnv.sanitizedBy.length !== record.sanitizedBy.length ||
                    meshEnv.sanitizedBy.some((item, idx) => item !== record.sanitizedBy?.[idx])) {
                    return false;
                }
            }
            if (record.requiredSkills !== undefined && meshEnv.requiredSkills !== undefined) {
                if (!Array.isArray(meshEnv.requiredSkills) ||
                    meshEnv.requiredSkills.length !== record.requiredSkills.length ||
                    meshEnv.requiredSkills.some((item, idx) => item !== record.requiredSkills?.[idx])) {
                    return false;
                }
            }
        }
    }
    if (expectedOwner && record.owner !== expectedOwner)
        return false;
    if (expectedKind) {
        const allowed = Array.isArray(expectedKind) ? expectedKind : [expectedKind];
        if (!allowed.includes(record.kind))
            return false;
    }
    return true;
}
/**
 * Per-node trust: only provenance carried by this exact object counts.
 * Nested `payload`/`info`/`state` metadata is intentionally ignored here so a
 * verified child can never vouch for a sibling or parent field (HI-R088).
 */
export function isDirectlyTrustedMeshMessage(value, sessionID, expectedKind) {
    if (!isRecord(value))
        return false;
    const effectiveExpectedKind = expectedKind ?? SYNTHETIC_MESH_KINDS;
    const meta = extractOwnMetadataRecord(value);
    const meshEnv = isRecord(meta?.[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
    if (sessionID && meta && verifyMeshMetadataRecord(sessionID, meta, effectiveExpectedKind, undefined, value)) {
        if (expectedKind === undefined && meshEnv?.synthetic === false) {
            return false;
        }
        return true;
    }
    const isHostSynthetic = value.type === "synthetic" ||
        value.synthetic === true ||
        value.ignored === true ||
        meta?.synthetic === true ||
        meta?.internal === true ||
        meta?.autoContinue === true ||
        typeof meta?.["hi-internal"] === "string" ||
        typeof meta?.["hi-message"] === "string";
    if (meshEnv &&
        typeof meshEnv.token === "string" &&
        meshEnv.token.length > 0 &&
        isHostSynthetic &&
        (expectedKind !== undefined || meshEnv.synthetic !== false)) {
        const allowed = Array.isArray(effectiveExpectedKind)
            ? effectiveExpectedKind
            : [effectiveExpectedKind];
        if (typeof meshEnv.kind !== "string" || !allowed.includes(meshEnv.kind)) {
            return false;
        }
        // A shaped envelope is not proof: the token must exist in the registry
        // for this exact session; without a sessionID this fails closed.
        if (sessionID && meta && verifyMeshMetadataRecord(sessionID, meta, effectiveExpectedKind, undefined, value)) {
            return true;
        }
    }
    if (isHostSynthetic &&
        (meta?.["opencode-guardian"] === true ||
            meta?.["opencode-smart-questions"] === true ||
            meta?.["opencode-hi"] === true ||
            isRecord(meta?.hi))) {
        // Bare owner flags are forgeable; only registry verification is trusted.
        if (sessionID && meta && verifyMeshMetadataRecord(sessionID, meta, effectiveExpectedKind, undefined, value)) {
            return true;
        }
    }
    return false;
}
export function isTrustedMeshMessage(value, sessionID, expectedKind) {
    if (!isRecord(value))
        return false;
    if (isDirectlyTrustedMeshMessage(value, sessionID, expectedKind))
        return true;
    const parts = Array.isArray(value.parts)
        ? value.parts
        : Array.isArray(value.content)
            ? value.content
            : undefined;
    if (parts?.some((part) => isTrustedMeshMessage(part, sessionID, expectedKind))) {
        return true;
    }
    if (isRecord(value.prompt) && isTrustedMeshMessage(value.prompt, sessionID, expectedKind)) {
        return true;
    }
    if (isRecord(value.message)) {
        return isTrustedMeshMessage(value.message, sessionID, expectedKind);
    }
    return false;
}
/**
 * @deprecated Permissive legacy check: trusts unverified metadata flags (for example
 * `opencode-guardian`/`opencode-smart-questions`) and an optional session. Security-sensitive callers
 * (context processing/pruning) MUST use {@link isVerifiedMeshProtectedPart}
 * (`part`, `sessionID`, `parentMessage`), which requires ledger-verified provenance.
 */
export function isMeshProtectedPart(part, parentMessage, sessionID) {
    for (const candidate of [part, parentMessage]) {
        if (!isRecord(candidate))
            continue;
        const meta = extractMetadataRecord(candidate);
        if (!meta)
            continue;
        const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
        const hasProvenanceToken = (typeof meshEnv?.token === "string" && meshEnv.token.length > 0) ||
            (typeof meta["opencode-guardian-provenance"] === "string" &&
                meta["opencode-guardian-provenance"].length > 0);
        // With a session, a provenance-bearing candidate counts only when the
        // ledger verifies it; a forged envelope never reaches the claim checks.
        const verified = Boolean(sessionID) && hasProvenanceToken && verifyMeshMetadata(sessionID, candidate);
        if (sessionID && hasProvenanceToken && !verified)
            continue;
        if (meshEnv) {
            if (sessionID && !verified)
                continue;
            if (meshEnv.protected === true)
                return true;
            if (meshEnv.kind === "remediation" ||
                meshEnv.kind === "handoff" ||
                meshEnv.kind === "task-contract" ||
                meshEnv.kind === "skill-injection") {
                return true;
            }
        }
        const isHostSynthetic = candidate.type === "synthetic" ||
            candidate.synthetic === true ||
            candidate.ignored === true;
        if ((!sessionID || isHostSynthetic) &&
            (meta["opencode-guardian"] === true || meta["opencode-smart-questions"] === true)) {
            return true;
        }
        if (isRecord(meta.hiOutput) && meta.hiOutput.protected === true && (!sessionID || verified)) {
            return true;
        }
    }
    return false;
}
/**
 * Strict session-bound check: requires a non-empty sessionID and a
 * ledger-verified provenance token; never trusts session-less owner flags.
 */
export function isVerifiedMeshProtectedPart(part, sessionID, parentMessage) {
    if (typeof sessionID !== "string" || sessionID.length === 0)
        return false;
    for (const candidate of [part, parentMessage]) {
        if (!isRecord(candidate))
            continue;
        const meta = extractMetadataRecord(candidate);
        if (!meta || !verifyMeshMetadata(sessionID, candidate))
            continue;
        const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
        if (meshEnv) {
            if (meshEnv.protected === true ||
                meshEnv.kind === "remediation" ||
                meshEnv.kind === "handoff" ||
                meshEnv.kind === "task-contract" ||
                meshEnv.kind === "skill-injection") {
                return true;
            }
        }
        if (isRecord(meta.hiOutput) && meta.hiOutput.protected === true)
            return true;
    }
    return false;
}
/**
 * Provenance-verified sanitized marker: requires a concrete sessionID and a
 * ledger token whose stored claims match the envelope (HI-M06C).
 */
export function wasMeshSanitized(valueOrMetadata, sessionID, owner) {
    if (typeof sessionID !== "string" || sessionID.length === 0)
        return false;
    const meta = extractMetadataRecord(valueOrMetadata);
    if (!meta)
        return false;
    const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
    if (!Array.isArray(meshEnv?.sanitizedBy) || meshEnv.sanitizedBy.length === 0)
        return false;
    if (!verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, valueOrMetadata))
        return false;
    return owner ? meshEnv.sanitizedBy.includes(owner) : true;
}
/**
 * Provenance-verified bounded marker. A shaped `boundedBy` claim or a bare
 * `hiOutput.bounded` flag can be copied/forged, so only a mesh token minted for
 * this session with the same claim skips output bounding.
 */
export function wasMeshBounded(valueOrMetadata, sessionID) {
    if (typeof sessionID !== "string" || sessionID.length === 0)
        return false;
    const meta = extractMetadataRecord(valueOrMetadata);
    if (!meta)
        return false;
    const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
    if (typeof meshEnv?.boundedBy !== "string" || meshEnv.boundedBy.length === 0)
        return false;
    return verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, valueOrMetadata);
}

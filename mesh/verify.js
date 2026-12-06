import { DEFAULT_PROVENANCE_TTL_MS, MESH_METADATA_KEY } from "./constants.js";
import { getMeshState, isMeshVersionCompatible, isRecord } from "./internal.js";
import { extractMetadataRecord, extractMetadataWithOwner, extractOwnMetadataRecord } from "./metadata.js";
import { SYNTHETIC_MESH_KINDS, meshClaimDigest, meshContentDigest } from "./stamp.js";
export function verifyMeshMetadata(sessionID, valueOrMetadata, expectedKind, expectedOwner) {
    if (!sessionID)
        return false;
    const extracted = extractMetadataWithOwner(valueOrMetadata);
    if (!extracted)
        return false;
    return verifyMeshMetadataRecord(sessionID, extracted.meta, expectedKind, expectedOwner, extracted.owner, valueOrMetadata);
}
function resolveContentDigest(owner, wrapper) {
    const ownerDigest = meshContentDigest(owner);
    if (ownerDigest !== undefined)
        return ownerDigest;
    if (wrapper !== undefined && wrapper !== owner) {
        return meshContentDigest(wrapper);
    }
    return undefined;
}
function verifyMeshMetadataRecord(sessionID, meta, expectedKind, expectedOwner, candidate, wrapper) {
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
        if (resolveContentDigest(candidate, wrapper) !== record.contentDigest)
            return false;
    }
    else if (meshEnv && meshEnv.contentDigest !== undefined) {
        return false;
    }
    if (meshEnv) {
        if (!isMeshVersionCompatible(meshEnv.v))
            return false;
        if (typeof meshEnv.owner !== "string" || meshEnv.owner !== record.owner)
            return false;
        if (typeof meshEnv.kind !== "string" || meshEnv.kind !== record.kind)
            return false;
        if (typeof meshEnv.synthetic === "boolean" && meshEnv.synthetic !== record.synthetic)
            return false;
        // Bind the capability token to the claims it was minted with. Ledger records may omit
        // `claimDigest`; their claims are then compared exactly via the canonical digest.
        if (typeof record.claimDigest === "string") {
            if (meshClaimDigest(meshEnv) !== record.claimDigest)
                return false;
        }
        else {
            // Records without a stored digest: exact claim equality. Absent claims normalize to
            // canonical defaults inside meshClaimDigest; any added/changed/absent claim fails.
            if (meshClaimDigest(record) !== meshClaimDigest(meshEnv))
                return false;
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
    if (!sessionID || !meta)
        return false;
    if (!verifyMeshMetadataRecord(sessionID, meta, effectiveExpectedKind, undefined, value)) {
        return false;
    }
    const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
    return !(expectedKind === undefined && meshEnv?.synthetic === false);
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
        const extracted = extractMetadataWithOwner(candidate);
        if (!extracted)
            continue;
        const { meta, owner } = extracted;
        if (!verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, owner, candidate))
            continue;
        const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
        if (meshEnv &&
            (meshEnv.protected === true ||
                meshEnv.kind === "remediation" ||
                meshEnv.kind === "handoff" ||
                meshEnv.kind === "task-contract" ||
                meshEnv.kind === "skill-injection")) {
            return true;
        }
    }
    return false;
}
/**
 * Provenance-verified sanitized marker: requires a concrete sessionID and a
 * ledger token whose stored claims match the envelope.
 */
export function wasMeshSanitized(valueOrMetadata, sessionID, owner) {
    if (typeof sessionID !== "string" || sessionID.length === 0)
        return false;
    const extracted = extractMetadataWithOwner(valueOrMetadata);
    if (!extracted)
        return false;
    const { meta, owner: metaOwner } = extracted;
    const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
    if (!Array.isArray(meshEnv?.sanitizedBy) || meshEnv.sanitizedBy.length === 0)
        return false;
    if (!verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, metaOwner, valueOrMetadata)) {
        return false;
    }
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
    const extracted = extractMetadataWithOwner(valueOrMetadata);
    if (!extracted)
        return false;
    const { meta, owner } = extracted;
    const meshEnv = isRecord(meta[MESH_METADATA_KEY]) ? meta[MESH_METADATA_KEY] : undefined;
    if (typeof meshEnv?.boundedBy !== "string" || meshEnv.boundedBy.length === 0)
        return false;
    return verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, owner, valueOrMetadata);
}

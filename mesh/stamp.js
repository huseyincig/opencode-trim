import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_PROVENANCE_TTL_MS, MAX_BOUNDED_SESSIONS, MAX_PROVENANCE_TTL_MS, MAX_TOKENS_PER_SESSION, MESH_METADATA_KEY, MESH_VERSION, MIN_PROVENANCE_TTL_MS, } from "./constants.js";
import { getMeshState, isRecord, setBoundedMap } from "./internal.js";
// ---------------------------------------------------------------------------
// 2. Cryptographic In-Process Session Provenance & Metadata Envelope
// ---------------------------------------------------------------------------
export const SYNTHETIC_MESH_KINDS = [
    "remediation",
    "visible",
    "handoff",
    "wake",
    "delegation",
];
function claimTuple(claims) {
    const list = (v) => (Array.isArray(v) ? v.map((x) => String(x)) : []);
    return [
        claims.protected === true,
        list(claims.sanitizedBy),
        typeof claims.boundedBy === "string" ? claims.boundedBy : "",
        typeof claims.taskID === "string" ? claims.taskID : "",
        list(claims.requiredSkills),
    ];
}
/** Canonical (bridge 1.0.0) claim digest: SHA-256 over the five-element claim tuple (content digest is bound separately). */
export function meshClaimDigest(claims) {
    return createHash("sha256").update(JSON.stringify(claimTuple(claims))).digest("hex");
}
/** SHA-256 hex over the normalized text of a string or message-like object. */
export function meshContentDigest(content) {
    const texts = [];
    if (typeof content === "string")
        texts.push(content);
    else if (isRecord(content)) {
        if (typeof content.text === "string")
            texts.push(content.text);
        if (typeof content.content === "string")
            texts.push(content.content);
        if (isRecord(content.payload) && typeof content.payload.text === "string") {
            texts.push(content.payload.text);
        }
        if (Array.isArray(content.parts)) {
            for (const part of content.parts) {
                if (isRecord(part) && typeof part.text === "string")
                    texts.push(part.text);
            }
        }
        if (Array.isArray(content.content)) {
            for (const part of content.content) {
                if (isRecord(part) && typeof part.text === "string")
                    texts.push(part.text);
            }
        }
    }
    if (texts.length === 0)
        return undefined;
    return createHash("sha256").update(texts.join("\n")).digest("hex");
}
const DIGEST_RE = /^[0-9a-f]{64}$/i;
function pruneExpiredTokens(state, sID, now) {
    const tokens = state.provenanceBySession.get(sID);
    if (!tokens)
        return;
    for (const [id, rec] of tokens) {
        const expiry = rec.expiresAt ?? rec.createdAt + DEFAULT_PROVENANCE_TTL_MS;
        if (now >= expiry)
            tokens.delete(id);
    }
    if (tokens.size === 0)
        state.provenanceBySession.delete(sID);
}
export function stampMeshMetadata(sessionID, options, base = {}) {
    const state = getMeshState();
    const token = randomUUID();
    const sID = String(sessionID || "global");
    const isSynthetic = options.synthetic ??
        (options.kind === "remediation" ||
            options.kind === "visible" ||
            options.kind === "handoff" ||
            options.kind === "wake" ||
            options.kind === "delegation");
    const now = Date.now();
    const ttl = typeof options.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? Math.min(MAX_PROVENANCE_TTL_MS, Math.max(MIN_PROVENANCE_TTL_MS, options.ttlMs))
        : DEFAULT_PROVENANCE_TTL_MS;
    const contentDigest = typeof options.contentDigest === "string" && DIGEST_RE.test(options.contentDigest)
        ? options.contentDigest.toLowerCase()
        : options.content !== undefined
            ? meshContentDigest(options.content)
            : undefined;
    pruneExpiredTokens(state, sID, now);
    let sessionTokens = state.provenanceBySession.get(sID);
    if (!sessionTokens) {
        sessionTokens = new Map();
        setBoundedMap(state.provenanceBySession, sID, sessionTokens, MAX_BOUNDED_SESSIONS);
    }
    else {
        setBoundedMap(state.provenanceBySession, sID, sessionTokens, MAX_BOUNDED_SESSIONS);
    }
    const isProtected = options.protected ??
        (options.kind === "remediation" ||
            options.kind === "handoff" ||
            options.kind === "task-contract" ||
            options.kind === "skill-injection");
    const sanitizedBy = options.sanitizedBy?.length ? [...options.sanitizedBy] : undefined;
    const requiredSkills = options.requiredSkills?.length ? [...options.requiredSkills] : undefined;
    setBoundedMap(sessionTokens, token, {
        owner: options.owner,
        kind: options.kind,
        synthetic: isSynthetic,
        protected: Boolean(isProtected),
        ...(sanitizedBy ? { sanitizedBy } : {}),
        ...(options.boundedBy ? { boundedBy: options.boundedBy } : {}),
        ...(options.taskID ? { taskID: options.taskID } : {}),
        ...(requiredSkills ? { requiredSkills } : {}),
        ...(contentDigest ? { contentDigest } : {}),
        createdAt: now,
        expiresAt: now + ttl,
        claimDigest: meshClaimDigest({
            protected: Boolean(isProtected),
            sanitizedBy,
            boundedBy: options.boundedBy,
            taskID: options.taskID,
            requiredSkills,
        }),
    }, MAX_TOKENS_PER_SESSION);
    const envelope = {
        v: MESH_VERSION,
        owner: options.owner,
        kind: options.kind,
        token,
        ...(options.synthetic === false ? { synthetic: false } : isSynthetic ? { synthetic: true } : {}),
        ...(isProtected ? { protected: true } : {}),
        ...(options.sanitizedBy?.length ? { sanitizedBy: [...options.sanitizedBy] } : {}),
        ...(options.boundedBy ? { boundedBy: options.boundedBy } : {}),
        ...(options.taskID ? { taskID: options.taskID } : {}),
        ...(options.requiredSkills?.length ? { requiredSkills: [...options.requiredSkills] } : {}),
        ...(contentDigest ? { contentDigest } : {}),
    };
    const out = {
        ...base,
        [MESH_METADATA_KEY]: envelope,
    };
    if (isSynthetic) {
        out.synthetic = true;
    }
    // R36: Guardian and Smart Questions read these metadata names today (integration keys, not
    // version fields); `legacyGuardian` keeps that cross-plugin contract.
    if (options.owner === "opencode-guardian" || options.legacyGuardian) {
        out["opencode-guardian"] = true;
        out["opencode-guardian-provenance"] = token;
        out["opencode-guardian-kind"] = options.kind === "visible" ? "visible" : "remediation";
    }
    if (options.owner === "opencode-smart-questions") {
        out["opencode-smart-questions"] = true;
    }
    if (options.owner === "opencode-hi") {
        out["opencode-hi"] = true;
    }
    if (options.requiredSkills?.length || options.taskID) {
        const existingLazy = isRecord(base.lazySkill) ? base.lazySkill : {};
        out.lazySkill = {
            ...existingLazy,
            ...(options.taskID ? { taskId: options.taskID } : {}),
            ...(options.requiredSkills?.length ? { requiredSkills: [...options.requiredSkills] } : {}),
        };
    }
    return out;
}

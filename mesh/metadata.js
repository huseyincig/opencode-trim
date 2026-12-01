import { MESH_METADATA_KEY } from "./constants.js";
import { isRecord, ownData } from "./internal.js";
export function extractMetadataRecord(value) {
    if (!isRecord(value))
        return undefined;
    const meta = ownData(value, "metadata");
    if (isRecord(meta) && Object.keys(meta).length > 0)
        return meta;
    const prompt = ownData(value, "prompt");
    const promptMeta = ownData(prompt, "metadata");
    if (isRecord(promptMeta) && Object.keys(promptMeta).length > 0) {
        return promptMeta;
    }
    const info = ownData(value, "info");
    const infoMeta = ownData(info, "metadata");
    if (isRecord(infoMeta) && Object.keys(infoMeta).length > 0) {
        return infoMeta;
    }
    const payload = ownData(value, "payload");
    const payloadMeta = ownData(payload, "metadata");
    if (isRecord(payloadMeta) && Object.keys(payloadMeta).length > 0) {
        return payloadMeta;
    }
    const state = ownData(value, "state");
    const stateMeta = ownData(state, "metadata");
    if (isRecord(stateMeta) && Object.keys(stateMeta).length > 0) {
        return stateMeta;
    }
    if (isRecord(meta))
        return meta;
    if (isRecord(promptMeta))
        return promptMeta;
    if (isRecord(infoMeta))
        return infoMeta;
    if (isRecord(payloadMeta))
        return payloadMeta;
    if (isRecord(stateMeta))
        return stateMeta;
    if (isRecord(ownData(value, MESH_METADATA_KEY)) ||
        ownData(value, "opencode-guardian") === true ||
        ownData(value, "opencode-smart-questions") === true ||
        ownData(value, "opencode-hi") === true ||
        typeof ownData(value, "hi-internal") === "string" ||
        typeof ownData(value, "hi-message") === "string") {
        return value;
    }
    return undefined;
}
/**
 * Metadata carried by this exact node, never borrowed from a wrapped
 * `prompt`/`info`/`payload`/`state` child. HI-R088: a verified nested part
 * must not vouch for a sibling or parent text field, so per-node trust is
 * decided from per-node provenance only.
 */
export function extractOwnMetadataRecord(value) {
    if (!isRecord(value))
        return undefined;
    const meta = ownData(value, "metadata");
    if (isRecord(meta))
        return meta;
    if (isRecord(ownData(value, MESH_METADATA_KEY)) ||
        ownData(value, "opencode-guardian") === true ||
        ownData(value, "opencode-smart-questions") === true ||
        ownData(value, "opencode-hi") === true ||
        typeof ownData(value, "opencode-guardian-provenance") === "string" ||
        typeof ownData(value, "hi-internal") === "string" ||
        typeof ownData(value, "hi-message") === "string") {
        return value;
    }
    return undefined;
}

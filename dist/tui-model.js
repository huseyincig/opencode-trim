// Pure view-model facade for the optional TUI sidebar. No host, server or I/O imports.
import { isObj, n, o } from "./tui-snapshot.js";
export { STORAGE_KEY, FRESH_RUNNING_MS, FRESH_IDLE_MS, TRIM_VERSION, safeText, normalizeEventSessionID, normalizeSnapshot, deriveCachePolicy, isStale, normalizeViewMode, nextViewMode, } from "./tui-snapshot.js";
export { nativeContextTokens, compactionHistory, computeBarSegments, computeCompositionShares, } from "./tui-metrics.js";
export { SECTION_TITLES, buildRows, buildSections, buildHeader, collapsedSummary, buildCollapsedRows, headerText, } from "./tui-rows.js";
export { buildSidebarModel } from "./tui-sidebar.js";
export { buildGainReport } from "./tui-report.js";
// Host-side fallback breakdown from loaded session messages (after the last completed compaction).
const MEASURE_SKIP_KEYS = new Set([
    "type", "role", "status", "id", "sessionID", "messageID", "callID", "time", "tokens", "signature", "toolCallId", "toolName", "uri", "base64", "blob", "bytes", "metadata",
]);
const MEASURE_MEDIA_TYPES = new Set(["media", "image", "file"]);
const MEASURE_DATA_URI = /^data:[^;,\s]{1,80};base64,/i;
export function messageBreakdown(messages) {
    if (!Array.isArray(messages) || !messages.length)
        return null;
    let start = 0;
    let compSummaryChars = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (isObj(m) && m.type === "compaction" && m.status === "completed") {
            start = i + 1;
            if (typeof m.summary === "string" && m.summary.length > 0)
                compSummaryChars = m.summary.length;
            break;
        }
    }
    let systemChars = 0;
    let chatChars = compSummaryChars;
    let toolChars = 0;
    let budget = 4096;
    const seen = new WeakSet();
    const measure = (v, depth = 0) => {
        if (v == null || budget <= 0)
            return 0;
        if (typeof v === "string")
            return MEASURE_DATA_URI.test(v.slice(0, 128)) ? 0 : v.length;
        if (typeof v !== "object" || depth > 4)
            return 0;
        if (seen.has(v))
            return 0;
        seen.add(v);
        budget--;
        let total = 0;
        if (Array.isArray(v)) {
            for (let i = 0; i < v.length && budget > 0; i++)
                total += measure(v[i], depth + 1);
            return total;
        }
        const rec = v;
        const rt = typeof rec.type === "string" ? rec.type.toLowerCase() : "";
        if (MEASURE_MEDIA_TYPES.has(rt))
            return 0;
        for (const k in rec) {
            if (budget <= 0)
                break;
            if (MEASURE_SKIP_KEYS.has(k) || !Object.prototype.hasOwnProperty.call(rec, k))
                continue;
            if (k === "data" && typeof rec[k] === "string" && rec[k].length >= 256)
                continue;
            total += measure(rec[k], depth + 1);
        }
        return total;
    };
    const isToolPart = (p) => {
        const t = typeof p?.type === "string" ? p.type.toLowerCase() : "";
        return t === "tool" || t === "tool-call" || t === "tool_use" || t === "tool-result" || t === "tool_result" || t === "tool-invocation" || t === "dynamic-tool";
    };
    for (let i = start; i < messages.length && budget > 0; i++) {
        const m = messages[i];
        if (!isObj(m))
            continue;
        const role = String(m.type ?? m.role ?? "").toLowerCase();
        if (role === "system" || role === "skill") {
            systemChars += measure(m.text ?? m.content ?? m.parts);
            continue;
        }
        if (role === "shell" || role === "tool") {
            toolChars += measure(m.text ?? m.content ?? m.output ?? m.parts);
            continue;
        }
        const content = Array.isArray(m.content) && m.content.length > 0
            ? m.content
            : Array.isArray(m.parts) && m.parts.length > 0
                ? m.parts
                : null;
        if (content) {
            for (let j = 0; j < content.length && budget > 0; j++) {
                const part = content[j];
                if (!isObj(part))
                    continue;
                const len = measure(part);
                if (isToolPart(part))
                    toolChars += len;
                else
                    chatChars += len;
            }
        }
        else {
            chatChars += measure(m.text ?? m.content);
        }
    }
    if (systemChars + chatChars + toolChars <= 0)
        return null;
    return { systemChars, chatChars, toolChars };
}
// Host-side compaction breakdown including auto/manual counts (keeps compactionHistory shape intact).
export function compactionBreakdown(messages) {
    if (!Array.isArray(messages))
        return null;
    let total = 0, auto = 0, manual = 0, failed = 0;
    let newest = null;
    for (const m of messages) {
        if (!isObj(m) || m.type !== "compaction")
            continue;
        if (m.status === "failed") {
            failed++;
            continue;
        }
        if (m.status !== "completed")
            continue;
        total++;
        if (m.reason === "auto")
            auto++;
        else if (m.reason === "manual")
            manual++;
        const t = o(m.time);
        const at = n(t.completed) ?? n(t.created);
        if (newest === null || (at !== null && (newest.at === null || at > newest.at))) {
            newest = { at, reason: m.reason === "auto" || m.reason === "manual" ? m.reason : null };
        }
    }
    if (total === 0 && failed === 0)
        return null;
    return { total, auto, manual, failed, lastAt: newest ? newest.at : null, lastReason: newest ? newest.reason : null };
}

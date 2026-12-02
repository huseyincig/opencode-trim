import { importantLine } from "./terminal.js";
export function deduplicateConsecutive(input) {
    const lines = input.split("\n");
    const result = [];
    let i = 0;
    while (i < lines.length) {
        let j = i + 1;
        while (j < lines.length && lines[j] === lines[i])
            j++;
        const count = j - i;
        result.push(lines[i]);
        if (count >= 4 && lines[i].trim())
            result.push(`[${count - 1} identical lines omitted]`);
        else
            for (let k = 1; k < count; k++)
                result.push(lines[i]);
        i = j;
    }
    return result.join("\n");
}
const BASE64_MIN = 500;
const HEX_MIN = 800;
const DATA_URI_RE = /data:([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+);base64,([A-Za-z0-9+/=]{500,})/gi;
const B64_BLOB_RE = /[A-Za-z0-9+/]{500,}={0,2}/g;
const HEX_BLOB_RE = /[0-9a-fA-F]{800,}/g;
/** Elide inline base64 data URIs and long raw base64/hex dumps in tool outputs without touching diagnostics. */
export function scrubBlobs(text) {
    if (typeof text !== "string" || text.length < BASE64_MIN)
        return text;
    let out = text.replace(DATA_URI_RE, (match, mime, payload) => payload.length >= BASE64_MIN ? `[data:${mime} base64 payload of ${payload.length} chars elided]` : match);
    out = out.replace(B64_BLOB_RE, (run) => run.length >= BASE64_MIN && /[+/=]/.test(run) ? `[base64 blob of ${run.length} chars elided]` : run);
    out = out.replace(HEX_BLOB_RE, (run) => run.length >= HEX_MIN && /[a-fA-F]/.test(run) ? `[hex blob of ${run.length} chars elided]` : run);
    return out;
}
const DEBUG_LOG_RE = /^\s*(?:(?:\[[^\]]{1,60}\]|(?:\d{4}-\d{2}-\d{2}[T ])?\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s*){0,3}(?:\[\s*(?:trace|debug|verbose)\s*\]|(?:trace|debug|verbose)\s*[:\-]\s|(?:TRACE|DEBUG|VERBOSE)(?::|\s|-))/i;
const DEBUG_JSON_RE = /^\s*\{[^\n]{0,400}?"level"\s*:\s*"(?:trace|debug|verbose)"/i;
/** Collapse consecutive debug/trace/verbose log lines while keeping info/warn/error and diagnostics untouched. */
export function filterDebugLogs(text) {
    if (typeof text !== "string" || !text.includes("\n"))
        return text;
    const lines = text.split("\n");
    const out = [];
    let dropped = 0;
    let changed = false;
    const flush = () => {
        if (dropped > 0) {
            out.push(`[${dropped} debug/trace log lines omitted]`);
            dropped = 0;
        }
    };
    for (const line of lines) {
        if ((DEBUG_LOG_RE.test(line) || DEBUG_JSON_RE.test(line)) && !importantLine(line)) {
            dropped++;
            changed = true;
            continue;
        }
        flush();
        out.push(line);
    }
    flush();
    return changed ? out.join("\n") : text;
}
const STACK_FRAME_LINE = /^\s+(?:at\s+\S[^\n]{0,300}|File\s+"[^"\n]{1,300}",\s+line\s+\d+[^\n]{0,200})$/;
/** Collapse runs of >= 3 byte-identical recursive stack frames to 1 frame plus a count marker. */
export function collapseStackTraces(text) {
    if (typeof text !== "string" || !text.includes("\n"))
        return text;
    const lines = text.split("\n");
    const out = [];
    let changed = false;
    for (let i = 0; i < lines.length;) {
        const line = lines[i];
        if (STACK_FRAME_LINE.test(line)) {
            let j = i + 1;
            while (j < lines.length && lines[j] === line)
                j++;
            if (j - i >= 3) {
                out.push(line, `[${j - i - 1} identical stack frames omitted]`);
                changed = true;
                i = j;
                continue;
            }
        }
        out.push(line);
        i++;
    }
    return changed ? out.join("\n") : text;
}
/** Lossless markdown table cell padding removal outside fenced code blocks. */
export function collapseTablePadding(text) {
    if (typeof text !== "string" || !text.includes("|"))
        return text;
    const lines = text.split("\n");
    let fence = false;
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
            fence = !fence;
            continue;
        }
        if (fence || !trimmed.startsWith("|") || !trimmed.endsWith("|") || line.includes("\\|"))
            continue;
        if (importantLine(line))
            continue;
        const lead = line.slice(0, line.length - line.trimStart().length);
        const cells = trimmed.slice(1, -1).split("|");
        if (cells.length < 2 || !cells.some((c) => c.trim() !== ""))
            continue;
        const next = `${lead}| ${cells.map((c) => c.trim()).join(" | ")} |`;
        if (next.length < line.length) {
            lines[i] = next;
            changed = true;
        }
    }
    return changed ? lines.join("\n") : text;
}
const RUNAWAY_CHAR_RE = /([^\s\-=*_#~.|])\1{199,}/g;
/** Collapse runaway single-character repetition loops and consecutive multi-line block loops. */
export function collapseRepetitionLoops(text) {
    if (typeof text !== "string" || text.length < 120)
        return text;
    let out = text.replace(RUNAWAY_CHAR_RE, (run, ch) => `${ch.repeat(16)} [repeated '${ch}' x${run.length} collapsed]`);
    if (!out.includes("\n"))
        return out;
    const lines = out.split("\n");
    if (lines.length < 12)
        return out;
    let changed = false;
    const result = [];
    let i = 0;
    while (i < lines.length) {
        let matchedSpan = 0;
        let repeatCount = 1;
        for (const span of [2, 3]) {
            if (i + span * 6 > lines.length)
                continue;
            let valid = true;
            for (let s = 0; s < span; s++) {
                const l = lines[i + s];
                if (!l || l.trim().length < 6 || importantLine(l)) {
                    valid = false;
                    break;
                }
            }
            if (!valid)
                continue;
            let count = 1;
            while (i + (count + 1) * span <= lines.length) {
                let same = true;
                for (let s = 0; s < span; s++) {
                    if (lines[i + count * span + s] !== lines[i + s]) {
                        same = false;
                        break;
                    }
                }
                if (!same)
                    break;
                count++;
            }
            if (count >= 6) {
                matchedSpan = span;
                repeatCount = count;
                break;
            }
        }
        if (matchedSpan > 0) {
            for (let s = 0; s < matchedSpan; s++)
                result.push(lines[i + s]);
            result.push(`[${repeatCount - 1} repeated ${matchedSpan}-line blocks omitted]`);
            i += repeatCount * matchedSpan;
            changed = true;
        }
        else {
            result.push(lines[i]);
            i++;
        }
    }
    return changed ? result.join("\n") : out;
}
const TEMPLATE_VAR_RE = /\b(?:0x[0-9a-f]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\d+(?:\.\d+)?(?:ms|us|ns|s|m|h|kb|mb|gb|b|%)?)\b/gi;
function templateSkeleton(line) {
    if (!line || line.length > 2000)
        return null;
    const trimmed = line.trim();
    if (trimmed.length < 12 || importantLine(line))
        return null;
    let splitAt = -1;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === ":" || ch === "=") {
            splitAt = i + 1;
            break;
        }
    }
    if (splitAt < 2 || splitAt >= trimmed.length)
        return null;
    const head = trimmed.slice(0, splitAt);
    const tail = trimmed.slice(splitAt);
    const normTail = tail.replace(TEMPLATE_VAR_RE, "<#>");
    if (normTail === tail)
        return null;
    return `${head}${normTail}`;
}
/**
 * Conservatively fold runs of >= 5 consecutive non-diagnostic lines sharing an identical
 * prefix and variable-value template, retaining first and last samples. Linear O(n).
 */
export function foldTemplateRuns(text) {
    if (typeof text !== "string" || !text.includes("\n"))
        return text;
    const lines = text.split("\n");
    if (lines.length < 6)
        return text;
    const out = [];
    let changed = false;
    let i = 0;
    while (i < lines.length) {
        const sk = templateSkeleton(lines[i]);
        if (sk === null) {
            out.push(lines[i]);
            i++;
            continue;
        }
        let j = i + 1;
        while (j < lines.length && templateSkeleton(lines[j]) === sk)
            j++;
        const count = j - i;
        if (count >= 5) {
            out.push(lines[i], `[${count - 2} similar lines omitted]`, lines[j - 1]);
            changed = true;
        }
        else {
            for (let k = i; k < j; k++)
                out.push(lines[k]);
        }
        i = j;
    }
    return changed ? out.join("\n") : text;
}
export function applyStructuralCleaners(text) {
    let out = scrubBlobs(text);
    out = filterDebugLogs(out);
    out = collapseStackTraces(out);
    out = collapseTablePadding(out);
    out = collapseRepetitionLoops(out);
    out = foldTemplateRuns(out);
    return out;
}

/**
 * Shared, dependency-free helpers for command-family compressors.
 * Families only remove low-value rows; compress.js independently verifies
 * that every diagnostic, stack frame and summary line survived.
 */
import { FAILURE as D_FAILURE, WARNING as D_WARNING, SUMMARY_LOOSE, STACK as D_STACK, ANCHOR as D_ANCHOR, hasSummaryText, isImportantLine } from "../diagnostics.js";
const TEST_SUMMARY_LINE = /^\s{0,20}(?:Test Files\s+\d+|Test Suites:\s*\d+|Tests:\s*\d+|={2,}\s*\d+\s+(?:passed|failed)|\d+\s+passed\b|Ran\s+\d+\s+tests?|BUILD (?:SUCCESSFUL|FAILED))/i;
// Shell/git command inspection lives in ../git.js; re-exported for compatibility.
export { skipPrefixWords, splitSegments, shellWords, gitSubcommands } from "../git.js";
export const FAILURE = D_FAILURE;
export const WARNING = D_WARNING;
export const SUMMARY = SUMMARY_LOOSE;
// Quantifiers are bounded so adversarial single-line inputs stay linear.
export const STACK = D_STACK;
export const ANCHOR = D_ANCHOR;
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]{0,4096}(?:\x07|\x1b\\)|[@-_])/g;
export function clean(text) {
    return typeof text === "string" ? text.replace(ANSI, "").replace(/\r\n?/g, "\n") : "";
}
/** Configured output caps (conservative defaults for direct calls without ctx). */
export function familyLimits(ctx) {
    const pos = (n, d) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : d);
    return {
        maxLines: pos(ctx?.options?.maxOutputLines, 160),
        maxChars: pos(ctx?.options?.maxOutputChars, 16000),
    };
}
export function splitLines(text) { return clean(text).split("\n"); }
export function render(rows) { return rows.join("\n"); }
export function isImportant(line) {
    return FAILURE.test(line) || WARNING.test(line) || SUMMARY.test(line) || STACK.test(line) || ANCHOR.test(line) || isImportantLine(line);
}
export function isFailure(line) { return FAILURE.test(line); }
export function isNoiseMeter(line) {
    return /^\s*(?:\d{1,3}%\s*(?:\[[^\]]*\])?|\[[#=>.\s-]{6,}\]\s*\d{1,3}%|[-\\|/]\s*$)/.test(line);
}
export function dropMatching(rows, predicate) {
    const kept = [];
    let dropped = 0;
    for (const line of rows) {
        if (!isImportant(line) && predicate(line)) {
            dropped++;
            continue;
        }
        kept.push(line);
    }
    return { rows: kept, dropped };
}
export function foldMatching(rows, predicate, label) {
    const { rows: kept, dropped } = dropMatching(rows, predicate);
    if (!dropped)
        return { text: render(rows), dropped: 0 };
    return { text: `[${dropped} ${label}] ${render(kept)}`.replace("] ", "]\n"), dropped };
}
export function headTail(rows, max, label) {
    if (rows.length <= max)
        return render(rows);
    if (max <= 1)
        return `[${rows.length} ${label}]`;
    if (max === 2)
        return [rows[0], `[${rows.length - 1} ${label}]`].join("\n");
    const avail = max - 1;
    const head = Math.max(1, Math.ceil(avail * 0.6));
    const tail = Math.max(1, avail - head);
    const omitted = rows.length - head - tail;
    return [...rows.slice(0, head), `[${omitted} ${label}]`, ...rows.slice(-tail)].join("\n");
}
export function collapseBlank(rows, max = 1) {
    const out = [];
    let blanks = 0;
    for (const row of rows) {
        if (row.trim() === "") {
            blanks++;
            if (blanks > max)
                continue;
        }
        else
            blanks = 0;
        out.push(row);
    }
    return out;
}
export function compactRows(rows, max) {
    return headTail(collapseBlank(rows), max, "lines omitted");
}
/** Trim listing rows (important rows untouched), then cap to `maxLines` (never above `cap`). */
export function compactListing(text, ctx, cap = 160) {
    const { maxLines } = familyLimits(ctx);
    const rows = collapseBlank(splitLines(text)).map((r) => (isImportant(r) ? r : r.replace(/[ \t]+$/g, "")));
    if (rows.length <= maxLines)
        return render(rows);
    return compactRows(rows, Math.min(maxLines, cap));
}
/** Apply the shared line cap to already-folded rows. */
export function compactRowsCapped(rows, maxLines, cap = 160) {
    return compactRows(rows, Math.min(maxLines, cap));
}
/** Shared disclosure footer for families that drop >=2 progress rows. */
export function finishProgress(text, kept, dropped, tool, ctx) {
    const { maxLines, maxChars } = familyLimits(ctx);
    if (dropped < 2)
        return text;
    if (kept.length > maxLines - 2)
        return text;
    const out = `[${dropped} ${tool} progress rows omitted]\n${render(kept)}`;
    return out.length > maxChars || out.split("\n").length > maxLines ? text : out;
}
/** Shared body for noise-dropping CLI families (curl/kubectl/gradle-style rows). */
export function compressLineFamily(text, ctx, noise, tool) {
    try {
        const { maxLines, maxChars } = familyLimits(ctx);
        if (typeof text !== "string" || !text)
            return text;
        const rows = splitLines(text);
        const kept = [];
        let dropped = 0;
        for (const line of rows) {
            if (!isImportant(line) && noise.some((re) => re.test(line))) {
                dropped++;
                continue;
            }
            kept.push(line);
        }
        if (dropped < 3)
            return text;
        const out = `[${dropped} ${tool} progress rows omitted]\n${render(kept)}`;
        const outRows = out.split("\n");
        if (outRows.length > maxLines || out.length > maxChars)
            return text;
        const have = new Set(outRows);
        for (const line of rows)
            if (isImportant(line) && !have.has(line))
                return text;
        return out;
    }
    catch {
        return text;
    }
}
export function hasTestSummary(text) {
    // Line-anchored: a passing-test row such as "✓ keeps 3 passed rows" is not a summary.
    if (typeof text !== "string")
        return false;
    return hasSummaryText(text) || text.split("\n").some((line) => TEST_SUMMARY_LINE.test(line.slice(0, 2000)));
}

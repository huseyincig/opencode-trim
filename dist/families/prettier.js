import { splitLines, isImportant, finishProgress } from "./util.js";
/** prettier: keep "Code style issues found" and unformatted file list; drop checking/unchanged chatter. */
export const id = "prettier";
export const priority = 90;
const SUMMARY_ROW = /Code style issues found|All matched files use Prettier code style/i;
const NOISE = [/^\s*Checking formatting\.\.\.\s*$/i, /\s\d+ms\s+\((?:unchanged|cached)\)\s*$/, /^\s*(?:Unchanged|Skipping)\b/i];
export function match(ctx) { return ctx.program === "prettier"; }
export function compress(text, ctx) {
    if (typeof text !== "string" || !SUMMARY_ROW.test(text))
        return text;
    const kept = [];
    let dropped = 0;
    for (const line of splitLines(text)) {
        if (!isImportant(line) && NOISE.some((re) => re.test(line))) {
            dropped++;
            continue;
        }
        kept.push(line);
    }
    return finishProgress(text, kept, dropped, "prettier", ctx);
}

import { splitLines, isImportant, finishProgress } from "./util.ts";
/** ruff: keep all diagnostics and the "Found N errors" summary; drop resolution/download chatter. */
export const id: string = "ruff";
export const priority: number = 90;
const SUMMARY_ROW = /\bFound\s+\d+\s+errors?\b|All checks passed!/i;
const NOISE = [/^\s*(?:Resolved|Downloading|Downloaded|Installed|Installing|Prepared|Audited|Uninstalled|Updating|Building|Built)\b/];
export function match(ctx: any): boolean { return ctx.program === "ruff"; }
export function compress(text: string, ctx?: any): string {
  if (typeof text !== "string" || !SUMMARY_ROW.test(text)) return text;
  const kept = []; let dropped = 0;
  for (const line of splitLines(text)) {
    if (!isImportant(line) && NOISE.some((re) => re.test(line))) { dropped++; continue; }
    kept.push(line);
  }
  return finishProgress(text, kept, dropped, "ruff", ctx);
}

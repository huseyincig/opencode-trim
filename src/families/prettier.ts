import { splitLines, isImportant, finishProgress } from "./util.ts";
/** prettier: keep "Code style issues found" and unformatted file list; drop checking/unchanged chatter. */
export const id: string = "prettier";
export const priority: number = 90;
const SUMMARY_ROW = /Code style issues found|All matched files use Prettier code style/i;
const NOISE = [/^\s*Checking formatting\.\.\.\s*$/i, /\s\d+ms\s+\((?:unchanged|cached)\)\s*$/, /^\s*(?:Unchanged|Skipping)\b/i];
export function match(ctx: any): boolean { return ctx.program === "prettier"; }
export function compress(text: string, ctx?: any): string {
  if (typeof text !== "string" || !SUMMARY_ROW.test(text)) return text;
  const kept = []; let dropped = 0;
  for (const line of splitLines(text)) {
    if (!isImportant(line) && NOISE.some((re) => re.test(line))) { dropped++; continue; }
    kept.push(line);
  }
  return finishProgress(text, kept, dropped, "prettier", ctx);
}

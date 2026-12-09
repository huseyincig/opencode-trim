import { compactRowsCapped, familyLimits, foldMatching, isNoiseMeter, splitLines, type FamilyContext } from "./util.ts";

export const id = "gh";
export const priority = 84;
const POLL_NOISE = /^(?:Refreshing run status|Press Ctrl\+C|To see logs|Waiting for|Queued|In progress|\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏*]\s)/i;

export function match(ctx: FamilyContext): boolean {
  if (ctx.program !== "gh") return false;
  const cmd = String(ctx.command ?? "").toLowerCase();
  // Never alter machine-readable JSON, raw API payloads, or diffs/patches.
  if (/\s--(?:json|jq|template|patch|raw)\b|\bgh\s+api\b|\bgh\s+(?:pr|issue)\s+diff\b/.test(cmd)) return false;
  return /\bgh\s+(?:run|workflow|pr|issue)\s+(?:watch|view|list|checks|status)\b/.test(cmd);
}

export function compress(text: string, ctx?: FamilyContext): string {
  const { maxLines } = familyLimits(ctx);
  const { text: folded } = foldMatching(splitLines(text), (l) => POLL_NOISE.test(l.trim()) || isNoiseMeter(l), "status polling lines omitted");
  return compactRowsCapped(folded.split("\n"), maxLines, 140);
}

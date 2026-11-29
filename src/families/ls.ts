import { collapseBlank, compactRows, familyLimits, isImportant, splitLines, type FamilyContext } from "./util.ts";

export const id = "ls";
export const priority = 76;

export function match(ctx: FamilyContext): boolean {
  return ctx.program === "ls" || ctx.program === "eza" || ctx.program === "exa";
}

export function compress(text: string, ctx?: FamilyContext): string {
  const { maxLines } = familyLimits(ctx);
  const rows = collapseBlank(splitLines(text));
  // Preserve every entry unless listing exceeds output line budget; fold identical whitespace padding only.
  const trimmed = rows.map((r) => (isImportant(r) ? r : r.replace(/[ \t]+$/g, "")));
  if (trimmed.length <= maxLines) return trimmed.join("\n");
  return compactRows(trimmed, Math.min(maxLines, 160));
}

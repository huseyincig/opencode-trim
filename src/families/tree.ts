import { collapseBlank, compactRows, familyLimits, isImportant, splitLines, type FamilyContext } from "./util.ts";

export const id = "tree";
export const priority = 76;

export function match(ctx: FamilyContext): boolean {
  return ctx.program === "tree";
}

export function compress(text: string, ctx?: FamilyContext): string {
  const { maxLines } = familyLimits(ctx);
  const rows = collapseBlank(splitLines(text)).map((r) => (isImportant(r) ? r : r.replace(/[ \t]+$/g, "")));
  if (rows.length <= maxLines) return rows.join("\n");
  return compactRows(rows, Math.min(maxLines, 160));
}

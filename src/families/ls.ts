import { compactListing, type FamilyContext } from "./util.ts";

export const id = "ls";
export const priority = 76;

export function match(ctx: FamilyContext): boolean {
  return ctx.program === "ls" || ctx.program === "eza" || ctx.program === "exa";
}

export function compress(text: string, ctx?: FamilyContext): string {
  // Preserve every entry unless listing exceeds output line budget; fold identical whitespace padding only.
  return compactListing(text, ctx, 160);
}

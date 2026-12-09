import { compactListing, type FamilyContext } from "./util.ts";

export const id = "tree";
export const priority = 76;

export function match(ctx: FamilyContext): boolean {
  return ctx.program === "tree";
}

export function compress(text: string, ctx?: FamilyContext): string {
  return compactListing(text, ctx, 160);
}

import { compactListing } from "./util.js";
export const id = "tree";
export const priority = 76;
export function match(ctx) {
    return ctx.program === "tree";
}
export function compress(text, ctx) {
    return compactListing(text, ctx, 160);
}

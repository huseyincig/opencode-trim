import { compactRowsCapped, familyLimits, foldMatching, splitLines } from "./util.js";
export const id = "mypy";
export const priority = 88;
const NOISE = /^(?:LOG:\s|Checking\s|Build finished in|Processing\s|Metadata|Parsed\s|Reading\s|Writing\s|Cache\s)/i;
export function match(ctx) {
    return ctx.program === "mypy" || ctx.program === "dmypy" || ctx.program === "pyright" || ctx.program === "basedpyright";
}
export function compress(text, ctx) {
    const { maxLines } = familyLimits(ctx);
    const { text: folded } = foldMatching(splitLines(text), (l) => NOISE.test(l.trim()), "typecheck chatter lines omitted");
    return compactRowsCapped(folded.split("\n"), maxLines, 160);
}

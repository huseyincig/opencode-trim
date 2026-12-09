import { compactRowsCapped, familyLimits, foldMatching, splitLines, type FamilyContext } from "./util.ts";

export const id = "next";
export const priority = 82;
const NOISE = /^(?:Creating an optimized production build|Compiling\b|Linting and checking validity|Collecting page data|Generating static pages|Finalizing page optimization|Collecting build traces|Info\s+-|wait\s+-|event\s+-|info\s+-|\s*[○●◐◓◑◒⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏])/i;

export function match(ctx: FamilyContext): boolean {
  return ctx.program === "next" || ctx.program === "turbo" || ctx.program === "nx" || ctx.program === "vite";
}

export function compress(text: string, ctx?: FamilyContext): string {
  const { maxLines } = familyLimits(ctx);
  const { text: folded } = foldMatching(splitLines(text), (l) => NOISE.test(l.trim()), "build progress lines omitted");
  return compactRowsCapped(folded.split("\n"), maxLines, 140);
}

import { compressLineFamily } from "./util.ts";
/** gradle: drop up-to-date/no-source task rows; BUILD result, failing task output and warnings stay. */
export const id: string = "gradle";
export const priority: number = 60;
const PROGRAMS = new Set(["gradle", "gradlew"]);
const NOISE = [
  /^> Task \S+ (?:UP-TO-DATE|NO-SOURCE|FROM-CACHE|SKIPPED)\s*$/,
  /^> Configure project\b/,
  /^Starting a Gradle Daemon\b/,
  /^Download(?:ing)?\s+https?:\/\//,
  /^\s*<[-=]+>\s*\d+%/,
];
export function match(ctx: any): boolean { return PROGRAMS.has(String(ctx?.program ?? "").toLowerCase()); }
export function compress(text: string, ctx?: any): string {
  return compressLineFamily(text, ctx, NOISE, "gradle");
}

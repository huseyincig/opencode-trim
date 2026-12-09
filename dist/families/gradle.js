import { compressLineFamily } from "./util.js";
/** gradle: drop up-to-date/no-source task rows; BUILD result, failing task output and warnings stay. */
export const id = "gradle";
export const priority = 60;
const PROGRAMS = new Set(["gradle", "gradlew"]);
const NOISE = [
    /^> Task \S+ (?:UP-TO-DATE|NO-SOURCE|FROM-CACHE|SKIPPED)\s*$/,
    /^> Configure project\b/,
    /^Starting a Gradle Daemon\b/,
    /^Download(?:ing)?\s+https?:\/\//,
    /^\s*<[-=]+>\s*\d+%/,
];
export function match(ctx) { return PROGRAMS.has(String(ctx?.program ?? "").toLowerCase()); }
export function compress(text, ctx) {
    return compressLineFamily(text, ctx, NOISE, "gradle");
}

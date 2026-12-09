import { compressLineFamily } from "./util.js";
/** curl: drop progress-meter rows and "[N bytes data]" verbose lines; headers, body and errors stay. */
export const id = "curl";
export const priority = 60;
const PROGRAMS = new Set(["curl"]);
const NOISE = [
    /^\s*%\s+Total\b/,
    /^\s+Dload\s+Upload\b/,
    /^\s*\d{1,6}\s+[\d.]+[kMGTP]?\s+\d{1,6}\s+[\d.]+[kMGTP]?\s+\d/,
    /^\s*[{}<>]?\s*\[\d+ bytes data\]\s*$/,
];
export function match(ctx) { return PROGRAMS.has(String(ctx?.program ?? "").toLowerCase()); }
export function compress(text, ctx) {
    return compressLineFamily(text, ctx, NOISE, "curl");
}

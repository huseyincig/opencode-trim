import { chmodSync, existsSync } from 'node:fs';
import { redactSecrets } from "../redact.js";
export const DAY_MS = 86400000;
export const MAX_TEXT_CHARS = 1_000_000;
export const MAX_QUERY_TOKENS = 16;
export const MAX_TOKEN_CHARS = 64;
// Section-search work ceiling (bounded; never an unbounded scan).
export const SCAN_BATCH = 100;
export const SCAN_MAX_ROWS = 1000;
export const SCAN_MAX_CHARS = 8_000_000;
export function clampInt(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.trunc(n)));
}
/** Numeric primitive (or short numeric string) only; objects are never coerced. */
export function primNum(v) {
    return typeof v === 'number' ? v : typeof v === 'string' && v.length <= 32 && v.trim() ? Number(v) : NaN;
}
export function optInt(v) {
    const n = primNum(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
}
const PAD = 256; // pre-slice slack so a secret straddling the final cut is still redacted whole
/** Primitive metadata only; objects/functions/symbols are never coerced. Bounded before redaction. */
export function str(v, max = 512) {
    if (typeof v === 'number' || typeof v === 'boolean')
        return String(v).slice(0, max);
    if (typeof v !== 'string')
        return null;
    return redactSecrets(v.slice(0, max + PAD)).slice(0, max);
}
const MAX_JSON_CHARS = 65536;
const MAX_JSON_DEPTH = 8;
const MAX_JSON_NODES = 5000;
/**
 * Own-data walk of a host-provided value into a plain clone, then JSON. Returns null when the value is
 * too large/deep/complex, cyclic, or contains getters, functions, symbols or bigints. Never throws and
 * never invokes toJSON/getters/toString of the input.
 */
export function boundedJson(value) {
    try {
        let nodes = 0;
        let chars = 0;
        const seen = new Set();
        const bad = Symbol('bad');
        const walk = (v, depth) => {
            if (++nodes > MAX_JSON_NODES)
                return bad;
            if (v === null)
                return null;
            const t = typeof v;
            if (t === 'string') {
                chars += v.length;
                return chars > MAX_JSON_CHARS ? bad : v;
            }
            if (t === 'number') {
                chars += 8;
                return Number.isFinite(v) ? v : null;
            }
            if (t === 'boolean') {
                chars += 5;
                return v;
            }
            if (t !== 'object' || depth >= MAX_JSON_DEPTH || seen.has(v))
                return bad;
            const isArr = Array.isArray(v);
            if (!isArr) {
                const proto = Object.getPrototypeOf(v);
                if (proto !== Object.prototype && proto !== null)
                    return bad;
            }
            seen.add(v);
            let out;
            if (isArr) {
                if (v.length > MAX_JSON_NODES)
                    return bad;
                out = [];
                for (let i = 0; i < v.length; i++) {
                    const d = Object.getOwnPropertyDescriptor(v, i);
                    if (d && !('value' in d))
                        return bad;
                    const x = d ? walk(d.value, depth + 1) : null;
                    if (x === bad)
                        return bad;
                    out.push(x);
                }
            }
            else {
                out = Object.create(null);
                for (const k of Object.keys(v)) {
                    chars += k.length;
                    if (chars > MAX_JSON_CHARS)
                        return bad;
                    const d = Object.getOwnPropertyDescriptor(v, k);
                    if (!d || !('value' in d))
                        return bad;
                    if (d.value === undefined)
                        continue;
                    const x = walk(d.value, depth + 1);
                    if (x === bad)
                        return bad;
                    out[k] = x;
                }
            }
            seen.delete(v);
            return out;
        };
        const clone = walk(value, 0);
        if (clone === bad)
            return null;
        const json = JSON.stringify(clone);
        return typeof json === 'string' ? json : null;
    }
    catch {
        return null;
    }
}
export function tokensColumn(raw) {
    if (raw == null)
        return null;
    const s = typeof raw === 'string' ? raw.slice(0, MAX_JSON_CHARS + PAD) : boundedJson(raw);
    return s == null ? null : redactSecrets(s).slice(0, MAX_JSON_CHARS);
}
export function secureFile(path) {
    for (const p of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
        try {
            if (existsSync(p))
                chmodSync(p, 0o600);
        }
        catch { }
    }
}

import { chmodSync, existsSync } from 'node:fs';
import { redactSecrets } from '../redact.ts';

export const DAY_MS = 86400000;
export const MAX_TEXT_CHARS = 1_000_000;
export const MAX_QUERY_TOKENS = 16;
export const MAX_TOKEN_CHARS = 64;

// Section-search work ceiling (bounded; never an unbounded scan).
export const SCAN_BATCH = 100;
export const SCAN_MAX_ROWS = 1000;
export const SCAN_MAX_CHARS = 8_000_000;

export interface StoreContext {
  readonly dbPath: string;
  readonly memory: boolean;
  readonly retentionMs: number;
  readonly hasExplicitMaxResults: boolean;
  readonly defaultLimit: number;
  readonly defaultSnippet: number;
  readonly vaultCap: number;
  isClosed(): boolean;
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** Numeric primitive (or short numeric string) only; objects are never coerced. */
export function primNum(v: unknown): number {
  return typeof v === 'number' ? v : typeof v === 'string' && v.length <= 32 && v.trim() ? Number(v) : NaN;
}

export function optInt(v: unknown): number | null {
  const n = primNum(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

const PAD = 256; // pre-slice slack so a secret straddling the final cut is still redacted whole

/** Primitive metadata only; objects/functions/symbols are never coerced. Bounded before redaction. */
export function str(v: unknown, max: number = 512): string | null {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v).slice(0, max);
  if (typeof v !== 'string') return null;
  return redactSecrets(v.slice(0, max + PAD)).slice(0, max);
}

const MAX_JSON_CHARS = 65536;
const MAX_JSON_DEPTH = 8;
const MAX_JSON_NODES = 5000;

interface JsonWalkState {
  nodes: number;
  chars: number;
  seen: Set<unknown>;
  bad: symbol;
}

function walkJsonValue(v: any, depth: number, st: JsonWalkState): any {
  if (++st.nodes > MAX_JSON_NODES) return st.bad;
  if (v === null) return null;
  const t = typeof v;
  if (t === 'string') { st.chars += v.length; return st.chars > MAX_JSON_CHARS ? st.bad : v; }
  if (t === 'number') { st.chars += 8; return Number.isFinite(v) ? v : null; }
  if (t === 'boolean') { st.chars += 5; return v; }
  if (t !== 'object') return st.bad;
  return walkJsonContainer(v, depth, st);
}

function walkJsonContainer(v: any, depth: number, st: JsonWalkState): any {
  if (depth >= MAX_JSON_DEPTH || st.seen.has(v)) return st.bad;
  const isArr = Array.isArray(v);
  if (!isArr) {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return st.bad;
  }
  st.seen.add(v);
  const out = isArr ? walkJsonArray(v, depth, st) : walkJsonObject(v, depth, st);
  st.seen.delete(v);
  return out;
}

function walkJsonArray(v: any[], depth: number, st: JsonWalkState): any {
  if (v.length > MAX_JSON_NODES) return st.bad;
  const out: any[] = [];
  for (let i = 0; i < v.length; i++) {
    const d = Object.getOwnPropertyDescriptor(v, i);
    if (d && !('value' in d)) return st.bad;
    const x: any = d ? walkJsonValue(d.value, depth + 1, st) : null;
    if (x === st.bad) return st.bad;
    out.push(x);
  }
  return out;
}

function walkJsonObject(v: any, depth: number, st: JsonWalkState): any {
  const out = Object.create(null);
  for (const k of Object.keys(v)) {
    st.chars += k.length;
    if (st.chars > MAX_JSON_CHARS) return st.bad;
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d || !('value' in d)) return st.bad;
    if (d.value === undefined) continue;
    const x: any = walkJsonValue(d.value, depth + 1, st);
    if (x === st.bad) return st.bad;
    out[k] = x;
  }
  return out;
}

/**
 * Own-data walk of a host-provided value into a plain clone, then JSON. Returns null when the value is
 * too large/deep/complex, cyclic, or contains getters, functions, symbols or bigints. Never throws and
 * never invokes toJSON/getters/toString of the input.
 */
export function boundedJson(value: unknown): string | null {
  try {
    const st: JsonWalkState = { nodes: 0, chars: 0, seen: new Set(), bad: Symbol('bad') };
    const clone = walkJsonValue(value, 0, st);
    if (clone === st.bad) return null;
    const json = JSON.stringify(clone);
    return typeof json === 'string' ? json : null;
  } catch {
    return null;
  }
}

export function tokensColumn(raw: unknown): string | null {
  if (raw == null) return null;
  const s = typeof raw === 'string' ? raw.slice(0, MAX_JSON_CHARS + PAD) : boundedJson(raw);
  return s == null ? null : redactSecrets(s).slice(0, MAX_JSON_CHARS);
}

export function secureFile(path: string): void {
  for (const p of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
    try {
      if (existsSync(p)) chmodSync(p, 0o600);
    } catch {}
  }
}

import { homedir } from 'node:os';
import { join, resolve as resolvePath, isAbsolute } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { estimateRequest } from "./pressure.js";
export const TOOL_NAME = 'trim_history_search';
export const EXPAND_TOOL_NAME = 'trim_expand';
export const MAX_QUERY = 500;
const FALLBACK_CHARS = 2_000_000;
const MAX_MESSAGES = 20_000;
const MAX_DEPTH = 6;
const SKIP_KEYS = new Set(['data', 'base64', 'bytes', 'blob', 'image', 'media']);
const DATA_URI_RE = /^data:[^;,\s]{1,80};base64,/i;
export function obj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
export function defaultDbPath() {
    const base = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
    return join(base, 'opencode-trim', 'memory.db');
}
export function payload(e) {
    return obj(e?.data) ? e.data : obj(e?.properties) ? e.properties : (obj(e) ? e : {});
}
export function validReg(r) {
    if (!r || typeof r.dispose !== 'function')
        throw new Error('opencode-trim memory: host registration is missing dispose()');
    return r;
}
export function pick(...vals) {
    return vals.find((v) => v !== undefined && v !== null);
}
export function sessionOf(e) {
    const p = payload(e);
    const s = pick(p.sessionID, e?.sessionID);
    return typeof s === 'string' && s ? s : undefined;
}
function nativeTokensFromContext(c) {
    const list = Array.isArray(c) ? c : Array.isArray(c?.messages) ? c.messages : null;
    if (!list || !list.length)
        return undefined;
    const lim = Math.min(list.length, MAX_MESSAGES);
    let start = 0;
    for (let i = lim - 1; i >= 0; i--) {
        const m = list[i];
        if (obj(m) && m.type === 'compaction' && m.status === 'completed') {
            start = i + 1;
            break;
        }
    }
    for (let i = lim - 1; i >= start; i--) {
        const m = list[i];
        if (!obj(m))
            continue;
        const role = m.type ?? m.role ?? m.info?.role;
        if (role !== 'assistant')
            continue;
        const t = obj(m.tokens) ? m.tokens : obj(m.info?.tokens) ? m.info.tokens : undefined;
        if (!t)
            continue;
        const input = typeof t.input === 'number' && Number.isFinite(t.input) && t.input >= 0 ? t.input : undefined;
        if (input === undefined)
            continue;
        const read = obj(t.cache) && typeof t.cache.read === 'number' && Number.isFinite(t.cache.read) ? Math.max(0, t.cache.read) : 0;
        const write = obj(t.cache) && typeof t.cache.write === 'number' && Number.isFinite(t.cache.write) ? Math.max(0, t.cache.write) : 0;
        const total = Math.trunc(input + read + write);
        if (total > 0)
            return total;
    }
    return undefined;
}
function normalizeMessages(list) {
    const out = [];
    for (const m of list.slice(0, MAX_MESSAGES)) {
        const emptyArr = Array.isArray(m?.content) && m.content.length === 0;
        if (!obj(m) || (m.content !== undefined && m.content !== null && !emptyArr)) {
            out.push(m);
            continue;
        }
        if (Array.isArray(m.parts) && m.parts.length > 0)
            out.push({ ...m, content: m.parts });
        else if (typeof m.text === 'string' && m.text.length > 0)
            out.push({ ...m, content: m.text });
        else if (typeof m.text === 'string')
            out.push({ ...m, content: m.text });
        else if (Array.isArray(m.parts))
            out.push({ ...m, content: m.parts });
        else
            out.push(m);
    }
    return out;
}
function textChars(root) {
    const budget = { left: FALLBACK_CHARS, seen: 0 };
    const walk = (v, depth) => {
        if (budget.left <= 0 || depth > MAX_DEPTH)
            return;
        if (typeof v === 'string') {
            if (!DATA_URI_RE.test(v.slice(0, 128)))
                budget.left -= v.length;
            return;
        }
        if (v === null || typeof v !== 'object')
            return;
        if (++budget.seen > 200_000) {
            budget.left = 0;
            return;
        }
        if (Array.isArray(v)) {
            for (const x of v)
                walk(x, depth + 1);
            return;
        }
        for (const k of Object.keys(v))
            if (!SKIP_KEYS.has(k))
                walk(v[k], depth + 1);
    };
    walk(root, 0);
    return Math.max(0, FALLBACK_CHARS - Math.max(0, budget.left));
}
export function estimateContext(c, opts) {
    try {
        if (!Array.isArray(c) && !obj(c))
            return undefined;
        if (opts?.preferNative === true) {
            const native = nativeTokensFromContext(c);
            if (native !== undefined)
                return native;
        }
        const req = Array.isArray(c)
            ? { messages: normalizeMessages(c), system: [], tools: {} }
            : { ...c, messages: Array.isArray(c.messages) ? normalizeMessages(c.messages) : c.messages };
        let est = 0;
        try {
            est = estimateRequest(req, new Map(), { outputReserveTokens: 8192 }).estimatedTokens;
        }
        catch { }
        const chars = textChars(c);
        if (chars > 0 && !(est >= chars / 9))
            return Math.ceil(chars / 3);
        return est > 0 ? est : undefined;
    }
    catch {
        return undefined;
    }
}
export async function contextTokens(ctx, sessionID) {
    try {
        return estimateContext(await ctx.session.context({ sessionID }), { preferNative: true });
    }
    catch {
        return undefined;
    }
}
export function canonDir(v) {
    try {
        if (typeof v !== 'string' || !v || !isAbsolute(v) || v.includes('\0'))
            return undefined;
        try {
            return realpathSync(v);
        }
        catch {
            return resolvePath(v);
        }
    }
    catch {
        return undefined;
    }
}
/**
 * Fail-closed attribution on a multi-location server. Reads every location candidate so no
 * precedence can hide another: 'absent' | 'ambiguous' | 'conflict' | 'local' | 'foreign'.
 */
export function locationState(e, localDir) {
    try {
        const dirs = new Set();
        for (const holder of [e, e?.data, e?.properties, e?.context, e?.session]) {
            const loc = holder?.location;
            if (loc === undefined || loc === null)
                continue;
            if (!obj(loc))
                return 'ambiguous';
            const raw = loc.directory;
            if (raw === undefined || raw === null)
                continue;
            const dir = canonDir(raw);
            if (dir === undefined)
                return 'ambiguous';
            dirs.add(dir);
        }
        if (dirs.size === 0)
            return 'absent';
        if (dirs.size > 1)
            return 'conflict';
        if (!localDir)
            return 'ambiguous';
        return dirs.has(localDir) ? 'local' : 'foreign';
    }
    catch {
        return 'ambiguous';
    }
}
export function agentOf(event) {
    for (const v of [event?.agent, event?.agentID, event?.agentName, event?.metadata?.agent, event?.data?.agent, event?.context?.agent, event?.session?.agent]) {
        if (typeof v === 'string' && v)
            return v;
        if (obj(v) && typeof v.name === 'string' && v.name)
            return v.name;
        if (obj(v) && typeof v.id === 'string' && v.id)
            return v.id;
    }
    return undefined;
}
export function callHook(fn, arg) {
    if (typeof fn !== 'function')
        return;
    try {
        fn(arg);
    }
    catch { /* observer only */ }
}
export function sessionIdOf(context) {
    const s = pick(context?.sessionID, context?.sessionId, context?.session?.id);
    return typeof s === 'string' && s ? s : undefined;
}
export function memoryDbBytes(dbPath) {
    if (typeof dbPath !== 'string' || !dbPath || dbPath === ':memory:')
        return null;
    try {
        let total = statSync(dbPath).size;
        for (const suffix of ['-wal', '-journal']) {
            try {
                total += statSync(`${dbPath}${suffix}`).size;
            }
            catch { /* no sidecar file */ }
        }
        return total;
    }
    catch {
        return null;
    }
}
function sectionLabel(name) {
    return name.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}
export function formatHistoryRows(rows) {
    if (!rows.length)
        return 'No matching compaction history for this project.';
    return rows.map((r) => `[${r.date.slice(0, 10)}] session ${r.session_id ?? '?'}:${r.section ? ` [${sectionLabel(r.section)}]` : ''} ${r.snippet.replace(/\s+/g, ' ').trim()}`).join('\n');
}

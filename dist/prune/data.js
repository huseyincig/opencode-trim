import { types } from 'node:util';
/** Hard per-message / per-request content-part budgets. Over budget fails closed (no pruning). */
export const MAX_PARTS_PER_MESSAGE = 500;
export const MAX_PARTS_TOTAL = 50000;
export const KEY_MAX = 512;
/** Default number of lines a read returns when no limit/endLine is given. */
export const READ_DEFAULT_LINES = 2000;
export const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env', '--attr-source']);
/** Read an own plain data property; never invoke accessors or inherited getters. */
export function data(o, k) {
    if (o === null || typeof o !== 'object' || types.isProxy(o))
        return undefined;
    const d = Object.getOwnPropertyDescriptor(o, k);
    return d && 'value' in d ? d.value : undefined;
}
export function isArr(x) {
    return Array.isArray(x) && !types.isProxy(x);
}
/** Own-data array element. */
export function at(arr, i) {
    return data(arr, String(i));
}
/** True when an object has an accessor, a Proxy, or too many keys: such objects are never trusted. */
export function trapped(o) {
    if (o === null || typeof o !== 'object')
        return false;
    if (types.isProxy(o))
        return true;
    const keys = Reflect.ownKeys(o);
    if (keys.length > 256)
        return true;
    for (const k of keys) {
        const d = Object.getOwnPropertyDescriptor(o, k);
        if (d && !('value' in d))
            return true;
    }
    return false;
}
export function writable(o, k) {
    if (o === null || typeof o !== 'object' || types.isProxy(o))
        return false;
    const d = Object.getOwnPropertyDescriptor(o, k);
    return !!d && 'value' in d && d.writable === true;
}
export function obj(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x) && !types.isProxy(x);
}
const MEDIA_FIELDS = ['attachments', 'files', 'file', 'image', 'images', 'media'];
export function hasMedia(o) {
    return obj(o) && MEDIA_FIELDS.some((k) => {
        const v = data(o, k);
        // An empty array carries no media.
        return v != null && !(Array.isArray(v) && v.length === 0);
    });
}
export function safeString(x) {
    return typeof x === 'string' ? x : '';
}
export function fingerprint(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++)
        h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16);
}
export function getInput(part) {
    const i = data(part, 'input');
    if (obj(i))
        return i;
    const si = data(data(part, 'state'), 'input');
    return obj(si) ? si : {};
}
export function pathOf(input) {
    return safeString(data(input, 'path') ?? data(input, 'filePath') ?? data(input, 'file_path') ?? data(input, 'directory') ?? '.') || '.';
}
export function gitBase(w) {
    return (String(w).replace(/\\/g, '/').split('/').at(-1) ?? '').replace(/\.(?:exe|cmd)$/i, '').toLowerCase();
}
/**
 * Deterministic message key for OpenCode V2 Prompt.Message objects that may omit `msg.id`.
 * Never hashes mutable tool outputs, so the key stays invariant before and after pruning.
 */
export function stableMessageKey(msg) {
    if (!obj(msg) || trapped(msg))
        return '';
    const rawId = data(msg, 'id');
    if (typeof rawId === 'string' && rawId)
        return rawId;
    let h = 2166136261;
    const feed = (s) => {
        for (let i = 0; i < s.length; i++)
            h = Math.imul(h ^ s.charCodeAt(i), 16777619);
        h = Math.imul(h ^ 0x1f, 16777619);
    };
    const role = data(msg, 'role') ?? data(msg, 'type');
    feed(typeof role === 'string' ? role : '');
    const rawContent = data(msg, 'content');
    if (typeof rawContent === 'string') {
        feed(rawContent.slice(0, 512));
        feed(String(rawContent.length));
    }
    else if (isArr(rawContent)) {
        const lim = Math.min(rawContent.length, 64);
        feed(String(rawContent.length));
        for (let i = 0; i < lim; i++) {
            const part = at(rawContent, i);
            if (!obj(part) || trapped(part))
                continue;
            const ptype = data(part, 'type');
            feed(typeof ptype === 'string' ? ptype : '');
            const pid = data(part, 'id') ?? data(part, 'callID') ?? data(part, 'toolCallId');
            if (typeof pid === 'string')
                feed(pid);
            const pname = data(part, 'name') ?? data(part, 'toolName') ?? data(part, 'tool');
            if (typeof pname === 'string')
                feed(pname);
            if (ptype === 'text') {
                const t = data(part, 'text');
                if (typeof t === 'string') {
                    feed(t.slice(0, 256));
                    feed(String(t.length));
                }
            }
            else if (ptype === 'tool' || ptype === 'tool-call' || ptype === 'tool-result') {
                const inp = getInput(part);
                if (obj(inp) && !trapped(inp)) {
                    const p = data(inp, 'filePath') ?? data(inp, 'path') ?? data(inp, 'file_path') ?? data(inp, 'command') ?? data(inp, 'pattern') ?? data(inp, 'url');
                    if (typeof p === 'string')
                        feed(p.slice(0, 256));
                    const off = data(inp, 'offset') ?? data(inp, 'startLine');
                    const cnt = data(inp, 'limit') ?? data(inp, 'endLine');
                    if (typeof off === 'number')
                        feed(`o:${off}`);
                    if (typeof cnt === 'number')
                        feed(`l:${cnt}`);
                }
            }
        }
    }
    return `m_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

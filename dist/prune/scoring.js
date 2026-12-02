import { types } from 'node:util';
import { MAX_PARTS_PER_MESSAGE, at, data, getInput, isArr, obj, pathOf, trapped } from "./data.js";
export function scorePruningCandidate(savedChars, suffixChars) {
    if (!Number.isFinite(savedChars) || savedChars <= 0 || !Number.isFinite(suffixChars) || suffixChars < 0)
        return -Infinity;
    return Math.max(Number.MIN_VALUE, savedChars / (1 + suffixChars / savedChars));
}
const RELEVANCE_STOP = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'your', 'have', 'been', 'will', 'were', 'when',
    'what', 'where', 'which', 'about', 'after', 'before', 'line', 'lines', 'file', 'files', 'true', 'false',
    'null', 'undefined', 'const', 'return', 'function', 'export', 'import', 'type', 'string', 'number', 'object',
    'tool', 'shell', 'read', 'grep', 'glob', 'echo', 'recent', 'turn', 'working', 'check', 'run', 'test', 'output',
]);
function addRelevanceTerms(raw, terms, limit = 64) {
    if (typeof raw !== 'string' || !raw || terms.size >= limit)
        return;
    const slice = raw.length > 2000 ? raw.slice(0, 2000) : raw;
    for (const pm of slice.match(/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+/gi) ?? []) {
        const p = pm.replace(/^\.\/+/, '').toLowerCase();
        if (p.length >= 4 && p.length <= 120) {
            terms.add(p);
            const base = p.split('/').at(-1) ?? '';
            if (base.length >= 4)
                terms.add(base);
        }
        if (terms.size >= limit)
            return;
    }
    for (const wm of slice.match(/[a-z][a-z0-9_-]{2,47}/gi) ?? []) {
        const w = wm.toLowerCase();
        if (w.length < 3 || RELEVANCE_STOP.has(w))
            continue;
        terms.add(w);
        if (terms.size >= limit)
            return;
    }
}
/** Extract bounded active-task terms/paths from SessionWorkingState and the recent tail (zero-LLM, O(1) bounded). */
export function extractActiveTerms(messages, tail, workingState) {
    const terms = new Set();
    const MAX_TERMS = 64;
    if (obj(workingState)) {
        const files = data(workingState, 'activeFiles');
        if (isArr(files)) {
            for (const f of files.slice(-16)) {
                const p = obj(f) ? data(f, 'path') : undefined;
                if (typeof p === 'string' && p) {
                    const norm = p.replace(/\\/g, '/').replace(/^\.\/+/, '').toLowerCase();
                    terms.add(norm);
                    const base = norm.split('/').at(-1) ?? '';
                    if (base.length >= 4)
                        terms.add(base);
                    addRelevanceTerms(norm, terms, MAX_TERMS);
                }
            }
        }
        const errs = data(workingState, 'openErrors');
        if (isArr(errs)) {
            for (const er of errs.slice(-8)) {
                if (!obj(er) || data(er, 'status') !== 'open')
                    continue;
                addRelevanceTerms(data(er, 'command'), terms, MAX_TERMS);
                addRelevanceTerms(data(er, 'summary'), terms, MAX_TERMS);
            }
        }
    }
    if (isArr(messages)) {
        const start = Math.max(0, Math.min(messages.length, tail));
        let scanned = 0;
        for (let mi = start; mi < messages.length && scanned < 12000 && terms.size < MAX_TERMS; mi++) {
            const msg = at(messages, mi);
            if (!obj(msg) || trapped(msg))
                continue;
            const content = data(msg, 'content');
            if (typeof content === 'string') {
                addRelevanceTerms(content, terms, MAX_TERMS);
                scanned += Math.min(content.length, 2000);
            }
            else if (isArr(content)) {
                for (let pi = 0; pi < Math.min(content.length, 32) && terms.size < MAX_TERMS; pi++) {
                    const part = at(content, pi);
                    if (!obj(part) || trapped(part))
                        continue;
                    const pt = data(part, 'type');
                    if (pt === 'text') {
                        const t = data(part, 'text');
                        if (typeof t === 'string') {
                            addRelevanceTerms(t, terms, MAX_TERMS);
                            scanned += Math.min(t.length, 2000);
                        }
                    }
                    else if (pt === 'tool-call' || pt === 'tool') {
                        const inp = getInput(part);
                        if (obj(inp) && !trapped(inp)) {
                            for (const k of ['filePath', 'path', 'file_path', 'command', 'pattern']) {
                                addRelevanceTerms(data(inp, k), terms, MAX_TERMS);
                            }
                        }
                    }
                }
            }
        }
    }
    return terms;
}
/**
 * Effective tool-result character budget for `dueToSize`.
 * When real/estimated model window pressure is unavailable, falls back to `options.pruneAfterToolChars`.
 * When the model's `usableTokens` and `ratio` are known, scales the size budget proportionally to the
 * active window so low-pressure sessions (e.g. 15%-40% of a 400k window) never bust warm prompt caches
 * over a tiny fixed 75k char ceiling.
 */
export function effectiveToolCharBudget(options, pressure) {
    const base = typeof options?.pruneAfterToolChars === 'number' && Number.isFinite(options.pruneAfterToolChars)
        ? options.pruneAfterToolChars
        : 75000;
    // Respect explicit tight budgets (< 75k default) configured intentionally by the caller.
    if (base < 75000)
        return base;
    const ratio = pressure?.ratio;
    const usableTokens = pressure?.usableTokens;
    if (typeof ratio === 'number' && Number.isFinite(ratio) &&
        typeof usableTokens === 'number' && Number.isFinite(usableTokens) && usableTokens > 0) {
        const startRatio = typeof options?.pressureStartRatio === 'number' && Number.isFinite(options.pressureStartRatio)
            ? options.pressureStartRatio
            : 0.65;
        const scaled = Math.floor(usableTokens * 3 * startRatio * 0.75);
        return Math.max(base, scaled);
    }
    return base;
}
/** Deterministic zero-LLM relevance score in [0, 1] measuring overlap with active task files/terms and working-set read frequency. */
export function scorePruningRelevance(entry, activeTerms, hotspot) {
    if (!entry)
        return 0;
    let score = 0;
    if (entry.name === 'read' && typeof entry.readPath === 'string' && entry.readPath && hotspot?.readPathFreq) {
        const freq = hotspot.readPathFreq.get(entry.readPath) ?? 0;
        if (freq >= 2) {
            score += Math.min(0.35, 0.25 + (freq - 2) * 0.05);
            if (typeof entry.length === 'number' && entry.length <= 8000)
                score += 0.1;
        }
    }
    if (!activeTerms || activeTerms.size === 0)
        return Math.min(1, Math.round(score * 1000) / 1000);
    const rawPath = pathOf(entry.input ?? {});
    const explicitPath = entry.readPath || (rawPath !== '.' ? rawPath : '');
    const targetRaw = String(explicitPath || data(entry.input, 'command') || data(entry.input, 'pattern') || data(entry.input, 'url') || '')
        .replace(/\\/g, '/')
        .toLowerCase();
    if (targetRaw && targetRaw !== '.') {
        const base = targetRaw.split('/').at(-1) ?? '';
        for (const term of activeTerms) {
            if (term.includes('/') && (targetRaw === term || targetRaw.endsWith(`/${term}`))) {
                score += 0.65;
                break;
            }
            if (base && base.length >= 4 && term === base) {
                score += 0.45;
                break;
            }
        }
    }
    const sample = (typeof entry.original === 'string' ? entry.original.slice(0, 1800) : '') + ' ' + targetRaw;
    const lower = sample.toLowerCase();
    let hits = 0;
    for (const term of activeTerms) {
        if (term.length < 4)
            continue;
        if (lower.includes(term)) {
            hits++;
            if (hits >= 5)
                break;
        }
    }
    score += hits * 0.1;
    return Math.min(1, Math.round(score * 1000) / 1000);
}
/** Bounded size walk: never stringifies a huge/cyclic input (cap 200k chars, 2000 nodes). */
function boundedChars(value, cap = 200_000) {
    let chars = 0, nodes = 0;
    const stack = [[value, 0]];
    while (stack.length && chars < cap && nodes < 2000) {
        const [v, depth] = stack.pop();
        nodes++;
        if (typeof v === 'string')
            chars += Math.min(v.length, cap);
        else if (typeof v === 'number' || typeof v === 'boolean')
            chars += 8;
        else if (v !== null && typeof v === 'object' && !types.isProxy(v) && depth < 6) {
            let seen = 0;
            for (const k in v) {
                if (!Object.prototype.hasOwnProperty.call(v, k))
                    continue;
                if (++seen > 200)
                    break;
                chars += k.length + 4;
                const d = Object.getOwnPropertyDescriptor(v, k);
                if (d && 'value' in d)
                    stack.push([d.value, depth + 1]);
            }
        }
    }
    return Math.min(chars, cap);
}
const TOKEN_SCAN_BYTES = 1_000_000;
/** Token estimate for a model message without JSON.stringify (host messages can be cyclic). */
export function messageTokens(msg) {
    let tokens = 8;
    let budget = TOKEN_SCAN_BYTES;
    const cost = (s) => {
        let n;
        if (s.length <= budget) {
            n = Buffer.byteLength(s, 'utf8');
            budget -= s.length;
        }
        else {
            n = s.length * 3;
            budget = 0;
        }
        return Math.ceil(n / 3) + 4;
    };
    const mrc = data(msg, 'reasoning_content');
    if (typeof mrc === 'string')
        tokens += cost(mrc);
    const raw = data(msg, 'content');
    if (typeof raw === 'string')
        tokens += cost(raw);
    const parts = isArr(raw) ? raw : [];
    const n = Math.min(parts.length, MAX_PARTS_PER_MESSAGE);
    for (let i = 0; i < n; i++) {
        const part = at(parts, i);
        if (!obj(part))
            continue;
        const ptext = data(part, 'text');
        if (typeof ptext === 'string')
            tokens += cost(ptext);
        else {
            const preason = data(part, 'reasoning');
            if (typeof preason === 'string')
                tokens += cost(preason);
        }
        const res = data(part, 'result'), rv = data(res, 'value'), rc = data(res, 'content');
        if (typeof res === 'string')
            tokens += cost(res);
        else if (typeof rv === 'string')
            tokens += cost(rv);
        else {
            for (const list of [rv, rc]) {
                if (!isArr(list))
                    continue;
                const m = Math.min(list.length, 200);
                for (let j = 0; j < m; j++) {
                    const item = at(list, j);
                    const t = obj(item) ? data(item, 'text') : undefined;
                    if (typeof t === 'string')
                        tokens += cost(t);
                }
            }
        }
        const pt = data(part, 'type');
        if (pt === 'media' || pt === 'image' || pt === 'file')
            tokens += 4000;
        const st = data(part, 'state');
        const so = data(st, 'output');
        if (pt === 'tool' && typeof so === 'string')
            tokens += cost(so);
        else if (pt === 'tool') {
            const sc = data(st, 'content');
            if (isArr(sc)) {
                const m = Math.min(sc.length, 200);
                for (let j = 0; j < m; j++) {
                    const item = at(sc, j);
                    const t = obj(item) ? data(item, 'text') : undefined;
                    if (typeof t === 'string')
                        tokens += cost(t);
                }
            }
        }
        const pin = data(part, 'input') ?? data(st, 'input');
        if (pin !== undefined)
            tokens += Math.ceil(boundedChars(pin) / 3) + 4;
    }
    return tokens;
}

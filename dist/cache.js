/** Prompt-cache-aware owner: keep a stable drop set until a natural bust or force band. */
import { ownData, isPlainArray, isTrimMeshProtected, MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, evaluateCacheBreakEven, effectiveToolCharBudget } from "./prune.js";
export { evaluateCacheBreakEven };
function hash(input) {
    let h = 2166136261;
    for (let i = 0; i < input.length; i++)
        h = Math.imul(h ^ input.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16);
}
function stable(value) {
    try {
        return JSON.stringify(value) ?? '';
    }
    catch {
        return '';
    }
}
export function requestIdentity(event) {
    const model = `${event?.model?.providerID ?? ''}/${event?.model?.id ?? ''}/${event?.model?.variant ?? ''}`;
    const tools = Object.entries(event?.tools ?? {}).sort(([a], [b]) => a.localeCompare(b))
        .map(([key, val]) => [key, val?.description ?? '']);
    const system = event?.system ?? [];
    const msgs = event?.messages;
    const first = Array.isArray(msgs) ? [0, 1].map(i => { const x = ownData(msgs, String(i)); return ownData(x, 'id') ?? ownData(x, 'role') ?? ''; }) : [];
    return hash(stable({ model, tools, system, first }));
}
/** Text chars of a result: plain string, value string, or text items in value[]/content[] arrays (first 200 items). */
function textChars(r) {
    if (typeof r === 'string')
        return r.length;
    if (r === null || typeof r !== 'object')
        return 0;
    const v = ownData(r, 'value');
    let n = typeof v === 'string' ? v.length : 0;
    for (const list of [v, ownData(r, 'content')]) {
        if (!isPlainArray(list))
            continue;
        const m = Math.min(list.length, 200);
        for (let i = 0; i < m; i++) {
            const t = ownData(ownData(list, String(i)), 'text');
            if (typeof t === 'string')
                n += t.length;
        }
    }
    return n;
}
/**
 * Bounded count of tool-result text chars (absolute-budget evidence; independent of a model limit).
 * Own-data reads only. Any over-budget structure fails closed: 0 chars means no size admission.
 */
function toolChars(event) {
    const messages = event?.messages;
    if (!Array.isArray(messages) || messages.length > 10000)
        return 0;
    let total = 0, parts = 0;
    for (let mi = 0; mi < messages.length; mi++) {
        const msg = ownData(messages, String(mi));
        const content = ownData(msg, 'content');
        if (!isPlainArray(content))
            continue;
        if (content.length > MAX_PARTS_PER_MESSAGE)
            return 0;
        parts += content.length;
        if (parts > MAX_PARTS_TOTAL)
            return 0;
        for (let pi = 0; pi < content.length; pi++) {
            const part = ownData(content, String(pi));
            if (isTrimMeshProtected(part, msg, event?.sessionID))
                continue;
            const type = ownData(part, 'type');
            if (type === 'tool-result') {
                total += textChars(ownData(part, 'result'));
            }
            else if (type === 'tool') {
                const st = ownData(part, 'state');
                const out = ownData(st, 'output');
                if (typeof out === 'string')
                    total += out.length;
                else
                    total += textChars(st);
            }
        }
    }
    return total;
}
export const MAX_PLANNED = 4000;
function resolveCacheTtl(opts, entry) {
    const baseTtlMs = typeof opts?.cacheTtlMs === 'number' && Number.isFinite(opts.cacheTtlMs) && opts.cacheTtlMs > 0 ? opts.cacheTtlMs : 0;
    let ttlMs = baseTtlMs;
    if (ttlMs > 0 && entry) {
        if (entry.observedMissTtlMs !== undefined)
            ttlMs = Math.min(ttlMs, entry.observedMissTtlMs);
        else if (entry.observedHitTtlMs !== undefined && entry.observedHitTtlMs > ttlMs)
            ttlMs = Math.min(3_600_000, entry.observedHitTtlMs);
    }
    return ttlMs;
}
function classifyCacheState(kind, changed, ttlMs, idleGapMs, observedRead, prevAt, forceFlush) {
    const idleCold = kind === 'context' && ttlMs > 0 && idleGapMs !== undefined && idleGapMs >= ttlMs;
    const missCold = kind === 'context' && observedRead === 0 && prevAt !== undefined;
    const coldCache = idleCold || missCold || forceFlush;
    const warmCache = kind === 'context' && !coldCache && !changed && observedRead !== undefined && observedRead > 0;
    return { coldCache, warmCache };
}
function nextAdaptiveTier(kind, pressure, opts, prevTier) {
    const curTier = kind === 'context' && typeof pressure?.ratio === 'number' && Number.isFinite(pressure.ratio)
        ? (pressure.ratio >= opts.pressureCriticalRatio ? 2 : pressure.ratio >= opts.pressureForceRatio ? 1 : 0)
        : 0;
    return curTier > prevTier ? curTier : prevTier;
}
function loadHydratedDrops(kind, persistence, sid) {
    const hydrated = new Set();
    if (kind === 'context' && typeof persistence?.load === 'function') {
        try {
            for (const id of persistence.load(sid)) {
                if (typeof id === 'string' && id)
                    hydrated.add(id);
                if (hydrated.size >= MAX_PLANNED)
                    break;
            }
        }
        catch { /* best-effort hydration */ }
    }
    return hydrated;
}
function admitNewDrops(kind, changed, coldCache, crossedStartBand, pressure, opts, event, entry) {
    // Compaction is already a natural model request, whose history is about
    // to be checkpointed. Cold cache (idle >= TTL, observed cache miss, or explicit
    // flush) has zero deferral. Force pressure is a deliberate bounded cache bust.
    // Crossing pressureStartRatio (65%) from below also admits once.
    let allowNewDrops = kind === 'compaction' || changed || coldCache || crossedStartBand ||
        (typeof pressure?.ratio === 'number' && pressure.ratio >= opts.pressureForceRatio);
    // Absolute tool-output budget: scales with known model window and counts only live
    // (still-unpruned) tool chars so already-committed drops do not trigger recurring busts.
    const budget = effectiveToolCharBudget(opts, pressure);
    const rawChars = toolChars(event);
    const chars = Math.max(0, rawChars - (entry.lastRemovedChars ?? 0));
    // Shrinkage (pruned history, compaction) lowers the baseline so later growth
    // of a quarter budget can re-admit instead of waiting to exceed the old peak.
    if (entry.sizeMark !== undefined && chars < entry.sizeMark)
        entry.sizeMark = chars > budget * 1.25 ? chars : undefined;
    if (!allowNewDrops && chars > budget * 1.25 &&
        (entry.sizeMark === undefined || chars >= entry.sizeMark + budget * 0.25))
        allowNewDrops = true;
    if (allowNewDrops && chars > budget * 1.25)
        entry.sizeMark = chars;
    return allowNewDrops;
}
export class ContextCache {
    sessions;
    observedCacheReads;
    flushRequests;
    #persistence;
    constructor() {
        this.sessions = new Map();
        this.observedCacheReads = new Map();
        this.flushRequests = new Set();
        this.#persistence = null;
    }
    setPersistence(adapter) {
        this.#persistence = adapter ?? null;
    }
    requestFlush(sessionID) {
        if (typeof sessionID !== 'string' || !sessionID)
            return false;
        this.flushRequests.delete(sessionID);
        if (this.flushRequests.size >= 128)
            this.flushRequests.delete(this.flushRequests.values().next().value);
        this.flushRequests.add(sessionID);
        return true;
    }
    hasPlannedDrops(sessionID, kind = 'context') {
        if (typeof sessionID !== 'string' || !sessionID)
            return false;
        const entry = this.sessions.get(`${kind}:${sessionID}`);
        return !!(entry && entry.plannedDrops.size > 0);
    }
    /** Record latest provider cache.read tokens from session.step.ended for warm/cold detection and observed TTL adaptation. */
    observeCacheRead(sessionID, cacheRead) {
        if (typeof sessionID !== 'string' || !sessionID)
            return;
        if (typeof cacheRead !== 'number' || !Number.isFinite(cacheRead) || cacheRead < 0)
            return;
        this.observedCacheReads.delete(sessionID);
        if (this.observedCacheReads.size >= 128)
            this.observedCacheReads.delete(this.observedCacheReads.keys().next().value);
        this.observedCacheReads.set(sessionID, cacheRead);
        const entry = this.sessions.get(`context:${sessionID}`);
        if (entry && !entry.lastBustTurn && typeof entry.lastIdleGapMs === 'number' && entry.lastIdleGapMs >= 15_000) {
            if (cacheRead === 0) {
                const bound = Math.min(3_600_000, Math.max(30_000, entry.lastIdleGapMs));
                entry.observedMissTtlMs = entry.observedMissTtlMs !== undefined ? Math.min(entry.observedMissTtlMs, bound) : bound;
                if (entry.observedHitTtlMs !== undefined && entry.observedHitTtlMs >= entry.observedMissTtlMs) {
                    entry.observedHitTtlMs = undefined;
                }
            }
            else if (cacheRead > 0) {
                const grown = Math.min(3_600_000, Math.round(entry.lastIdleGapMs * 1.1));
                entry.observedHitTtlMs = entry.observedHitTtlMs !== undefined ? Math.max(entry.observedHitTtlMs, grown) : grown;
                if (entry.observedMissTtlMs !== undefined && entry.observedMissTtlMs <= entry.lastIdleGapMs) {
                    entry.observedMissTtlMs = undefined;
                }
            }
        }
    }
    begin(event, opts, pressure, kind = 'context', now = Date.now()) {
        const sid = event?.sessionID;
        if (typeof sid !== 'string' || !sid)
            return { allowNewDrops: true, coldCache: false, warmCache: false, plannedDrops: new Set(), finish: () => { } };
        const key = `${kind}:${sid}`;
        const identity = requestIdentity(event);
        let entry = this.sessions.get(key);
        const changed = !entry || entry.identity !== identity;
        const inStartBand = typeof pressure?.ratio === 'number' && pressure.ratio >= opts.pressureStartRatio;
        let crossedStartBand = false;
        const prevAt = entry?.lastRequestAt;
        const ttlMs = resolveCacheTtl(opts, entry);
        const idleGapMs = prevAt !== undefined ? Math.max(0, now - prevAt) : undefined;
        const observedRead = kind === 'context' ? this.observedCacheReads.get(sid) : undefined;
        if (kind === 'context' && observedRead !== undefined)
            this.observedCacheReads.delete(sid);
        const forceFlush = kind === 'context' && this.flushRequests.delete(sid);
        const { coldCache, warmCache } = classifyCacheState(kind, changed, ttlMs, idleGapMs, observedRead, prevAt, forceFlush);
        const prevStartBand = entry?.startBandAdmitted;
        const prevSizeMark = entry?.sizeMark;
        const prevTier = entry?.adaptiveTier ?? 0;
        const adaptiveTier = nextAdaptiveTier(kind, pressure, opts, prevTier);
        if (!entry) {
            const hydrated = loadHydratedDrops(kind, this.#persistence, sid);
            entry = { identity, plannedDrops: hydrated, hydratedDrops: hydrated.size > 0 ? new Set(hydrated) : undefined, startBandAdmitted: inStartBand, adaptiveTier, lastRequestAt: now, lastCacheRead: observedRead, lastIdleGapMs: undefined, lastBustTurn: true };
        }
        else if (changed) {
            // A model/tool/system change is a natural provider-cache rebuild: it may
            // admit new decisions, but previously committed drops must keep replaying.
            // Dropping the set here would resurrect old results and cause a second
            // prefix rewrite on every following request.
            entry.identity = identity;
            entry.sizeMark = undefined;
            entry.startBandAdmitted = inStartBand;
            entry.adaptiveTier = adaptiveTier;
            entry.lastRequestAt = now;
            entry.lastCacheRead = observedRead;
            entry.lastIdleGapMs = undefined;
            entry.lastBustTurn = true;
            entry.observedMissTtlMs = undefined;
            entry.observedHitTtlMs = undefined;
        }
        else {
            entry.lastRequestAt = now;
            entry.lastIdleGapMs = idleGapMs;
            entry.lastBustTurn = forceFlush;
            entry.adaptiveTier = adaptiveTier;
            if (observedRead !== undefined)
                entry.lastCacheRead = observedRead;
            if (!inStartBand) {
                entry.startBandAdmitted = false;
            }
            else if (!entry.startBandAdmitted) {
                entry.startBandAdmitted = true;
                crossedStartBand = true;
            }
        }
        this.sessions.delete(key);
        this.sessions.set(key, entry);
        while (this.sessions.size > 128)
            this.sessions.delete(this.sessions.keys().next().value);
        const allowNewDrops = admitNewDrops(kind, changed, coldCache, crossedStartBand, pressure, opts, event, entry);
        const persistence = this.#persistence;
        const plannedPreview = (entry.plannedPreview ??= new Map());
        const plannedSpanSummaries = (entry.plannedSpanSummaries ??= new Map());
        return { allowNewDrops, coldCache, warmCache, forceFlush, adaptiveTier, plannedDrops: entry.plannedDrops, plannedPreview, plannedSpanSummaries, ...(entry.hydratedDrops ? { hydratedDrops: entry.hydratedDrops } : {}),
            finish(ids, finishOpts) {
                if (finishOpts?.deferred === true) {
                    if (crossedStartBand)
                        entry.startBandAdmitted = prevStartBand ?? false;
                    entry.sizeMark = prevSizeMark;
                }
                const liveRemoved = typeof finishOpts?.removedResultChars === 'number' && Number.isFinite(finishOpts.removedResultChars)
                    ? finishOpts.removedResultChars
                    : (typeof finishOpts?.removedChars === 'number' && Number.isFinite(finishOpts.removedChars) ? finishOpts.removedChars : undefined);
                if (liveRemoved !== undefined) {
                    entry.lastRemovedChars = Math.max(0, liveRemoved);
                }
                const newlyAdded = [];
                for (const id of ids) {
                    if (!entry.plannedDrops.has(id))
                        newlyAdded.push(id);
                    entry.plannedDrops.add(id);
                }
                if (newlyAdded.length > 0)
                    entry.lastBustTurn = true;
                // In-place eviction keeps the Set handed out by begin() valid.
                while (entry.plannedDrops.size > MAX_PLANNED)
                    entry.plannedDrops.delete(entry.plannedDrops.values().next().value);
                // Frozen preview counts and span summaries live only as long as their planned drop.
                for (const id of plannedPreview.keys())
                    if (!entry.plannedDrops.has(id))
                        plannedPreview.delete(id);
                for (const id of plannedSpanSummaries.keys())
                    if (!entry.plannedDrops.has(id))
                        plannedSpanSummaries.delete(id);
                if (kind === 'context' && newlyAdded.length > 0 && typeof persistence?.save === 'function') {
                    try {
                        persistence.save(sid, newlyAdded);
                    }
                    catch { /* best-effort persistence */ }
                }
            } };
    }
    resetSession(sessionID) {
        if (typeof sessionID !== 'string' || !sessionID)
            return;
        this.sessions.delete(`context:${sessionID}`);
        this.sessions.delete(`compaction:${sessionID}`);
        this.observedCacheReads.delete(sessionID);
        this.flushRequests.delete(sessionID);
        if (typeof this.#persistence?.clear === 'function') {
            try {
                this.#persistence.clear(sessionID);
            }
            catch { /* best-effort clear */ }
        }
    }
    clear() { this.sessions.clear(); this.observedCacheReads.clear(); this.flushRequests.clear(); }
}

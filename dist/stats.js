import { effectiveTameMode } from "./runtime-settings.js";
import { SNAPSHOT_VERSION } from "./stats-rpc.js";
// In-memory, per-session/process counters for the TUI. Nothing is persisted. Snapshots are JSON-safe and carry
// no project path, command, query, text, model name or summary. Unknown values are null; measured zero is 0.
const MAX_SESSION_ID = 512;
const SOURCES = new Set(['event-model', 'model-catalog', 'config', 'unavailable']);
const PRUNE_REASONS = new Set(['pruned', 'cache-deferred', 'below-pressure', 'no-safe-target', 'disabled', 'subagent-protected']);
const COMPACTION_REASONS = new Set(['auto', 'manual']);
// Ordered so memory snapshot keys keep their historical insertion order.
const MEMORY_FIELDS = [
    ['vaultRefs', 'int'], ['vaultChars', 'int'], ['sessionCompactions', 'int'], ['sessionAutoCompactions', 'int'],
    ['sessionManualCompactions', 'int'], ['sessionCompactionReducedTokens', 'int'], ['sessionLastCompactionAt', 'num'],
    ['sessionLastCompactionReason', 'reason'], ['sessionFirstAt', 'num'], ['sessionVaultRefs', 'int'],
    ['sessionVaultChars', 'int'], ['sessionSavedChars', 'int'], ['sessionShellSavedChars', 'int'],
    ['sessionFilterSavedChars', 'int'], ['sessionPruneSavedChars', 'int'], ['sessionPruneDrops', 'int'],
    ['sessionLastSystemChars', 'int'],
];
const sidOf = (v) => (typeof v === 'string' && v && v.length <= MAX_SESSION_ID ? v : null);
const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const intOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : null);
const reasonOf = (v, allowed) => (typeof v === 'string' && allowed.has(v) ? v : null);
function newState(at) {
    return {
        since: at, revision: 0,
        shell: { runs: 0, changed: 0, savedChars: 0 },
        filtering: { runs: 0, changed: 0, savedChars: 0 },
        pruning: { calls: 0, drops: 0, removedChars: 0, archivedDrops: 0, archivedRemovedChars: 0, lastReason: null, lastAt: null, allowNewDrops: null },
        cache: { allowNewDrops: null, reason: null, at: null, readTokens: 0, totalInputTokens: 0 },
        context: null,
        lastSystemChars: null,
        persistedSystemChars: 0,
        charsPerToken: null,
        compaction: {
            seen: false, running: false, autoEvents: 0, manualEvents: 0, failedEvents: 0, lastAt: null, lastReason: null,
            beforeTokens: null, beforeChars: null, afterTokens: null, afterChars: null, afterRatio: null, verification: null, awaitingAfter: false,
            totalReducedTokens: 0,
        },
        memory: { searches: 0, searchResults: 0, recalls: 0, recallHits: 0, recallMisses: 0, recallChars: 0 },
    };
}
export function createTrimStats({ options = {}, hasOverrides = false, now = Date.now, emit, setTimeout: setT = globalThis.setTimeout, clearTimeout: clearT = globalThis.clearTimeout, maxSessions = 256, emitIntervalMs = 250, reloadRequired = false, bootMemoryEnabled = !!options.memory?.enabled, } = {}) {
    const cap = Number.isSafeInteger(maxSessions) ? Math.min(4096, Math.max(1, maxSessions)) : 256;
    const interval = Number.isFinite(emitIntervalMs) ? Math.max(0, emitIntervalMs) : 250;
    const sessions = new Map(); // LRU: insertion order = recency
    const pending = new Set();
    let timer = null;
    let disposed = false;
    let currentOpts = options;
    let currentHasOverrides = hasOverrides === true;
    let currentReloadRequired = reloadRequired === true;
    // Memory is only installed at startup, so its badges never follow later option changes.
    let runningMemoryEnabled = bootMemoryEnabled === true;
    let memoryProvider = null;
    let shellObserverProvider = null;
    let persistence = null;
    let memoryState = { active: false, error: null };
    const clock = () => { try {
        const t = now();
        return Number.isFinite(t) ? t : Date.now();
    }
    catch {
        return Date.now();
    } };
    function touch(sessionID, create = true) {
        let s = sessions.get(sessionID);
        if (s) {
            sessions.delete(sessionID);
            sessions.set(sessionID, s);
            return s;
        }
        if (!create)
            return null;
        s = newState(clock());
        sessions.set(sessionID, s);
        while (sessions.size > cap) {
            const oldest = sessions.keys().next().value;
            sessions.delete(oldest);
            pending.delete(oldest);
        }
        return s;
    }
    function flush() {
        timer = null;
        if (disposed) {
            pending.clear();
            return;
        }
        const ids = [...pending];
        pending.clear();
        for (const id of ids) {
            const s = sessions.get(id);
            if (!s)
                continue;
            try {
                if (typeof emit === 'function') {
                    const r = emit(id, s.revision);
                    if (r && typeof r.catch === 'function')
                        r.catch(() => { });
                }
            }
            catch { /* never break the engine */ }
        }
    }
    function changed(sessionID, s) {
        s.revision += 1;
        if (disposed || typeof emit !== 'function')
            return;
        pending.add(sessionID);
        if (timer !== null)
            return;
        try {
            timer = setT(flush, interval);
            if (timer && typeof timer.unref === 'function')
                timer.unref();
            if (timer === null || timer === undefined)
                timer = 0;
        }
        catch {
            timer = null;
            pending.clear();
        }
    }
    /** Run a mutation for a valid session; never throws. */
    function mutate(sessionID, fn) {
        try {
            if (disposed)
                return false;
            const id = sidOf(sessionID);
            if (!id)
                return false;
            const s = touch(id);
            fn(s);
            changed(id, s);
            return true;
        }
        catch {
            return false;
        }
    }
    function featureOf(counters, enabled) {
        return enabled
            ? { known: true, runs: counters.runs, changed: counters.changed, savedChars: counters.savedChars }
            : { known: false, runs: null, changed: null, savedChars: null };
    }
    function activeItemsOf(obs) {
        if (!Array.isArray(obs.items))
            return [];
        return obs.items.slice(0, 3).map((it) => ({
            label: typeof it?.label === 'string' ? it.label.slice(0, 28) : 'shell',
            elapsedMs: intOf(it?.elapsedMs) ?? 0,
            state: it?.state === 'stale' ? 'stale' : 'running',
            duplicate: it?.duplicate === true,
        }));
    }
    function observerSnapshot(obs) {
        if (!obs || typeof obs !== 'object')
            return null;
        const active = intOf(obs.active) ?? 0;
        const failed = intOf(obs.failed) ?? 0;
        if (active <= 0 && failed <= 0)
            return null;
        return {
            active,
            stale: intOf(obs.stale) ?? 0,
            duplicateRunning: intOf(obs.duplicateRunning) ?? 0,
            failed,
            activeItems: activeItemsOf(obs),
        };
    }
    function shellSnapshot(o, id, s) {
        const base = featureOf(s?.shell ?? { runs: 0, changed: 0, savedChars: 0 }, !!o.shell);
        if (o.shell && typeof shellObserverProvider === 'function') {
            try {
                const extra = observerSnapshot(shellObserverProvider(id));
                if (extra)
                    Object.assign(base, extra);
            }
            catch { /* observer is best effort */ }
        }
        return base;
    }
    function pruningSnapshot(o, p) {
        return o.pruning
            ? {
                known: true,
                calls: p?.calls ?? 0,
                drops: p?.drops ?? 0,
                removedChars: p?.removedChars ?? 0,
                totalDrops: (p?.archivedDrops ?? 0) + (p?.drops ?? 0),
                totalRemovedChars: (p?.archivedRemovedChars ?? 0) + (p?.removedChars ?? 0),
                lastReason: p?.lastReason ?? null,
                lastAt: p?.lastAt ?? null,
                allowNewDrops: p?.allowNewDrops ?? null,
            }
            : { known: false, calls: null, drops: null, removedChars: null, totalDrops: null, totalRemovedChars: null, lastReason: null, lastAt: null, allowNewDrops: null };
    }
    function cacheSnapshot(s, cachePolicy) {
        return {
            policy: cachePolicy,
            allowNewDrops: s?.cache.allowNewDrops ?? null,
            at: s?.cache.at ?? null,
            ...(s && s.cache.totalInputTokens > 0
                ? { hitRate: Math.round((s.cache.readTokens / s.cache.totalInputTokens) * 1000) / 1000 }
                : {}),
        };
    }
    function compactionSnapshot(k) {
        const bothTokens = k && k.beforeTokens !== null && k.afterTokens !== null;
        const bothChars = k && k.beforeChars !== null && k.afterChars !== null;
        return {
            known: !!k?.seen, running: !!k?.running,
            autoEvents: k?.seen ? k.autoEvents : null, manualEvents: k?.seen ? k.manualEvents : null, failedEvents: k?.seen ? k.failedEvents : null,
            lastAt: k?.lastAt ?? null, lastReason: k?.lastReason ?? null,
            beforeTokens: k?.beforeTokens ?? null, afterTokens: k?.afterTokens ?? null,
            reducedTokens: bothTokens ? k.beforeTokens - k.afterTokens : null, // signed: negative means the summary grew context
            beforeChars: k?.beforeChars ?? null, afterChars: k?.afterChars ?? null,
            reducedChars: bothChars ? k.beforeChars - k.afterChars : null,
            reducedRatio: bothChars && k.beforeChars > 0 ? (k.beforeChars - k.afterChars) / k.beforeChars : null,
            ...(k?.seen && k.totalReducedTokens > 0 ? { totalReducedTokens: k.totalReducedTokens } : {}),
            ...(k?.afterRatio !== null && k?.afterRatio !== undefined ? { afterRatio: k.afterRatio } : {}),
            ...(k?.verification !== null && k?.verification !== undefined ? { verification: k.verification } : {}),
        };
    }
    function cachePolicyOf(o, s, p) {
        if (o.pruning === false)
            return 'off';
        if (!s || !p || !(p.calls > 0))
            return null;
        if (s.cache.reason === 'subagent-protected')
            return 'stable';
        if (s.cache.reason === 'cache-deferred' || s.cache.allowNewDrops === false)
            return 'deferred';
        if (s.cache.allowNewDrops === true)
            return 'bust';
        return 'stable';
    }
    function tameSnapshot(tm) {
        return {
            enabled: true,
            mode: tm.mode === 'active' || tm.mode === 'observe' ? tm.mode : 'off',
            health: tm.health === 'healthy' || tm.health === 'degraded' ? tm.health : 'off',
            active: intOf(tm.active) ?? 0,
            candidates: intOf(tm.candidates) ?? 0,
            accepted: intOf(tm.accepted) ?? 0,
            rejected: intOf(tm.rejected) ?? 0,
            linked: intOf(tm.linked) ?? 0,
            conflicts: intOf(tm.conflicts) ?? 0,
            sourceUnavailable: intOf(tm.sourceUnavailable) ?? 0,
            queueDropped: intOf(tm.queueDropped) ?? 0,
            gaps: intOf(tm.gaps) ?? 0,
            logicalBytes: intOf(tm.logicalBytes) ?? 0,
            ...(typeof tm.gapUnknown === 'boolean' ? { gapUnknown: tm.gapUnknown } : {}),
            ...(typeof tm.budgetBlocked === 'boolean' ? { budgetBlocked: tm.budgetBlocked } : {}),
            ...(typeof tm.promptHookRegistered === 'boolean' ? { promptHookRegistered: tm.promptHookRegistered } : {}),
            ...(typeof tm.streamConnected === 'boolean' ? { streamConnected: tm.streamConnected } : {}),
        };
    }
    function applyMemoryStats(memory, m) {
        memory.summaries = intOf(m.summaries);
        memory.lastSummaryAt = numOf(m.lastSummaryAt);
        memory.dbBytes = intOf(m.dbBytes);
        for (const [key, kind] of MEMORY_FIELDS) {
            if (!(key in m))
                continue;
            memory[key] = kind === 'int' ? intOf(m[key]) : kind === 'num' ? numOf(m[key]) : reasonOf(m[key], COMPACTION_REASONS);
        }
        if (m.tame && typeof m.tame === 'object' && m.tame.enabled === true)
            memory.tame = tameSnapshot(m.tame);
    }
    function memorySnapshot(id, s) {
        const memory = { enabled: runningMemoryEnabled, active: !!memoryState.active, error: memoryState.error, summaries: null, searches: null, searchResults: null, lastSummaryAt: null, dbBytes: null };
        if (!memory.enabled || !memory.active)
            return memory;
        memory.searches = s ? s.memory.searches : 0;
        memory.searchResults = s ? s.memory.searchResults : 0;
        if (s && s.memory.recalls > 0) {
            memory.recalls = s.memory.recalls;
            memory.recallHits = s.memory.recallHits;
            memory.recallMisses = s.memory.recallMisses;
            memory.recallChars = s.memory.recallChars;
        }
        try {
            const m = memoryProvider?.(id);
            if (m && typeof m === 'object')
                applyMemoryStats(memory, m);
        }
        catch { /* provider failure leaves nulls */ }
        return memory;
    }
    function contextSnapshot(c, s) {
        if (!c) {
            return {
                known: false, estimatedTokens: null, estimatedChars: null, usableTokens: null, limitTokens: null, ratio: null, source: null, media: null, at: null,
                ...(s?.lastSystemChars ? { lastSystemChars: s.lastSystemChars } : {}),
                ...(typeof s?.charsPerToken === 'number' ? { charsPerToken: s.charsPerToken } : {}),
            };
        }
        return {
            known: true, estimatedTokens: c.estimatedTokens, estimatedChars: c.estimatedChars, usableTokens: c.usableTokens,
            limitTokens: c.limitTokens, ratio: c.ratio, source: c.source, media: c.media, at: c.at,
            ...(c.breakdown ? { breakdown: c.breakdown } : {}),
            ...(c.diagnostics ? { diagnostics: c.diagnostics } : {}),
            ...(s?.lastSystemChars ? { lastSystemChars: s.lastSystemChars } : {}),
            ...(typeof s?.charsPerToken === 'number' ? { charsPerToken: s.charsPerToken } : {}),
        };
    }
    function engineSnapshot(o) {
        return {
            enabled: o.enabled !== false, shell: !!o.shell, toolFiltering: !!o.toolFiltering, pruning: !!o.pruning,
            compactionInputPruning: !!o.compactionInputPruning,
            autoCompact: o.autoCompact !== false,
            pruneSubagents: o.pruneSubagents,
            contextWindowCap: numOf(o.contextWindowCap),
            contextWindowRatioCap: typeof o.contextWindowRatioCap === 'number' ? o.contextWindowRatioCap : null,
            hasOverrides: currentHasOverrides,
            memoryEnabled: !!o.memory?.enabled,
            tameMode: effectiveTameMode(o),
            reloadRequired: currentReloadRequired,
            thresholds: { start: numOf(o.pressureStartRatio), force: numOf(o.pressureForceRatio), critical: numOf(o.pressureCriticalRatio) },
        };
    }
    function snapshot(sessionID) {
        const o = currentOpts ?? {};
        const id = sidOf(sessionID);
        const s = id ? touch(id, false) : null; // reads never create state or refresh LRU order beyond touch
        const at = clock();
        const c = s?.context ?? null;
        const p = s?.pruning;
        const k = s?.compaction;
        const cachePolicy = cachePolicyOf(o, s, p);
        const memory = memorySnapshot(id, s);
        return {
            version: SNAPSHOT_VERSION,
            now: at,
            sessionID: id,
            since: s ? s.since : null,
            revision: s ? s.revision : 0,
            engine: engineSnapshot(o),
            context: contextSnapshot(c, s),
            shell: shellSnapshot(o, id, s),
            filtering: featureOf(s?.filtering ?? { runs: 0, changed: 0, savedChars: 0 }, !!o.toolFiltering),
            pruning: pruningSnapshot(o, p),
            cache: cacheSnapshot(s, cachePolicy),
            compaction: compactionSnapshot(k),
            memory,
        };
    }
    // Every public method accepts anything and never throws (null/primitive arguments become `{}`).
    const safe = (fn, fallback = false) => (arg) => {
        try {
            return fn(arg !== null && typeof arg === 'object' ? arg : {});
        }
        catch {
            return fallback;
        }
    };
    function applyCharsPerToken(s, charsPerToken) {
        if (typeof charsPerToken === 'number' && Number.isFinite(charsPerToken) && charsPerToken >= 1.5 && charsPerToken <= 6.0) {
            const prev = typeof s.charsPerToken === 'number' ? s.charsPerToken : null;
            const next = prev === null ? charsPerToken : (prev * 0.75 + charsPerToken * 0.25);
            s.charsPerToken = Math.round(next * 100) / 100;
        }
    }
    function normalizeBreakdown(breakdown) {
        if (!breakdown || typeof breakdown !== 'object')
            return null;
        return {
            systemChars: intOf(breakdown.systemChars) ?? 0,
            chatChars: intOf(breakdown.chatChars) ?? 0,
            toolChars: intOf(breakdown.toolChars) ?? 0,
        };
    }
    function normalizeToolDiagnostics(diagnostics) {
        if (!diagnostics || typeof diagnostics !== 'object')
            return null;
        return {
            toolSchemaChars: intOf(diagnostics.toolSchemaChars) ?? 0,
            toolCount: intOf(diagnostics.toolCount) ?? 0,
            topTools: Array.isArray(diagnostics.topTools)
                ? diagnostics.topTools
                    .slice(0, 3)
                    .filter((t) => t && typeof t.name === 'string' && /^[a-z0-9_.:-]{1,32}$/i.test(t.name) && (intOf(t.chars) ?? 0) > 0)
                    .map((t) => ({ name: t.name.toLowerCase(), chars: intOf(t.chars) ?? 0 }))
                : [],
        };
    }
    function applyPostCompactionContext(s) {
        const k = s.compaction;
        if (!k.awaitingAfter)
            return;
        k.awaitingAfter = false;
        k.afterTokens = s.context.estimatedTokens;
        k.afterChars = s.context.estimatedChars;
        k.afterRatio = s.context.ratio;
        if (k.beforeTokens !== null && k.afterTokens !== null && k.beforeTokens > k.afterTokens) {
            k.totalReducedTokens += k.beforeTokens - k.afterTokens;
        }
        const forceBand = numOf(currentOpts?.pressureForceRatio) ?? 0.85;
        if (k.beforeTokens !== null && k.afterTokens !== null && k.afterTokens >= k.beforeTokens) {
            k.verification = 'grew';
        }
        else if (k.afterRatio !== null && k.afterRatio >= forceBand) {
            k.verification = 'under-reduced';
        }
        else if (k.beforeTokens !== null && k.afterTokens !== null && k.beforeTokens > 0 && (k.beforeTokens - k.afterTokens) / k.beforeTokens < 0.15) {
            k.verification = 'under-reduced';
        }
        else if (k.afterTokens !== null) {
            k.verification = 'effective';
        }
        else {
            k.verification = null;
        }
    }
    const api = {
        /** kind: 'shell' | 'filtering'; one eligible tool run. */
        recordTool({ sessionID, kind, changed: didChange, savedChars } = {}) {
            if (kind !== 'shell' && kind !== 'filtering')
                return false;
            const delta = didChange === true ? (intOf(savedChars) ?? 0) : 0;
            const ok = mutate(sessionID, (s) => {
                const c = s[kind];
                c.runs += 1;
                if (didChange === true) {
                    c.changed += 1;
                    c.savedChars += delta;
                }
            });
            if (ok && delta > 0) {
                try {
                    persistence?.addToolSaved?.(sidOf(sessionID), kind, delta);
                }
                catch { /* best effort */ }
            }
            return ok;
        },
        recordContext({ sessionID, estimatedTokens, estimatedChars, usableTokens, limitTokens, ratio, source, media, breakdown, diagnostics, charsPerToken } = {}) {
            let sysToPersist = 0;
            const ok = mutate(sessionID, (s) => {
                const at = clock();
                applyCharsPerToken(s, charsPerToken);
                const bd = normalizeBreakdown(breakdown);
                if (bd && bd.systemChars > 0) {
                    s.lastSystemChars = bd.systemChars;
                    if (Math.abs(bd.systemChars - s.persistedSystemChars) >= 2000) {
                        s.persistedSystemChars = bd.systemChars;
                        sysToPersist = bd.systemChars;
                    }
                }
                const diag = normalizeToolDiagnostics(diagnostics);
                s.context = {
                    estimatedTokens: intOf(estimatedTokens), estimatedChars: intOf(estimatedChars), usableTokens: intOf(usableTokens),
                    limitTokens: intOf(limitTokens), ratio: numOf(ratio), source: SOURCES.has(source) ? source : null,
                    media: typeof media === 'boolean' ? media : null, at,
                    ...(bd ? { breakdown: bd } : {}),
                    ...(diag ? { diagnostics: diag } : {}),
                };
                applyPostCompactionContext(s);
            });
            if (ok && sysToPersist > 0) {
                try {
                    persistence?.updateSystemChars?.(sidOf(sessionID), sysToPersist);
                }
                catch { /* best effort */ }
            }
            return ok;
        },
        recordPrune({ sessionID, pruned, removedChars, reason, allowNewDrops } = {}) {
            let increased = false;
            let nextDrops = 0;
            let nextChars = 0;
            const ok = mutate(sessionID, (s) => {
                const at = clock();
                const p = s.pruning;
                p.calls += 1;
                // Track active net drops/removedChars for the current live context rather than
                // re-adding identical replayed drops on every turn (which inflated counts to millions
                // and jumped wildly across server restarts).
                nextDrops = intOf(pruned) ?? 0;
                nextChars = intOf(removedChars) ?? 0;
                if (nextChars > p.removedChars || nextDrops > p.drops)
                    increased = true;
                p.drops = nextDrops;
                p.removedChars = nextChars;
                p.lastReason = reasonOf(reason, PRUNE_REASONS);
                p.lastAt = at;
                p.allowNewDrops = typeof allowNewDrops === 'boolean' ? allowNewDrops : null;
                s.cache.allowNewDrops = p.allowNewDrops;
                s.cache.reason = p.lastReason;
                s.cache.at = at;
            });
            if (ok && increased) {
                try {
                    persistence?.updatePruneActive?.(sidOf(sessionID), nextChars, nextDrops);
                }
                catch { /* best effort */ }
            }
            return ok;
        },
        recordCacheUsage({ sessionID, input, cacheRead, cacheWrite } = {}) {
            const inp = intOf(input) ?? 0;
            const cr = intOf(cacheRead) ?? 0;
            const cw = intOf(cacheWrite) ?? 0;
            const total = inp + cr + cw;
            if (total <= 0)
                return false;
            return mutate(sessionID, (s) => {
                s.cache.readTokens += cr;
                s.cache.totalInputTokens += total;
            });
        },
        /** type: 'started' | 'ended' | 'failed'; reason 'auto' | 'manual' (others counted nowhere but still mark lastAt). */
        recordCompactionEvent({ sessionID, type, reason } = {}) {
            if (type !== 'started' && type !== 'ended' && type !== 'failed')
                return false;
            const ok = mutate(sessionID, (s) => {
                const k = s.compaction;
                const at = clock();
                k.seen = true;
                if (type === 'started') {
                    k.running = true;
                    k.awaitingAfter = false;
                    k.beforeTokens = s.context?.estimatedTokens ?? k.beforeTokens;
                    k.beforeChars = s.context?.estimatedChars ?? k.beforeChars;
                    k.afterTokens = null;
                    k.afterChars = null;
                    k.afterRatio = null;
                    k.verification = null;
                    return;
                }
                k.running = false;
                k.lastAt = at;
                if (type === 'failed') {
                    k.failedEvents += 1;
                    k.awaitingAfter = false;
                    return;
                }
                const r = reasonOf(reason, COMPACTION_REASONS);
                if (r === 'auto')
                    k.autoEvents += 1;
                else if (r === 'manual')
                    k.manualEvents += 1;
                k.lastReason = r;
                k.awaitingAfter = true;
                // Bank active pruning savings into cumulative session totals before starting a fresh post-compaction window.
                s.pruning.archivedDrops += s.pruning.drops;
                s.pruning.archivedRemovedChars += s.pruning.removedChars;
                s.pruning.drops = 0;
                s.pruning.removedChars = 0;
                // Clear stale pre-compaction context/breakdown while keeping lastSystemChars for accurate post-compaction display.
                if (s.context?.breakdown?.systemChars > 0)
                    s.lastSystemChars = s.context.breakdown.systemChars;
                s.context = null;
            });
            if (ok && type === 'ended') {
                try {
                    persistence?.bankCompactionPrune?.(sidOf(sessionID));
                }
                catch { /* best effort */ }
            }
            return ok;
        },
        recordMemorySearch({ sessionID, results } = {}) {
            return mutate(sessionID, (s) => {
                s.memory.searches += 1;
                s.memory.searchResults += intOf(results) ?? 0;
            });
        },
        recordVaultRecall({ sessionID, found, chars } = {}) {
            return mutate(sessionID, (s) => {
                s.memory.recalls += 1;
                if (found === true)
                    s.memory.recallHits += 1;
                else
                    s.memory.recallMisses += 1;
                s.memory.recallChars += intOf(chars) ?? 0;
            });
        },
        setOptions(nextOptions, nextHasOverrides = false, nextReloadRequired = false, nextBootMemoryEnabled) {
            if (disposed || !nextOptions || typeof nextOptions !== 'object')
                return;
            currentOpts = nextOptions;
            currentHasOverrides = nextHasOverrides === true;
            currentReloadRequired = nextReloadRequired === true;
            if (typeof nextBootMemoryEnabled === 'boolean')
                runningMemoryEnabled = nextBootMemoryEnabled;
            for (const [id, s] of sessions)
                changed(id, s);
        },
        setMemoryProvider(fn) { memoryProvider = typeof fn === 'function' ? fn : null; },
        setShellObserverProvider(fn) { shellObserverProvider = typeof fn === 'function' ? fn : null; },
        setPersistence(p) { persistence = p && typeof p === 'object' ? p : null; },
        setMemoryState({ active, error } = {}) {
            memoryState = { active: active === true, error: typeof error === 'string' && error ? error.slice(0, 64) : null };
            if (disposed || typeof emit !== 'function')
                return;
            for (const [id, s] of sessions)
                changed(id, s);
        },
        forgetSession(sessionID) {
            const id = sidOf(sessionID);
            if (!id)
                return false;
            pending.delete(id);
            return sessions.delete(id);
        },
        snapshot,
        dispose() {
            disposed = true;
            pending.clear();
            if (timer !== null) {
                try {
                    clearT(timer);
                }
                catch { /* ignore */ }
                timer = null;
            }
        },
    };
    for (const name of ['recordTool', 'recordContext', 'recordPrune', 'recordCacheUsage', 'recordCompactionEvent', 'recordMemorySearch', 'recordVaultRecall', 'setMemoryState']) {
        api[name] = safe(api[name]);
    }
    const rawSnapshot = api.snapshot;
    api.snapshot = (sessionID) => {
        try {
            return rawSnapshot(sessionID);
        }
        catch {
            return rawSnapshot(undefined);
        }
    };
    const rawProvider = api.setMemoryProvider;
    api.setMemoryProvider = (fn) => { try {
        rawProvider(fn);
    }
    catch { /* ignore */ } };
    return api;
}

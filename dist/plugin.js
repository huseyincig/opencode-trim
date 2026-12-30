import { realpathSync } from 'node:fs';
import { isAbsolute, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOptions } from "./config.js";
import { applyRuntimeSettingsPatch, clearRuntimeSettings, effectiveTameMode, loadRuntimeSettings, mergeRuntimeOptions, notifyRuntimeSettings, parseRuntimeSettingsPatch, resolveSettingsPath, saveRuntimeSettings, subscribeRuntimeSettings, } from "./runtime-settings.js";
import { createPluginUpdateManager } from "./plugin-update.js";
import { pruneContext } from "./prune.js";
import { setupMemory, memoryDbBytes } from "./memory.js";
import { createTrimStats } from "./stats.js";
import { TRIM_STATS_RPC } from "./stats-rpc.js";
import { createShellObserver } from "./shell-observer.js";
import { ContextCache } from "./cache.js";
import { discoverModelLimits, ensureModelLimit, estimateRequest, resetModelLookupAttempts, sumPrunedMsgChars } from "./pressure.js";
import { registerMeshPeer, forgetMeshSession } from '../mesh/public.js';
import { SessionWorkingState, ToolDedupeRing, } from "./tool-state.js";
import { pruneEditDiagnostics } from "./edit-diagnostics.js";
import { SHELL_TOOLS, compactReadEnvelope, effectiveToolOptions, exitCodeOf as exitCode, processToolEvent, toolSessionOf, } from "./tool-processor.js";
export { ToolDedupeRing, SessionWorkingState, pruneEditDiagnostics, effectiveToolOptions, compactReadEnvelope, processToolEvent, };
const COMPACTION_EVENTS = Object.freeze(['session.compaction.started', 'session.compaction.ended', 'session.compaction.failed']);
function obj(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function valid(reg) { if (!reg || typeof reg.dispose !== 'function')
    throw new Error('opencode-trim: V2 registration missing dispose()'); return reg; }
function optionalTrimmed(value) {
    return value !== undefined && value !== null ? String(value).trim() : undefined;
}
function boundedOptionalText(value, max, message) {
    const text = optionalTrimmed(value);
    if (text && text.length > max)
        throw new Error(message);
    return text;
}
function parseReduceScope(input) {
    const scope = input?.scope;
    if (scope === 'older_tools' || scope === 'target' || scope === 'span')
        return scope;
    throw new Error('scope must be "older_tools", "target", or "span"');
}
function parseIndexBound(value, name) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10000) {
        throw new Error(`${name} must be an integer between 0 and 10000`);
    }
    return value;
}
function parseKeepRecent(value) {
    const keepRecent = value !== undefined && value !== null ? value : 4;
    if (typeof keepRecent !== 'number' || !Number.isInteger(keepRecent) || keepRecent < 1 || keepRecent > 20) {
        throw new Error('keepRecent must be an integer between 1 and 20');
    }
    return keepRecent;
}
function reduceSessionIdOf(context) {
    if (typeof context?.sessionID === 'string' && context.sessionID)
        return context.sessionID;
    if (typeof context?.sessionId === 'string' && context.sessionId)
        return context.sessionId;
    if (typeof context?.session?.id === 'string' && context.session.id)
        return context.session.id;
    return '';
}
function normalizeReduceDirective(input) {
    const scope = parseReduceScope(input);
    const target = boundedOptionalText(input?.target, 256, 'target must be up to 256 chars');
    const tool = boundedOptionalText(input?.tool, 64, 'tool must be up to 64 chars');
    const summary = boundedOptionalText(input?.summary, 1200, 'summary must be up to 1200 chars');
    if (scope === 'target' && !target && !tool)
        throw new Error('scope "target" requires target or tool');
    const startIndex = parseIndexBound(input?.startIndex, 'startIndex');
    const endIndex = parseIndexBound(input?.endIndex, 'endIndex');
    if (startIndex !== undefined && endIndex !== undefined && endIndex < startIndex)
        throw new Error('endIndex must be >= startIndex');
    const keepRecent = parseKeepRecent(input?.keepRecent);
    const applyNow = input?.applyNow === true;
    const mode = applyNow ? 'next-turn' : 'cache-safe';
    const directive = {
        scope,
        ...(target ? { target } : {}),
        ...(tool ? { tool } : {}),
        ...(startIndex !== undefined ? { startIndex } : {}),
        ...(endIndex !== undefined ? { endIndex } : {}),
        ...(summary ? { summary } : {}),
        keepRecent,
        applyNow,
    };
    return { directive, mode };
}
/**
 * The engine never calls a model, adds a prompt, or edits the user's OpenCode configuration.
 * The only process it starts is the OpenCode CLI, for a plugin update the user confirmed.
 */
export async function setupTrim(ctx) {
    const baseOpts = parseOptions(ctx?.options ?? {});
    if (!baseOpts.enabled)
        return async () => { };
    if (typeof ctx?.session?.hook !== 'function' || typeof ctx?.tool?.hook !== 'function')
        throw new Error('opencode-trim requires OpenCode V2 session/tool hook APIs');
    // Persisted overrides belong to the TUI settings surface; `opts` is replaced whenever it changes them.
    const settingsPath = resolveSettingsPath(ctx?.settingsPath);
    let activeOverrides = baseOpts.tui.enabled ? loadRuntimeSettings(settingsPath) : {};
    let opts = mergeRuntimeOptions(baseOpts, activeOverrides);
    const hasOverrides = () => Object.keys(activeOverrides).length > 0;
    // Optional TUI stats: created only when tui.enabled. Everything below that touches `stats` is observer-only.
    let rpcReg = null;
    const createStats = () => {
        if (!opts.tui.enabled)
            return null;
        try {
            return createTrimStats({ options: opts, hasOverrides: hasOverrides(), emit: (sessionID, revision) => rpcReg?.events?.emit?.('changed', { sessionID, revision }) });
        }
        catch {
            return null;
        }
    };
    let stats = createStats();
    let disposed = false;
    let catalogRefreshGen = 0;
    const modelLimits = new Map();
    const prewarmCatalog = () => {
        if (!(opts.pruning || stats))
            return;
        // Non-blocking catalog prewarm (v2.4.0+ startup): never stall plugin boot on ctx.model.list();
        // ensureModelLimit() fills any missing model lazily on the first session.context turn.
        const prewarmGen = catalogRefreshGen;
        void discoverModelLimits(ctx).then((fresh) => {
            if (disposed || catalogRefreshGen !== prewarmGen)
                return;
            for (const [k, v] of fresh)
                if (!modelLimits.has(k))
                    modelLimits.set(k, v);
        }).catch(() => { });
    };
    prewarmCatalog();
    const modelLookups = new Set();
    const cache = new ContextCache();
    const dedupeRing = new ToolDedupeRing(opts.dedupeWindow, opts.minOutputChars);
    const workingState = new SessionWorkingState();
    const shellObserver = createShellObserver();
    const wireShellObserver = () => {
        if (stats && opts.shellObserver)
            stats.setShellObserverProvider((sid) => shellObserver.snapshot(sid));
    };
    wireShellObserver();
    const sessionPressure = new Map();
    const autoCompactState = new Map();
    const sessionIsChild = new Map();
    const hasParentRef = (holder) => {
        for (const h of [holder, holder?.data, holder?.session]) {
            if (!obj(h))
                continue;
            for (const k of ['parentID', 'parentId', 'parent_id']) {
                const v = h[k];
                if (typeof v === 'string' && v.trim().length > 0)
                    return true;
            }
        }
        return false;
    };
    const isChildSession = async (sid, event, failClosed = true) => {
        if (sid.startsWith('ses_aut_') || hasParentRef(event)) {
            sessionIsChild.delete(sid);
            if (sessionIsChild.size >= 256)
                sessionIsChild.delete(sessionIsChild.keys().next().value);
            sessionIsChild.set(sid, true);
            return true;
        }
        const cached = sessionIsChild.get(sid);
        if (cached !== undefined) {
            sessionIsChild.delete(sid);
            sessionIsChild.set(sid, cached);
            return cached;
        }
        if (typeof ctx?.session?.get !== 'function')
            return failClosed;
        try {
            const info = await ctx.session.get({ sessionID: sid });
            if (!obj(info))
                return failClosed;
            const child = hasParentRef(info);
            sessionIsChild.delete(sid);
            if (sessionIsChild.size >= 256)
                sessionIsChild.delete(sessionIsChild.keys().next().value);
            sessionIsChild.set(sid, child);
            return child;
        }
        catch {
            return failClosed;
        }
    };
    const reduceQueue = new Map();
    // Real provider token counts (same numbers the OpenCode screen shows): input + cache.read of the latest assistant step.
    const nativeBySession = new Map();
    const lastModelBySession = new Map();
    const lastOverheadBySession = new Map();
    const pendingAppliedChars = new Map();
    const sessionCharsPerToken = new Map();
    const nativeSeeded = new Set();
    const updateSessionCpt = (sid, p, allow) => {
        if (!allow || !sid || !p || p.mediaPresent)
            return;
        if (typeof p.reportedTokens !== 'number' || !Number.isFinite(p.reportedTokens) || p.reportedTokens < 500)
            return;
        if (typeof p.estimatedChars !== 'number' || !Number.isFinite(p.estimatedChars) || p.estimatedChars < 3000)
            return;
        const sample = Math.min(6, Math.max(1.5, p.estimatedChars / p.reportedTokens));
        const prev = sessionCharsPerToken.get(sid);
        const next = prev === undefined ? sample : prev * 0.75 + sample * 0.25;
        sessionCharsPerToken.delete(sid);
        if (sessionCharsPerToken.size >= 128)
            sessionCharsPerToken.delete(sessionCharsPerToken.keys().next().value);
        sessionCharsPerToken.set(sid, next);
    };
    const modelKeyOf = (m) => (obj(m) && typeof m.providerID === 'string' && typeof m.id === 'string' ? `${m.providerID}/${m.id}` : '');
    const nativeTokensOf = (t) => {
        if (!obj(t))
            return undefined;
        const input = typeof t.input === 'number' && Number.isFinite(t.input) && t.input >= 0 ? t.input : undefined;
        if (input === undefined)
            return undefined;
        const read = obj(t.cache) && typeof t.cache.read === 'number' && Number.isFinite(t.cache.read) ? Math.max(0, t.cache.read) : 0;
        const write = obj(t.cache) && typeof t.cache.write === 'number' && Number.isFinite(t.cache.write) ? Math.max(0, t.cache.write) : 0;
        const total = input + read + write;
        return total > 0 ? total : undefined;
    };
    const rememberNative = (sid, id, tokens, modelKey, seeded = false) => {
        if (obj(tokens) && obj(tokens.cache) && typeof tokens.cache.read === 'number' && Number.isFinite(tokens.cache.read)) {
            cache.observeCacheRead(sid, Math.max(0, tokens.cache.read));
        }
        const total = nativeTokensOf(tokens);
        if (typeof id !== 'string' || !id || total === undefined)
            return;
        const mk = modelKey || lastModelBySession.get(sid) || undefined;
        const overheadTokens = lastOverheadBySession.get(sid);
        const baselineChars = seeded ? 0 : (pendingAppliedChars.get(sid) ?? 0);
        nativeBySession.delete(sid);
        if (nativeBySession.size >= 128)
            nativeBySession.delete(nativeBySession.keys().next().value);
        nativeBySession.set(sid, { id, tokens: total, baselineChars, ...(seeded ? { seeded: true } : {}), ...(mk ? { modelKey: mk } : {}), ...(overheadTokens !== undefined ? { overheadTokens } : {}) });
    };
    let activeVault = null;
    let forgetMemorySession = null;
    const registrations = [];
    const sessionOf = (event) => { const s = event?.sessionID; return typeof s === 'string' && s ? s : undefined; };
    const observe = (fn) => { if (!stats)
        return; try {
        fn(stats);
    }
    catch { /* never affect the engine */ } };
    const canonDir = (v) => {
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
    };
    const localDir = canonDir(ctx?.location?.directory);
    // Update checks exist only alongside the TUI stats RPC; disposal aborts their requests and processes.
    const updateAbort = stats ? new AbortController() : null;
    let updateSessionID = '';
    const announceUpdate = () => {
        if (disposed || !updateSessionID)
            return;
        try {
            const revision = stats.snapshot(updateSessionID).revision;
            void Promise.resolve(rpcReg?.events?.emit?.('changed', { sessionID: updateSessionID, revision })).catch(() => { });
        }
        catch { /* observer only */ }
    };
    const updateManager = updateAbort ? createPluginUpdateManager({
        packageRoot: fileURLToPath(new URL('..', import.meta.url)),
        workspaceDir: localDir ?? ctx?.location?.directory ?? process.cwd(),
        signal: updateAbort.signal,
        listPlugins: typeof ctx?.plugin?.list === 'function' ? () => ctx.plugin.list() : undefined,
        onUpdateAvailable: announceUpdate,
    }) : null;
    const statsSnapshot = async (input) => {
        const sid = typeof input?.sessionID === 'string' && input.sessionID.length <= 512 ? input.sessionID : '';
        if (sid)
            updateSessionID = sid;
        const pluginUpdate = await updateManager?.getStatus({ refresh: input?.refresh === true }).catch(() => undefined);
        const snapshot = stats.snapshot(input?.sessionID);
        return pluginUpdate ? { ...snapshot, pluginUpdate } : snapshot;
    };
    const updatePlugin = async (input) => {
        const sid = input?.sessionID;
        if (!updateManager || typeof sid !== 'string' || !sid || sid.length > 512 || typeof input?.confirm !== 'boolean')
            return { ok: false, status: 'failed', message: 'A valid sessionID and confirm flag are required.' };
        updateSessionID = sid;
        return updateManager.applyUpdate({ confirm: input.confirm === true });
    };
    // Events from another or conflicting location must not touch this location's context, tools, vault, cache, or stats.
    const foreignEvent = (e) => {
        if (!localDir)
            return false;
        try {
            for (const holder of [e, e?.data, e?.properties, e?.context, e?.session]) {
                const loc = holder?.location;
                if (loc === undefined || loc === null)
                    continue;
                if (!obj(loc))
                    return true;
                const raw = loc.directory;
                if (raw === undefined || raw === null)
                    continue;
                const dir = canonDir(raw);
                if (dir === undefined || dir !== localDir)
                    return true;
            }
            return false;
        }
        catch {
            return true;
        }
    };
    const isAuxContextKind = (event) => event?.kind === 'title' || event?.kind === 'generate' || event?.kind === 'compaction';
    const contextStats = (event, pressure, allowCptSample = true) => observe((s) => {
        const cpt = allowCptSample && !pressure.mediaPresent && typeof pressure.reportedTokens === 'number' && pressure.reportedTokens >= 500 && typeof pressure.estimatedChars === 'number' && pressure.estimatedChars >= 3000
            ? Math.min(6, Math.max(1.5, pressure.estimatedChars / pressure.reportedTokens))
            : undefined;
        s.recordContext({
            sessionID: sessionOf(event), estimatedTokens: typeof pressure.effectiveTokens === 'number' ? pressure.effectiveTokens : pressure.reportedTokens !== undefined ? Math.max(pressure.estimatedTokens, pressure.reportedTokens) : pressure.estimatedTokens, estimatedChars: pressure.estimatedChars,
            usableTokens: pressure.usableTokens, limitTokens: pressure.uncappedModelContext ?? pressure.modelContext, ratio: pressure.ratio,
            source: pressure.modelSource, media: pressure.mediaPresent, breakdown: pressure.breakdown, diagnostics: pressure.diagnostics,
            ...(cpt !== undefined ? { charsPerToken: cpt } : {}),
        });
    });
    const setSessionPressure = (sid, ratio) => {
        if (!sid || typeof ratio !== 'number')
            return;
        sessionPressure.delete(sid);
        if (sessionPressure.size >= 128)
            sessionPressure.delete(sessionPressure.keys().next().value);
        sessionPressure.set(sid, ratio);
    };
    // One-shot native-token seed: a plugin started inside a long session has no step.ended yet.
    const seedNativeState = async (sid, curModelKey) => {
        if (!sid || nativeBySession.has(sid) || nativeSeeded.has(sid) || typeof ctx?.session?.context !== 'function')
            return;
        nativeSeeded.add(sid);
        if (nativeSeeded.size > 256)
            nativeSeeded.delete(nativeSeeded.values().next().value);
        try {
            const list = await ctx.session.context({ sessionID: sid });
            if (disposed)
                return;
            if (Array.isArray(list)) {
                for (let i = list.length - 1; i >= 0; i--) {
                    const m = list[i];
                    if (obj(m) && m.type === 'assistant' && nativeTokensOf(m.tokens) !== undefined) {
                        rememberNative(sid, m.id, m.tokens, curModelKey || undefined, true);
                        break;
                    }
                }
            }
        }
        catch { /* best effort */ }
    };
    const recordPressureIdentity = (sid, kind, curModelKey, pressure) => {
        if (sid && kind === 'context') {
            if (curModelKey) {
                lastModelBySession.delete(sid);
                if (lastModelBySession.size >= 128)
                    lastModelBySession.delete(lastModelBySession.keys().next().value);
                lastModelBySession.set(sid, curModelKey);
            }
            if (typeof pressure.overheadTokens === 'number' && Number.isFinite(pressure.overheadTokens)) {
                lastOverheadBySession.delete(sid);
                if (lastOverheadBySession.size >= 128)
                    lastOverheadBySession.delete(lastOverheadBySession.keys().next().value);
                lastOverheadBySession.set(sid, pressure.overheadTokens);
            }
        }
        setSessionPressure(sid, pressure.ratio);
    };
    const isGuardedChild = async (sid, event) => !!sid && opts.pruneSubagents !== 'always' && await isChildSession(sid, event, true);
    // Window caps budget the main session only; guarded child sessions are measured against the real model window.
    const windowOptions = (child) => {
        if (!child)
            return opts;
        const { contextWindowRatioCap: _, ...rest } = opts;
        return { ...rest, contextWindowCap: 0 };
    };
    const resolveSubagentPolicy = (event, kind, sid, child, pressure) => {
        if (!sid || !child)
            return { skip: false, replayOnly: false };
        const ratio = typeof pressure.ratio === 'number' && Number.isFinite(pressure.ratio) ? pressure.ratio : 0;
        const allowEmergency = opts.pruneSubagents === 'emergency' && ratio >= opts.pressureCriticalRatio;
        if (allowEmergency)
            return { skip: false, replayOnly: false };
        if (cache.hasPlannedDrops(sid, kind))
            return { skip: false, replayOnly: true };
        observe((s) => {
            contextStats(event, pressure);
            s.recordPrune({ sessionID: sid, pruned: 0, removedChars: 0, reason: 'subagent-protected', allowNewDrops: false });
        });
        return { skip: true, replayOnly: false };
    };
    const applyPruneTurn = (event, kind, sid, turnOpts, subagentReplayOnly, nat, nativeInfo, pressure) => {
        const gate = cache.begin(event, turnOpts, pressure, kind);
        const pendingDirectives = sid && kind === 'context' ? reduceQueue.get(sid) : undefined;
        const forceApplyNow = !subagentReplayOnly && !!pendingDirectives?.some((d) => d.applyNow === true);
        const effectiveGate = subagentReplayOnly ? { ...gate, allowNewDrops: false } : (forceApplyNow ? { ...gate, allowNewDrops: true } : gate);
        const result = pruneContext(event, turnOpts, { pressure, ...effectiveGate, directory: localDir, ...(sid ? { workingState: workingState.snapshot(sid) } : {}), ...(pendingDirectives?.length ? { reduceDirectives: pendingDirectives } : {}), ...(activeVault ? { vault: activeVault } : {}) });
        if (sid && result.consumedDirectives)
            reduceQueue.delete(sid);
        if (sid && result.pruned > 0)
            dedupeRing.reset(sid);
        gate.finish(result.plannedIds, { deferred: result.warmCacheDeferred === true, removedChars: result.removedChars, removedResultChars: result.removedResultChars });
        const postNativeInfo = nat && nat.seeded && typeof result.replayedChars === 'number' && result.replayedChars > 0
            ? { ...nativeInfo, baselineChars: result.replayedChars }
            : nativeInfo;
        const postPressure = (kind === 'context' && result.pruned > 0) ? estimateRequest(event, modelLimits, turnOpts, postNativeInfo) : pressure;
        const postAppliedChars = kind === 'context' ? sumPrunedMsgChars(event?.messages) : 0;
        let hasNewDrops = false;
        if (sid && kind === 'context') {
            const prevBaseline = nat?.baselineChars ?? 0;
            hasNewDrops = postAppliedChars > prevBaseline && (nat ? true : result.pruned > 0);
            updateSessionCpt(sid, postPressure, !hasNewDrops);
            pendingAppliedChars.delete(sid);
            if (pendingAppliedChars.size >= 128)
                pendingAppliedChars.delete(pendingAppliedChars.keys().next().value);
            pendingAppliedChars.set(sid, postAppliedChars);
        }
        setSessionPressure(sid, postPressure.ratio);
        return { gate, result, postPressure, hasNewDrops };
    };
    const scheduleAutoCompact = async (sid, event, msgCount, now) => {
        const child = await isChildSession(sid, event);
        if (child || disposed)
            return;
        autoCompactState.delete(sid);
        if (autoCompactState.size >= 128)
            autoCompactState.delete(autoCompactState.keys().next().value);
        autoCompactState.set(sid, { inFlight: true, triggeredAt: now, turnsSince: 0, lastMsgCount: msgCount });
        Promise.resolve().then(() => ctx.session.compact({ sessionID: sid, delivery: 'steer' })).catch(() => {
            const cur = autoCompactState.get(sid);
            if (cur)
                cur.inFlight = false;
        });
    };
    const maybeAutoCompact = async (event, kind, sid, postPressure) => {
        if (opts.autoCompact === false || kind !== 'context')
            return;
        if (event?.kind === 'compaction' || event?.kind === 'title' || event?.kind === 'generate')
            return;
        if (!sid || typeof ctx?.session?.compact !== 'function')
            return;
        const msgCount = Array.isArray(event?.messages) ? event.messages.length : 0;
        const prev = autoCompactState.get(sid);
        if (prev) {
            prev.turnsSince += 1;
            if (msgCount < prev.lastMsgCount || (typeof postPressure.ratio === 'number' && Number.isFinite(postPressure.ratio) && postPressure.ratio < 1.0)) {
                prev.inFlight = false;
                prev.lastMsgCount = msgCount;
            }
        }
        const hasConfirmedTokens = !postPressure.mediaPresent || typeof postPressure.reportedTokens === 'number';
        if (hasConfirmedTokens &&
            typeof postPressure.ratio === 'number' &&
            Number.isFinite(postPressure.ratio) &&
            postPressure.ratio >= 1.0 &&
            msgCount > opts.protectRecentMessages) {
            const now = Date.now();
            const canTrigger = !prev || ((!prev.inFlight || now - prev.triggeredAt > 120_000) &&
                prev.turnsSince >= 3);
            if (canTrigger)
                await scheduleAutoCompact(sid, event, msgCount, now);
        }
    };
    const recordPruneStats = (event, kind, result, gate, postPressure, hasNewDrops) => {
        observe((s) => {
            // A native compaction request is not the live model context; only record live context metrics on primary context turns.
            if (kind === 'context') {
                contextStats(event, postPressure, !hasNewDrops);
                s.recordPrune({ sessionID: sessionOf(event), pruned: result.pruned, removedChars: result.removedChars,
                    reason: result.reason, allowNewDrops: gate.allowNewDrops });
            }
        });
    };
    const runPruning = async (event, kind) => {
        if (disposed || !opts.pruning || foreignEvent(event))
            return;
        if (kind === 'context' && isAuxContextKind(event))
            return;
        try {
            await ensureModelLimit(ctx, modelLimits, event?.model, modelLookups);
            if (disposed)
                return;
            const sid = sessionOf(event);
            const curModelKey = modelKeyOf(event?.model);
            await seedNativeState(sid, curModelKey);
            if (disposed)
                return;
            const child = kind === 'context' && await isGuardedChild(sid, event);
            if (disposed)
                return;
            const turnOpts = windowOptions(child);
            const rawNat = sid ? nativeBySession.get(sid) : undefined;
            const nat = rawNat && (!rawNat.modelKey || !curModelKey || rawNat.modelKey === curModelKey) ? rawNat : undefined;
            const sessionCpt = sid ? sessionCharsPerToken.get(sid) : undefined;
            const nativeInfo = nat
                ? { tokens: new Map([[nat.id, nat.tokens]]), baselineChars: nat.baselineChars, ...(nat.overheadTokens !== undefined ? { baselineOverheadTokens: nat.overheadTokens } : {}), ...(sessionCpt !== undefined ? { charsPerToken: sessionCpt } : {}) }
                : (sessionCpt !== undefined ? { charsPerToken: sessionCpt } : undefined);
            const pressure = estimateRequest(event, modelLimits, turnOpts, nativeInfo);
            recordPressureIdentity(sid, kind, curModelKey, pressure);
            const policy = resolveSubagentPolicy(event, kind, sid, child, pressure);
            if (policy.skip)
                return;
            const { gate, result, postPressure, hasNewDrops } = applyPruneTurn(event, kind, sid, turnOpts, policy.replayOnly, nat, nativeInfo, pressure);
            if (!child)
                await maybeAutoCompact(event, kind, sid, postPressure);
            recordPruneStats(event, kind, result, gate, postPressure, hasNewDrops);
        }
        catch { /* No optimization is safer than breaking a model request. */ }
    };
    const statsOnlyContext = async (event) => {
        try {
            if (disposed || foreignEvent(event) || isAuxContextKind(event))
                return;
            await ensureModelLimit(ctx, modelLimits, event?.model, modelLookups);
            if (disposed)
                return;
            const sid = sessionOf(event);
            const child = await isGuardedChild(sid, event);
            if (disposed)
                return;
            const sessionCpt = sid ? sessionCharsPerToken.get(sid) : undefined;
            const p = estimateRequest(event, modelLimits, windowOptions(child), sessionCpt !== undefined ? { charsPerToken: sessionCpt } : undefined);
            updateSessionCpt(sid, p, true);
            contextStats(event, p);
        }
        catch { /* stats are best effort */ }
    };
    // N06: Ephemeral core state invalidation (for move/revert) separated from permanent session forget (delete/fork/mesh).
    const invalidateSessionEphemeralState = (sid) => {
        if (typeof sid !== 'string' || !sid)
            return;
        cache.resetSession(sid);
        dedupeRing.reset(sid);
        workingState.reset(sid);
        shellObserver.forgetSession(sid);
        sessionPressure.delete(sid);
        autoCompactState.delete(sid);
        sessionIsChild.delete(sid);
        reduceQueue.delete(sid);
        nativeBySession.delete(sid);
        lastModelBySession.delete(sid);
        lastOverheadBySession.delete(sid);
        pendingAppliedChars.delete(sid);
        sessionCharsPerToken.delete(sid);
        nativeSeeded.delete(sid);
    };
    const resetSessionState = (sid) => {
        if (typeof sid !== 'string' || !sid)
            return;
        invalidateSessionEphemeralState(sid);
        observe((s) => s.forgetSession?.(sid));
        try {
            forgetMemorySession?.(sid);
        }
        catch { /* ignore */ }
    };
    // Compaction ends a native request cycle: drop the cached baseline so the next
    // turn re-reads real tokens. Both state maps must clear so runPruning's one-shot
    // reseed guard (`!nativeBySession.has && !nativeSeeded.has`) can fire again.
    const resetCompactionState = (sid) => {
        cache.resetSession(sid);
        dedupeRing.reset(sid);
        workingState.reset(sid);
        sessionPressure.delete(sid);
        reduceQueue.delete(sid);
        nativeBySession.delete(sid);
        lastOverheadBySession.delete(sid);
        pendingAppliedChars.delete(sid);
        nativeSeeded.delete(sid);
        const cur = autoCompactState.get(sid);
        if (cur)
            cur.inFlight = false;
    };
    registrations.push({
        dispose: registerMeshPeer({
            id: 'opencode-trim',
            directory: ctx?.location?.directory,
            capabilities: ['context.prune'],
            onSessionForget: resetSessionState,
        }),
    });
    let subscriptionAbort = null;
    let unsubscribeSettings = null;
    const dispose = async () => {
        unsubscribeSettings?.();
        try {
            subscriptionAbort?.abort();
        }
        catch { /* ignore */ }
        try {
            updateAbort?.abort();
        }
        catch { /* ignore */ }
        try {
            shellObserver.clear();
        }
        catch { /* ignore */ }
        try {
            stats?.dispose();
        }
        catch { /* ignore */ }
        if (rpcReg) {
            const reg = rpcReg;
            rpcReg = null;
            await Promise.resolve().then(() => reg.dispose()).catch(() => { });
        }
    };
    const disposeRegistrationsReverse = async () => {
        for (const reg of [...registrations].reverse()) {
            try {
                await reg.dispose();
            }
            catch { /* fault-tolerant LIFO cleanup */ }
        }
        registrations.length = 0;
    };
    // V2.3.0+ fork hook: keep forked sessions clean so they never inherit stale cooldowns or token baselines.
    // Registered once, the first time pruning is on.
    let forkHook = null;
    const installForkHook = async () => {
        try {
            const forkReg = await ctx.session.hook('fork', (event) => {
                try {
                    if (disposed || foreignEvent(event))
                        return;
                    const childSid = sessionOf(event) ?? (typeof event?.data?.sessionID === 'string' ? event.data.sessionID : undefined);
                    if (childSid)
                        resetSessionState(childSid);
                }
                catch { /* never break fork */ }
            });
            // Disposal may have finished while the host was still registering.
            if (disposed)
                Promise.resolve(forkReg?.dispose?.()).catch(() => { });
            else if (forkReg && typeof forkReg.dispose === 'function')
                registrations.push(forkReg);
        }
        catch { /* host without fork hook support */ }
    };
    const registerForkHook = () => forkHook ??= installForkHook();
    const registerRuntimeHooks = async () => {
        try {
            // With stats active, settings can change at runtime: register the hooks and let each call read `opts`.
            if (opts.shellObserver && (opts.shell || stats)) {
                registrations.push(valid(await ctx.tool.hook('execute.before', (event) => {
                    try {
                        if (disposed || !opts.shell || foreignEvent(event) || !SHELL_TOOLS.has(event?.tool))
                            return;
                        const sessionID = toolSessionOf(event);
                        const cmd = typeof event?.input?.command === 'string' ? event.input.command : '';
                        shellObserver.observeStart({
                            location: localDir,
                            sessionID,
                            messageID: event?.messageID ?? event?.messageId,
                            callID: event?.id ?? event?.callID ?? event?.callId,
                            tool: event?.tool,
                            command: cmd,
                        });
                    }
                    catch { /* Read-only observer: never block or mutate execution. */ }
                })));
            }
            if (stats || opts.shell || opts.toolFiltering) {
                registrations.push(valid(await ctx.tool.hook('execute.after', (event) => {
                    try {
                        if (disposed || foreignEvent(event))
                            return;
                        const sessionID = toolSessionOf(event);
                        // Ahead of the feature gate: a run started before shell was turned off must still end.
                        if (opts.shellObserver && SHELL_TOOLS.has(event?.tool)) {
                            const errMsg = event?.status === 'error' ? (event?.error?.message ?? String(event?.error ?? '')) : undefined;
                            shellObserver.observeEnd({
                                location: localDir,
                                sessionID,
                                messageID: event?.messageID ?? event?.messageId,
                                callID: event?.id ?? event?.callID ?? event?.callId,
                                status: event?.status,
                                exitCode: exitCode(event),
                                errorMessage: errMsg,
                            });
                        }
                        if (!(opts.shell || opts.toolFiltering))
                            return;
                        const effOpts = sessionID ? effectiveToolOptions(opts, sessionPressure.get(sessionID)) : opts;
                        const rt = { directory: localDir, dedupeRing, workingState, sessionID, vault: activeVault };
                        if (!stats)
                            processToolEvent(event, effOpts, undefined, rt);
                        else {
                            processToolEvent(event, effOpts, (info) => stats.recordTool({ sessionID, ...info }), rt);
                        }
                    }
                    catch { /* Preserve host result. */ }
                })));
            }
            if (stats || opts.pruning) {
                registrations.push(valid(await ctx.session.hook('context', (event) => opts.pruning ? runPruning(event, 'context') : statsOnlyContext(event))));
                if (opts.compactionInputPruning) {
                    // This ONLY prunes a native compaction request's old tool results.
                    // It neither asks for a summary nor sets event.result.
                    registrations.push(valid(await ctx.session.hook('compaction', (event) => runPruning(event, 'compaction'))));
                }
                if (opts.pruning)
                    await registerForkHook();
                if (opts.reduceTool && typeof ctx?.tool?.transform === 'function') {
                    registrations.push(valid(await ctx.tool.transform((editor) => {
                        editor.add({
                            name: 'trim_reduce',
                            description: 'Queue older, targeted, or span-collapsed read-only tool outputs in the current session for cache-safe pruning. Pruned items are archived to the project vault when memory is enabled and can be restored with trim_expand. Recent turns, errors, writes, and protected files are never pruned.',
                            input: {
                                type: 'object',
                                properties: {
                                    scope: { type: 'string', enum: ['older_tools', 'target', 'span'], description: '"older_tools" queues eligible older tool outputs; "target" filters by target substring and/or tool name; "span" atomically collapses completed read-only tool-call/result pairs within startIndex..endIndex.' },
                                    target: { type: 'string', maxLength: 256, description: 'Optional case-insensitive path or command substring filter (used when scope is "target").' },
                                    tool: { type: 'string', maxLength: 64, description: 'Optional tool name filter (e.g. "read", "grep", "shell").' },
                                    keepRecent: { type: 'integer', minimum: 1, maximum: 20, description: 'Minimum recent tool results to keep untouched (default 4; protectRecentMessages still applies).' },
                                    startIndex: { type: 'integer', minimum: 0, maximum: 10000, description: 'Optional inclusive start message index for scope "span".' },
                                    endIndex: { type: 'integer', minimum: 0, maximum: 10000, description: 'Optional inclusive end message index for scope "span".' },
                                    summary: { type: 'string', maxLength: 1200, description: 'Optional concise technical summary for scope "span" (redacted & tagged as untrusted historical note).' },
                                    applyNow: { type: 'boolean', description: 'If false (default), applies at the next cache-safe window; if true, applies on the very next turn.' },
                                },
                                required: ['scope'],
                                additionalProperties: false,
                            },
                            output: {
                                type: 'object',
                                properties: {
                                    queued: { type: 'boolean' },
                                    mode: { type: 'string' },
                                    pendingDirectives: { type: 'integer' },
                                    text: { type: 'string' },
                                },
                                required: ['queued', 'mode', 'pendingDirectives', 'text'],
                            },
                            options: { codemode: false },
                            execute: async (input, context) => {
                                if (context?.signal?.aborted) {
                                    const { reason } = context.signal;
                                    throw reason instanceof Error ? reason : new Error(typeof reason === 'string' && reason ? reason : 'Cancelled');
                                }
                                const sid = reduceSessionIdOf(context);
                                if (!sid)
                                    throw new Error('trim_reduce requires an active sessionID');
                                const { directive, mode } = normalizeReduceDirective(input);
                                if (!opts.pruning) {
                                    const text = '[opencode-trim: pruning is turned off; nothing was queued.]';
                                    return { content: text, output: { queued: false, mode, pendingDirectives: 0, text } };
                                }
                                const list = reduceQueue.get(sid) ?? [];
                                if (list.length >= 8)
                                    list.shift();
                                list.push(directive);
                                reduceQueue.delete(sid);
                                if (reduceQueue.size >= 128)
                                    reduceQueue.delete(reduceQueue.keys().next().value);
                                reduceQueue.set(sid, list);
                                const text = `[opencode-trim: queued ${directive.scope} reduction (${mode}; ${list.length} pending directive${list.length === 1 ? '' : 's'}). Protected files, recent messages, and errors remain untouched.]`;
                                return { content: text, output: { queued: true, mode, pendingDirectives: list.length, text } };
                            },
                        });
                    })));
                }
            }
        }
        catch (error) {
            await dispose();
            await disposeRegistrationsReverse();
            cache.clear();
            throw error;
        }
    };
    await registerRuntimeHooks();
    // Memory/TAME follow the live settings. Every start and stop runs on one chain so toggles never overlap.
    const memoryKeyOf = (o) => o.memory.enabled ? `on:${effectiveTameMode(o)}` : 'off';
    let activeMemoryKey = '';
    // A start that failed is not repeated until the memory settings change or are explicitly set again.
    let failedMemoryKey = '';
    let memoryStop = null;
    let memoryChain = Promise.resolve();
    let memoryBooted = false;
    const stopMemory = async () => {
        const stop = memoryStop;
        memoryStop = null;
        activeMemoryKey = '';
        failedMemoryKey = '';
        if (stop)
            await Promise.resolve().then(stop).catch(() => { });
    };
    const startMemory = async (memoryOpts) => {
        let stop;
        // Memory is optional; a failure must not disable Trim itself.
        try {
            stop = await setupMemory(ctx, memoryOpts, {
                onReady: ({ project, store, dbPath, vault, pruneDecisions, sessionStats, forgetSession, getTameStats }) => {
                    activeVault = vault ?? null;
                    forgetMemorySession = typeof forgetSession === 'function' ? forgetSession : null;
                    cache.setPersistence(pruneDecisions ?? null);
                    if (stats) {
                        stats.setPersistence(sessionStats ?? null);
                        stats.setMemoryProvider((sid) => {
                            const tame = typeof getTameStats === 'function' ? getTameStats() : null;
                            return {
                                ...(typeof store.sidebarStats === 'function' ? store.sidebarStats(project, sid) : store.stats(project)),
                                dbBytes: memoryDbBytes(dbPath),
                                ...(tame && tame.enabled === true ? { tame } : {}),
                            };
                        });
                        stats.setMemoryState({ active: true });
                    }
                },
                onSearch: ({ sessionID, results }) => stats?.recordMemorySearch({ sessionID, results: Array.isArray(results) ? results.length : 0 }),
                onRecall: ({ sessionID, found, chars }) => stats?.recordVaultRecall({ sessionID, found, chars }),
                onClose: () => {
                    activeVault = null;
                    forgetMemorySession = null;
                    cache.setPersistence(null);
                    if (stats) {
                        stats.setPersistence(null);
                        stats.setMemoryProvider(null);
                        stats.setMemoryState({ active: false });
                    }
                },
                onCompactionEnded: (sid) => {
                    resetCompactionState(sid);
                },
                onCompactionFailed: (sid) => {
                    const cur = autoCompactState.get(sid);
                    if (cur)
                        cur.inFlight = false;
                },
            });
        }
        catch {
            failedMemoryKey = memoryKeyOf(memoryOpts);
            activeVault = null;
            observe((s) => { s.setMemoryProvider(null); s.setMemoryState({ active: false, error: 'setup-failed' }); });
            return;
        }
        memoryStop = stop;
        activeMemoryKey = memoryKeyOf(memoryOpts);
        failedMemoryKey = '';
        if (disposed)
            await stopMemory();
    };
    const applyMemoryRuntime = async () => {
        if (disposed)
            return stopMemory();
        const target = memoryKeyOf(opts);
        if (target === activeMemoryKey || target === failedMemoryKey)
            return;
        const hadRuntime = memoryStop !== null;
        await stopMemory();
        if (disposed)
            return;
        // Settings may have changed during teardown: start whatever is current now.
        const latest = opts;
        if (latest.memory.enabled)
            await startMemory(latest);
        else {
            activeVault = null;
            forgetMemorySession = null;
            cache.setPersistence(null);
            observe((s) => { s.setPersistence(null); s.setMemoryProvider(null); s.setMemoryState({ active: false, error: null }); });
            activeMemoryKey = 'off';
        }
        // Ask the host to rebuild its tool list so live sessions gain or lose the memory tools.
        if ((hadRuntime || latest.memory.enabled) && !disposed && typeof ctx?.tool?.reload === 'function') {
            await Promise.resolve().then(() => ctx.tool.reload()).catch(() => { });
        }
    };
    const reconcileMemoryRuntime = () => memoryChain = memoryChain.then(applyMemoryRuntime).catch(() => { });
    const applyOverrides = (next) => {
        if (disposed)
            return;
        const wasPruning = opts.pruning;
        activeOverrides = next;
        opts = mergeRuntimeOptions(baseOpts, next);
        // Token baselines measured under the other pruning mode no longer describe the request.
        if (opts.pruning !== wasPruning) {
            nativeBySession.clear();
            nativeSeeded.clear();
            lastOverheadBySession.clear();
            pendingAppliedChars.clear();
        }
        stats?.setOptions(opts, hasOverrides());
        if (opts.pruning)
            void registerForkHook();
        if (memoryBooted)
            void reconcileMemoryRuntime();
    };
    if (baseOpts.tui.enabled) {
        unsubscribeSettings = subscribeRuntimeSettings(settingsPath, applyOverrides);
        // Another instance may have written while this one was still booting.
        const latest = loadRuntimeSettings(settingsPath);
        if (JSON.stringify(latest) !== JSON.stringify(activeOverrides))
            applyOverrides(latest);
    }
    stats?.setOptions(opts, hasOverrides());
    const currentSettingsView = (o) => ({
        shell: o.shell, toolFiltering: o.toolFiltering, pruning: o.pruning, autoCompact: o.autoCompact, pruneSubagents: o.pruneSubagents,
        contextWindowCap: o.contextWindowCap, contextWindowRatioCap: o.contextWindowRatioCap ?? null,
        memoryEnabled: !!o.memory.enabled, tameMode: effectiveTameMode(o),
    });
    const configureResult = (ok) => ({ ok, persisted: ok, hasOverrides: hasOverrides(), settings: currentSettingsView(opts), reloadRequired: false });
    const configure = async (input) => {
        const sid = input?.sessionID;
        if (disposed || typeof sid !== 'string' || !sid || sid.length > 512)
            return configureResult(false);
        try {
            const { sessionID: _, reset, ...rawPatch } = input;
            if (reset !== undefined && typeof reset !== 'boolean')
                return configureResult(false);
            const patch = parseRuntimeSettingsPatch(rawPatch);
            // Re-read so changes saved by sibling instances are not overwritten from a stale copy.
            const next = reset ? {} : applyRuntimeSettingsPatch(loadRuntimeSettings(settingsPath), patch);
            // Persist first: a failed write leaves the running settings unchanged.
            if (reset)
                clearRuntimeSettings(settingsPath);
            else
                saveRuntimeSettings(settingsPath, next);
            // Queued ahead of the reconcile that notifying triggers, so an in-flight failure cannot swallow the retry.
            if (reset || patch.memoryEnabled !== undefined || patch.tameMode !== undefined)
                memoryChain = memoryChain.then(() => { failedMemoryKey = ''; });
            notifyRuntimeSettings(settingsPath, next);
        }
        catch {
            return configureResult(false);
        }
        // Notifying already queued the reconcile; during boot it is not wired yet, so queue it here.
        await (memoryBooted ? memoryChain : reconcileMemoryRuntime());
        if (opts.pruning)
            await registerForkHook();
        try {
            void Promise.resolve(rpcReg?.events?.emit?.('changed', { sessionID: sid, revision: stats.snapshot(sid).revision })).catch(() => { });
        }
        catch { /* observer only */ }
        return configureResult(true);
    };
    const installStatsRpc = async () => {
        if (!stats)
            return;
        // No host `compaction.auto` exists: count observed compaction events by their reason instead.
        try {
            if (typeof ctx?.rpc?.register === 'function') {
                rpcReg = await ctx.rpc.register(TRIM_STATS_RPC, {
                    snapshot: statsSnapshot,
                    update: updatePlugin,
                    configure,
                    flush: async (input) => {
                        const rawSid = typeof input?.sessionID === 'string' ? input.sessionID : '';
                        const sid = rawSid && rawSid.length <= 512 ? rawSid : '';
                        if (sid && opts.pruneSubagents !== 'always' && await isChildSession(sid, { sessionID: sid }, true))
                            return { queued: false, sessionID: sid };
                        const queued = !!(sid && opts.pruning && cache.requestFlush(sid));
                        return { queued, sessionID: sid };
                    },
                });
                if (!rpcReg || typeof rpcReg.dispose !== 'function')
                    rpcReg = null;
            }
        }
        catch {
            rpcReg = null;
        }
    };
    await installStatsRpc();
    const startCoreEventPump = async () => {
        if (!(stats || opts.pruning || opts.shell || opts.toolFiltering))
            return;
        // N02 + N06: Bounded reconnecting event pump covering compaction, step.ended, delete, move, revert, and catalog updates.
        if (typeof ctx?.event?.subscribe === 'function') {
            subscriptionAbort = new AbortController();
            const signal = subscriptionAbort.signal;
            const coreTypes = [...COMPACTION_EVENTS, 'session.step.ended', 'session.execution.interrupted', 'session.deleted', 'session.moved', 'session.revert.committed', 'model.updated', 'provider.updated'];
            const waitReconnect = (ms) => new Promise((resolve) => {
                if (signal.aborted || disposed) {
                    resolve();
                    return;
                }
                const onAbort = () => { clearTimeout(timer); resolve(); };
                const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
                timer.unref?.();
                signal.addEventListener('abort', onAbort, { once: true });
            });
            const invalidateUnverifiedBaselines = () => {
                // After a stream disconnect/EOF (capture-only: no history replay), never present stale native token baselines as verified.
                nativeBySession.clear();
                nativeSeeded.clear();
                lastOverheadBySession.clear();
                pendingAppliedChars.clear();
            };
            const handleSessionMoved = (e, p, sid) => {
                if (typeof sid !== 'string' || !sid)
                    return;
                const srcDir = canonDir(e?.location?.directory);
                const dstDir = canonDir(p?.location?.directory);
                if (localDir) {
                    if (srcDir === localDir && dstDir === localDir)
                        return; // Same-location no-op move.
                    if ((srcDir === localDir && dstDir && dstDir !== localDir) || (dstDir === localDir && srcDir && srcDir !== localDir)) {
                        invalidateSessionEphemeralState(sid);
                    }
                }
                else if (srcDir && dstDir && srcDir !== dstDir) {
                    invalidateSessionEphemeralState(sid);
                }
            };
            const refreshModelCatalog = () => {
                resetModelLookupAttempts(modelLookups);
                const gen = ++catalogRefreshGen;
                void discoverModelLimits(ctx).then((fresh) => {
                    if (disposed || gen !== catalogRefreshGen)
                        return;
                    if (fresh.size > 0) {
                        modelLimits.clear();
                        for (const [k, v] of fresh)
                            modelLimits.set(k, v);
                    }
                }).catch(() => { });
            };
            const handleStepEnded = (p, sid) => {
                if (typeof sid !== 'string' || !sid)
                    return;
                rememberNative(sid, p.assistantMessageID, p.tokens);
                if (obj(p.tokens)) {
                    observe((s) => s.recordCacheUsage({
                        sessionID: sid,
                        input: p.tokens.input,
                        cacheRead: p.tokens.cache?.read,
                        cacheWrite: p.tokens.cache?.write,
                    }));
                }
            };
            const handleCompactionEvent = (e, p, sid) => {
                if (e?.type === 'session.compaction.failed' && typeof sid === 'string' && sid) {
                    const cur = autoCompactState.get(sid);
                    if (cur)
                        cur.inFlight = false;
                }
                if (e?.type === 'session.compaction.ended' && typeof sid === 'string' && sid) {
                    resetCompactionState(sid);
                }
                observe((s) => {
                    const type = COMPACTION_EVENTS.includes(e?.type) ? e.type.slice('session.compaction.'.length) : null;
                    if (type)
                        s.recordCompactionEvent({ sessionID: sid, type, reason: p.reason });
                });
            };
            const handleCoreEvent = (e) => {
                if (signal.aborted || disposed)
                    return;
                const p = obj(e?.data) ? e.data : obj(e?.properties) ? e.properties : (obj(e) ? e : {});
                const sid = p.sessionID ?? p.sessionId ?? e?.sessionID;
                // N06: Handle cross-location session.moved BEFORE foreignEvent() since source and destination locations differ.
                if (e?.type === 'session.moved') {
                    handleSessionMoved(e, p, sid);
                    return;
                }
                if (foreignEvent(e))
                    return;
                if (e?.type === 'model.updated' || e?.type === 'provider.updated') {
                    refreshModelCatalog();
                    return;
                }
                if (e?.type === 'session.step.ended') {
                    handleStepEnded(p, sid);
                    return;
                }
                if (e?.type === 'session.execution.interrupted') {
                    const cur = typeof sid === 'string' && sid ? autoCompactState.get(sid) : undefined;
                    if (cur)
                        cur.inFlight = false;
                    return;
                }
                if (e?.type === 'session.revert.committed') {
                    if (typeof sid === 'string' && sid)
                        invalidateSessionEphemeralState(sid);
                    return;
                }
                if (e?.type === 'session.deleted') {
                    if (typeof sid === 'string' && sid) {
                        forgetMeshSession(sid, ctx?.location?.directory);
                        resetSessionState(sid);
                    }
                    return;
                }
                handleCompactionEvent(e, p, sid);
            };
            let initialSub = null;
            try {
                initialSub = await ctx.event.subscribe({ signal, types: coreTypes });
            }
            catch {
                initialSub = null;
            }
            const MAX_CORE_RECONNECT_ATTEMPTS = 8;
            void (async () => {
                let currentSub = initialSub;
                let attempts = 0;
                const reconnect = async () => {
                    attempts += 1;
                    if (attempts > MAX_CORE_RECONNECT_ATTEMPTS)
                        return 'stop';
                    invalidateUnverifiedBaselines();
                    await waitReconnect(Math.min(15_000, 100 * (2 ** Math.min(7, attempts - 1))));
                    if (signal.aborted || disposed)
                        return 'stop';
                    try {
                        currentSub = await ctx.event.subscribe({ signal, types: coreTypes });
                    }
                    catch {
                        currentSub = null;
                        return 'retry';
                    }
                    return 'ready';
                };
                const consume = async (sub) => {
                    try {
                        for await (const e of sub) {
                            if (signal.aborted || disposed)
                                break;
                            attempts = 0;
                            handleCoreEvent(e);
                        }
                    }
                    catch { /* stream ended or aborted */ }
                };
                while (!signal.aborted && !disposed) {
                    if (!currentSub) {
                        const outcome = await reconnect();
                        if (outcome === 'stop')
                            break;
                        if (outcome === 'retry')
                            continue;
                    }
                    await consume(currentSub);
                    currentSub = null;
                    if (signal.aborted || disposed)
                        break;
                    invalidateUnverifiedBaselines();
                }
            })();
        }
    };
    await startCoreEventPump();
    memoryBooted = true;
    await reconcileMemoryRuntime();
    return async () => {
        if (disposed)
            return;
        disposed = true;
        try {
            subscriptionAbort?.abort();
        }
        catch { /* ignore */ }
        try {
            updateAbort?.abort();
        }
        catch { /* ignore */ }
        await reconcileMemoryRuntime(); // waits out any in-flight start, then stops memory
        await dispose();
        await disposeRegistrationsReverse();
        cache.setPersistence(null);
        cache.clear();
        dedupeRing.clear();
        workingState.clear();
        sessionPressure.clear();
        autoCompactState.clear();
        sessionIsChild.clear();
        reduceQueue.clear();
        nativeBySession.clear();
        lastModelBySession.clear();
        lastOverheadBySession.clear();
        pendingAppliedChars.clear();
        sessionCharsPerToken.clear();
        nativeSeeded.clear();
        modelLimits.clear();
        resetModelLookupAttempts(modelLookups);
        activeVault = null;
    };
}

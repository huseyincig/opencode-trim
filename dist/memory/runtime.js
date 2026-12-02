import { createTameCapture, TAME_SUBSCRIBED_EVENTS } from "./capture.js";
import { extractCandidates } from "./extract.js";
import { correlateShortApproval } from "./evidence.js";
import { decideAdmission } from "./admission.js";
import { openTameStore } from "./store.js";
import { canonDir, locationState, obj, pick, sessionOf, validReg } from "../memory-helpers.js";
const TAME_LIFECYCLE_EVENTS = new Set([
    'session.deleted',
    'session.moved',
    'session.revert.committed',
    'session.forked',
    'session.execution.failed',
    'session.execution.interrupted',
    'session.agent.selected',
    'session.permissions',
]);
const SESSION_INFO_TTL_MS = 30_000;
export function createTameRuntime(deps) {
    const { ctx, project, localDir, tameOpts, tameNamespace, sharedDb, hasAgentPolicy, isAgentAllowed, onSessionPurged, regs, isDisposed } = deps;
    let tameCapture = null;
    let tameStore = null;
    let tameDbError = false;
    let promptHookRegistered = false;
    let streamConnected = false;
    let gapUnknown = false;
    let budgetBlocked = false;
    let lastErrorCode = null;
    const tameCounters = { accepted: 0, rejected: 0, linked: 0, observedCandidates: 0 };
    const observeSeen = new Set();
    const openProposals = new Map();
    const sessionInfoCache = new Map();
    const sessionEpochs = new Map();
    const bumpSessionEpoch = (sid) => {
        const next = (sessionEpochs.get(sid) ?? 0) + 1;
        cacheSet(sessionEpochs, sid, next, 512);
        return next;
    };
    // T19: observe mode is strictly side-effect-free / counters-only (ZERO TAME DDL, ZERO DB reads/writes/maintenance).
    if (tameOpts && tameOpts.mode === 'active') {
        try {
            if (sharedDb) {
                tameStore = openTameStore(sharedDb, tameOpts, tameNamespace);
                try {
                    tameStore.runMaintenance(tameNamespace);
                }
                catch {
                    tameDbError = true;
                    lastErrorCode = 'MAINTENANCE_FAILED';
                }
            }
            else {
                tameDbError = true;
                lastErrorCode = 'DB_UNAVAILABLE';
            }
        }
        catch {
            tameStore = null;
            tameDbError = true;
            lastErrorCode = 'STORE_OPEN_FAILED';
        }
    }
    const hasParentId = (v) => Boolean(v?.parentID || v?.parentId || v?.parent_id ||
        v?.data?.parentID || v?.data?.parentId || v?.data?.parent_id ||
        v?.session?.parentID || v?.session?.parentId || v?.session?.parent_id ||
        v?.properties?.parentID || v?.properties?.parentId || v?.properties?.parent_id);
    const cacheSet = (map, key, val, max = 256) => {
        map.delete(key);
        if (map.size >= max)
            map.delete(map.keys().next().value);
        map.set(key, val);
    };
    const resolveSessionInfo = async (sid) => {
        const now = Date.now();
        const cached = sessionInfoCache.get(sid);
        if (cached && now - cached.cachedAt <= SESSION_INFO_TTL_MS)
            return cached;
        if (typeof ctx?.session?.get !== 'function')
            return null;
        try {
            const info = await ctx.session.get({ sessionID: sid });
            if (!obj(info))
                return null;
            const rawDir = info.location?.directory ?? info.data?.location?.directory ?? info.properties?.location?.directory;
            // ctx.session.get() is already location-scoped in OpenCode V2; reject only on explicit foreign directory.
            const isLocal = rawDir !== undefined && rawDir !== null ? canonDir(rawDir) === localDir : true;
            const rawAgent = pick(info.agent, info.data?.agent, info.properties?.agent, info.session?.agent);
            const agent = typeof rawAgent === 'string' && rawAgent.trim() ? rawAgent.trim() : null;
            const resolved = { isLocal, isChild: hasParentId(info), agent, cachedAt: now };
            cacheSet(sessionInfoCache, sid, resolved);
            return resolved;
        }
        catch {
            return null;
        }
    };
    const isLocalSession = async (sid) => {
        const info = await resolveSessionInfo(sid);
        // Fail-closed when location is absent and cannot be verified via session.get.
        return info?.isLocal === true;
    };
    const isEventAgentAllowed = async (sid, ev) => {
        if (!hasAgentPolicy)
            return true;
        if (isAgentAllowed(ev))
            return true;
        // Durable v2.4.3 events often omit `agent`; resolve from session.get with short TTL cache.
        const rawDirect = pick(ev?.agent, ev?.data?.agent, ev?.properties?.agent, ev?.session?.agent);
        if (typeof rawDirect === 'string' && rawDirect.trim())
            return false; // explicit denied agent
        if (!sid)
            return false;
        const info = await resolveSessionInfo(sid);
        if (!info?.agent)
            return false;
        return isAgentAllowed({ agent: info.agent });
    };
    const resolveChild = async (sid, ev) => {
        if (hasParentId(ev))
            return true;
        const info = await resolveSessionInfo(sid);
        return info ? info.isChild : true;
    };
    const resolveFallback = typeof ctx?.session?.context === 'function'
        ? async (sid, messageID) => {
            try {
                const list = await ctx.session.context({ sessionID: sid });
                const msgs = Array.isArray(list) ? list : Array.isArray(list?.messages) ? list.messages : [];
                for (let i = msgs.length - 1; i >= Math.max(0, msgs.length - 32); i--) {
                    const m = msgs[i];
                    if (!obj(m) || m.id !== messageID)
                        continue;
                    const role = m.type ?? m.role;
                    if (role !== 'user')
                        return null;
                    const parts = Array.isArray(m.content) ? m.content : Array.isArray(m.parts) ? m.parts : null;
                    const txt = typeof m.text === 'string'
                        ? m.text
                        : typeof m.content === 'string'
                            ? m.content
                            : parts
                                ? parts
                                    .filter((p) => obj(p) && p.type === 'text' && p.synthetic !== true && typeof p.text === 'string')
                                    .map((p) => p.text)
                                    .join('\n')
                                : '';
                    const synthetic = Boolean(m.synthetic === true || m.metadata?.synthetic === true || m.metadata?.source === 'subagent' || m.metadata?.source === 'automation');
                    return txt.trim() ? { text: txt, synthetic } : null;
                }
            }
            catch { /* best-effort bounded fallback */ }
            return null;
        }
        : undefined;
    return {
        getStore: () => tameStore,
        markDegraded: (code) => { tameDbError = true; if (code)
            lastErrorCode = code; },
        setStreamState: (state) => {
            streamConnected = state.connected;
            tameCapture?.setCapabilities({ eventStream: state.connected });
            if (state.gapUnknown === true)
                gapUnknown = true;
            if (state.lastErrorCode !== undefined)
                lastErrorCode = state.lastErrorCode;
        },
        hasCapture: () => tameCapture !== null,
        subscribedEvents: () => (tameCapture ? TAME_SUBSCRIBED_EVENTS : []),
        async registerHooks() {
            if (!tameOpts || (tameOpts.mode !== 'observe' && !tameStore))
                return;
            tameCapture = createTameCapture({
                namespace: tameNamespace,
                projectID: project,
                includeSubagents: tameOpts.includeSubagents,
                includeAutomations: tameOpts.includeAutomations,
                isChildSession: resolveChild,
                resolveMessageFallback: resolveFallback,
                onEnvelope: async (envelope) => {
                    if (!tameOpts)
                        return;
                    if (tameOpts.mode !== 'observe' && !tameStore)
                        return;
                    const startEpoch = sessionEpochs.get(envelope.sessionID) ?? 0;
                    if (typeof envelope.content === 'string' && (envelope.content.includes('<recent_work>') || envelope.content.includes('[opencode-trim: historical memory records'))) {
                        return;
                    }
                    const cands = extractCandidates(envelope, { recordTargetBytes: tameOpts.recordTargetBytes });
                    // Epoch fence: if session was deleted/moved/reverted during extraction, drop stale envelope.
                    if ((sessionEpochs.get(envelope.sessionID) ?? 0) !== startEpoch)
                        return;
                    const hasShortApproval = cands.some((c) => c.isShortApproval);
                    const hasProposal = cands.some((c) => c.isProposal);
                    if (envelope.kind === 'user-delivered' && !hasShortApproval) {
                        openProposals.delete(envelope.sessionID);
                    }
                    else if (envelope.kind === 'assistant-text' && !hasProposal) {
                        openProposals.delete(envelope.sessionID);
                    }
                    const resolvedCands = [];
                    for (const rawCand of cands) {
                        let cand = rawCand;
                        if (cand.isProposal) {
                            const cur = openProposals.get(cand.sessionID) ?? [];
                            cur.push(cand);
                            if (cur.length > 4)
                                cur.shift();
                            openProposals.delete(cand.sessionID);
                            if (openProposals.size >= 64)
                                openProposals.delete(openProposals.keys().next().value);
                            openProposals.set(cand.sessionID, cur);
                        }
                        else if (cand.isShortApproval) {
                            const cur = openProposals.get(cand.sessionID) ?? [];
                            const corr = correlateShortApproval(cand, cur);
                            if (corr.ok && corr.promoted) {
                                cand = corr.promoted;
                                openProposals.delete(cand.sessionID);
                            }
                        }
                        resolvedCands.push(cand);
                    }
                    // T19: Pure in-memory shadow evaluation in observe mode (zero DB I/O).
                    if (tameOpts.mode === 'observe') {
                        for (const cand of resolvedCands) {
                            if (observeSeen.has(cand.sourceIdentity))
                                continue;
                            observeSeen.add(cand.sourceIdentity);
                            if (observeSeen.size > 512)
                                observeSeen.delete(observeSeen.values().next().value);
                            const decision = decideAdmission(cand, { expectedNamespace: tameNamespace, relationKind: 'none', canReserveBudget: true, maxRecordBytes: tameOpts.recordTargetBytes }, tameOpts);
                            if (decision.action === 'ACCEPT_ACTIVE' || decision.action === 'SUPERSEDE_TYPED')
                                tameCounters.accepted += 1;
                            else if (decision.action === 'LINK_DUPLICATE')
                                tameCounters.linked += 1;
                            else if (decision.action === 'HOLD_CANDIDATE' || decision.action === 'MARK_CONFLICT')
                                tameCounters.observedCandidates += 1;
                            else if (decision.action === 'REJECT')
                                tameCounters.rejected += 1;
                        }
                        return;
                    }
                    const eventKey = envelope.eventID ?? `${envelope.sessionID}:${envelope.kind}:${envelope.messageID ?? ''}:${envelope.ordinal ?? envelope.callID ?? 0}`;
                    try {
                        const envRes = tameStore.ingestEnvelope({
                            namespace: tameNamespace,
                            sessionID: envelope.sessionID,
                            eventKey,
                            eventID: envelope.eventID,
                            sequence: envelope.sequence,
                            candidates: resolvedCands,
                            dryRun: false,
                        });
                        if (envRes.deferred) {
                            budgetBlocked = true;
                            lastErrorCode = 'ACTIVE_BUDGET_EXHAUSTED';
                        }
                        for (const res of envRes.results) {
                            if (!res.duplicateReceipt) {
                                if (res.decision.action === 'ACCEPT_ACTIVE' || res.decision.action === 'SUPERSEDE_TYPED')
                                    tameCounters.accepted += 1;
                                else if (res.decision.action === 'LINK_DUPLICATE')
                                    tameCounters.linked += 1;
                                else if (res.decision.action === 'REJECT')
                                    tameCounters.rejected += 1;
                            }
                        }
                    }
                    catch {
                        tameDbError = true;
                        lastErrorCode = 'INGEST_TX_FAILED';
                    }
                },
                onLifecycle: async (ev) => {
                    openProposals.delete(ev.sessionID);
                    if (ev.type === 'session.deleted' ||
                        ev.type === 'session.moved' ||
                        ev.type === 'session.revert.committed') {
                        bumpSessionEpoch(ev.sessionID);
                    }
                    if (ev.type === 'session.deleted' ||
                        ev.type === 'session.moved' ||
                        ev.type === 'session.agent.selected' ||
                        ev.type === 'session.permissions') {
                        sessionInfoCache.delete(ev.sessionID);
                    }
                    if (!tameStore)
                        return;
                    if (ev.type === 'session.deleted') {
                        try {
                            tameStore.onSessionDeleted(tameNamespace, ev.sessionID);
                        }
                        catch {
                            tameDbError = true;
                            lastErrorCode = 'DELETE_FAILED';
                        }
                    }
                    else if (ev.type === 'session.revert.committed') {
                        try {
                            tameStore.onSessionReverted(tameNamespace, ev.sessionID, ev.revertTo, ev.observedAt);
                        }
                        catch {
                            tameDbError = true;
                            lastErrorCode = 'REVERT_FAILED';
                        }
                    }
                },
            });
            try {
                regs.push(validReg(await ctx.session.hook('prompt', async (event) => {
                    try {
                        if (isDisposed() || !tameCapture)
                            return;
                        const ls = locationState(event, localDir);
                        if (ls !== 'local' && ls !== 'absent')
                            return;
                        const sid = typeof event?.sessionID === 'string' ? event.sessionID : '';
                        const mid = typeof event?.messageID === 'string' ? event.messageID : '';
                        if (!sid || !mid)
                            return;
                        if (ls === 'absent' && !(await isLocalSession(sid)))
                            return;
                        if (!(await isEventAgentAllowed(sid, event)))
                            return;
                        tameCapture.stagePrompt({
                            sessionID: sid,
                            messageID: mid,
                            prompt: event?.prompt,
                            metadata: event?.metadata,
                            synthetic: event?.synthetic === true,
                        });
                    }
                    catch { /* never interfere with prompt admission */ }
                })));
                promptHookRegistered = true;
                tameCapture.setCapabilities({ promptHook: true, eventStream: streamConnected });
            }
            catch {
                promptHookRegistered = false;
                tameCapture.setCapabilities({ promptHook: false, eventStream: streamConnected });
                lastErrorCode = 'PROMPT_HOOK_UNAVAILABLE';
            }
            try {
                regs.push(validReg(await ctx.tool.hook('execute.after', (event) => {
                    try {
                        if (isDisposed() || !tameCapture)
                            return;
                        const ls = locationState(event, localDir);
                        if (ls !== 'local' && ls !== 'absent')
                            return;
                        const sid = typeof event?.sessionID === 'string' ? event.sessionID : '';
                        const cid = typeof event?.callID === 'string' ? event.callID : (typeof event?.id === 'string' ? event.id : '');
                        const toolName = typeof event?.tool === 'string' ? event.tool : '';
                        if (!sid || !cid || !toolName)
                            return;
                        if (hasAgentPolicy && !isAgentAllowed(event)) {
                            const cached = sessionInfoCache.get(sid);
                            if (!cached?.agent || !isAgentAllowed({ agent: cached.agent }))
                                return;
                        }
                        const rawExit = pick(event?.result?.output?.exitCode, event?.result?.exitCode, event?.output?.exitCode);
                        const exitCode = typeof rawExit === 'number' && Number.isFinite(rawExit) ? rawExit : undefined;
                        const command = typeof event?.input?.command === 'string' ? event.input.command : undefined;
                        tameCapture.observeToolAfter({ sessionID: sid, callID: cid, toolName, command, exitCode });
                    }
                    catch { /* passive observer */ }
                })));
            }
            catch { /* host without execute.after hook */ }
        },
        async handleEvent(e) {
            const type = e?.type;
            if (!tameCapture || !TAME_SUBSCRIBED_EVENTS.includes(type))
                return;
            if (type === 'session.moved') {
                const srcDir = canonDir(e?.location?.directory);
                const dstDir = canonDir(e?.data?.location?.directory ?? e?.properties?.location?.directory);
                if (srcDir === localDir || dstDir === localDir) {
                    const movedSid = sessionOf(e);
                    if (srcDir === localDir && dstDir && dstDir !== localDir && movedSid) {
                        onSessionPurged(movedSid);
                        openProposals.delete(movedSid);
                        sessionInfoCache.delete(movedSid);
                    }
                    await tameCapture.handleEvent(e);
                }
            }
            else if (type === 'session.deleted') {
                const ls = locationState(e, localDir);
                if (ls === 'local' || ls === 'absent') {
                    const delSid = sessionOf(e);
                    if (delSid) {
                        onSessionPurged(delSid);
                        openProposals.delete(delSid);
                        sessionInfoCache.delete(delSid);
                    }
                    await tameCapture.handleEvent(e);
                }
            }
            else if (type === 'session.agent.selected' || type === 'session.permissions') {
                const ls = locationState(e, localDir);
                if (ls === 'local' || ls === 'absent') {
                    const sid = sessionOf(e);
                    if (sid)
                        sessionInfoCache.delete(sid);
                    await tameCapture.handleEvent(e);
                }
            }
            else {
                const ls = locationState(e, localDir);
                if (ls === 'local') {
                    const sid = sessionOf(e) ?? '';
                    if (TAME_LIFECYCLE_EVENTS.has(type) || (await isEventAgentAllowed(sid, e))) {
                        await tameCapture.handleEvent(e);
                    }
                }
            }
        },
        forgetSession(sid) {
            openProposals.delete(sid);
            sessionInfoCache.delete(sid);
            bumpSessionEpoch(sid);
            try {
                tameCapture?.forgetSession(sid);
            }
            catch { }
            if (tameStore) {
                try {
                    tameStore.onSessionDeleted(tameNamespace, sid);
                }
                catch {
                    tameDbError = true;
                    lastErrorCode = 'DELETE_FAILED';
                }
            }
        },
        getStats() {
            if (!tameOpts) {
                return {
                    enabled: false, mode: 'off', health: 'off',
                    active: 0, candidates: 0, accepted: 0, rejected: 0, linked: 0,
                    conflicts: 0, sourceUnavailable: 0, queueDropped: 0, gaps: 0, logicalBytes: 0,
                };
            }
            const isObserve = tameOpts.mode === 'observe';
            const dbStats = !isObserve && tameStore
                ? (() => { try {
                    return tameStore.stats(tameNamespace);
                }
                catch {
                    tameDbError = true;
                    lastErrorCode = 'STATS_FAILED';
                    return null;
                } })()
                : null;
            const capStats = tameCapture?.stats() ?? { droppedCount: 0, gapCount: 0 };
            const isDegraded = (!isObserve && (tameDbError || !tameStore || budgetBlocked)) ||
                !promptHookRegistered ||
                !streamConnected ||
                gapUnknown ||
                capStats.droppedCount > 0;
            return {
                enabled: true,
                mode: tameOpts.mode,
                health: isDegraded ? 'degraded' : 'healthy',
                active: dbStats?.active ?? 0,
                candidates: isObserve ? tameCounters.observedCandidates : (dbStats?.candidates ?? 0),
                accepted: tameCounters.accepted,
                rejected: tameCounters.rejected,
                linked: tameCounters.linked,
                conflicts: dbStats?.conflicts ?? 0,
                sourceUnavailable: dbStats?.sourceUnavailable ?? 0,
                queueDropped: capStats.droppedCount,
                gaps: capStats.gapCount,
                logicalBytes: dbStats?.logicalBytes ?? 0,
                promptHookRegistered,
                streamConnected,
                historyCapability: 'capture-only',
                gapUnknown,
                budgetBlocked,
                lastErrorCode,
            };
        },
        async dispose() {
            if (tameCapture) {
                try {
                    await tameCapture.flush();
                }
                catch { }
                try {
                    tameCapture.dispose();
                }
                catch { }
                tameCapture = null;
            }
            openProposals.clear();
            sessionInfoCache.clear();
        },
        closeStore() {
            if (tameStore) {
                try {
                    tameStore.close();
                }
                catch { }
                tameStore = null;
            }
        },
    };
}

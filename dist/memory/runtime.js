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
    'session.execution.started',
    'session.execution.succeeded',
    'session.execution.failed',
    'session.execution.interrupted',
    'session.agent.selected',
    'session.permissions',
]);
const SESSION_INFO_TTL_MS = 30_000;
const RECENT_TOOL_TTL_MS = 30 * 60_000;
const MAX_RECENT_TOOL_SESSIONS = 64;
const MAX_RECENT_TOOL_REFS = 4;
const MAX_RETRY_ITEMS = 16;
const MAX_RETRY_BYTES = 32_768;
const RETRY_TTL_MS = 10 * 60_000;
const MAX_RETRY_ATTEMPTS = 5;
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
    const tameCounters = { accepted: 0, rejected: 0, linked: 0, deferred: 0, retryDropped: 0, observedCandidates: 0 };
    const observeSeen = new Set();
    const openProposals = new Map();
    const recentToolEvidence = new Map();
    const sessionInfoCache = new Map();
    const sessionEpochs = new Map();
    const retryQueue = [];
    let retryQueueBytes = 0;
    const purgeSessionRetries = (sid) => {
        for (let i = retryQueue.length - 1; i >= 0; i--) {
            if (retryQueue[i].sessionID === sid) {
                retryQueueBytes = Math.max(0, retryQueueBytes - retryQueue[i].bytes);
                retryQueue.splice(i, 1);
            }
        }
        if (retryQueue.length === 0)
            budgetBlocked = false;
    };
    const enqueueDeferredRetry = (entry, now) => {
        if (retryQueue.some((r) => r.eventKey === entry.eventKey))
            return;
        const bytes = entry.candidates.reduce((sum, c) => sum + Buffer.byteLength(c.text, 'utf8') + 192, 128);
        if (bytes > MAX_RETRY_BYTES) {
            tameCounters.retryDropped += 1;
            gapUnknown = true;
            lastErrorCode = 'RETRY_DROPPED';
            return;
        }
        while ((retryQueue.length >= MAX_RETRY_ITEMS || retryQueueBytes + bytes > MAX_RETRY_BYTES) && retryQueue.length > 0) {
            const evicted = retryQueue.shift();
            retryQueueBytes = Math.max(0, retryQueueBytes - evicted.bytes);
            tameCounters.retryDropped += 1;
            gapUnknown = true;
            lastErrorCode = 'RETRY_DROPPED';
        }
        retryQueue.push({
            ...entry,
            bytes,
            enqueuedAt: now,
            attempts: 1,
            nextRetryAt: now + 1000,
        });
        retryQueueBytes += bytes;
    };
    const applyCommittedCounts = (results) => {
        for (const res of results) {
            if (res.duplicateReceipt)
                continue;
            if (res.decision.action === 'ACCEPT_ACTIVE' || res.decision.action === 'SUPERSEDE_TYPED')
                tameCounters.accepted += 1;
            else if (res.decision.action === 'LINK_DUPLICATE')
                tameCounters.linked += 1;
            else if (res.decision.action === 'REJECT')
                tameCounters.rejected += 1;
        }
    };
    const flushRetriesInternal = (now = Date.now(), forceDue = false) => {
        if (!tameStore || retryQueue.length === 0) {
            if (retryQueue.length === 0)
                budgetBlocked = false;
            return;
        }
        let i = 0;
        while (i < retryQueue.length) {
            const item = retryQueue[i];
            // Discard retries invalidated by session delete/move/revert (never resurrect!).
            if ((sessionEpochs.get(item.sessionID) ?? 0) !== item.epoch) {
                retryQueueBytes = Math.max(0, retryQueueBytes - item.bytes);
                retryQueue.splice(i, 1);
                continue;
            }
            if (now - item.enqueuedAt > RETRY_TTL_MS || item.attempts >= MAX_RETRY_ATTEMPTS) {
                retryQueueBytes = Math.max(0, retryQueueBytes - item.bytes);
                retryQueue.splice(i, 1);
                tameCounters.retryDropped += 1;
                gapUnknown = true;
                lastErrorCode = 'RETRY_EXPIRED';
                continue;
            }
            if (!forceDue && now < item.nextRetryAt) {
                i += 1;
                continue;
            }
            try {
                const res = tameStore.ingestEnvelope({
                    namespace: tameNamespace,
                    sessionID: item.sessionID,
                    eventKey: item.eventKey,
                    eventID: item.eventID,
                    sequence: item.sequence,
                    candidates: item.candidates,
                    now,
                    dryRun: false,
                });
                if (res.committed) {
                    applyCommittedCounts(res.results);
                    retryQueueBytes = Math.max(0, retryQueueBytes - item.bytes);
                    retryQueue.splice(i, 1);
                    continue;
                }
                if (res.duplicateReceipt) {
                    retryQueueBytes = Math.max(0, retryQueueBytes - item.bytes);
                    retryQueue.splice(i, 1);
                    continue;
                }
                if (res.deferred) {
                    item.attempts += 1;
                    item.nextRetryAt = now + Math.min(60_000, 1000 * (2 ** Math.min(6, item.attempts - 1)));
                    budgetBlocked = true;
                    lastErrorCode = 'ACTIVE_BUDGET_EXHAUSTED';
                    i += 1;
                    continue;
                }
                retryQueueBytes = Math.max(0, retryQueueBytes - item.bytes);
                retryQueue.splice(i, 1);
            }
            catch {
                tameDbError = true;
                lastErrorCode = 'RETRY_TX_FAILED';
                i += 1;
            }
        }
        if (retryQueue.length === 0) {
            budgetBlocked = false;
            if (lastErrorCode === 'ACTIVE_BUDGET_EXHAUSTED')
                lastErrorCode = null;
        }
    };
    const bumpSessionEpoch = (sid) => {
        const next = (sessionEpochs.get(sid) ?? 0) + 1;
        cacheSet(sessionEpochs, sid, next, 512);
        purgeSessionRetries(sid);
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
                    if (envelope.kind === 'user-delivered' && !envelope.isSynthetic) {
                        // Reset per-turn tool corroboration on every genuine new user turn so
                        // subsequent pure-chat turns cannot borrow tool executions from prior turns.
                        recentToolEvidence.delete(envelope.sessionID);
                    }
                    // Track real completed tool executions per session so final end-of-work reports can be genuinely corroborated.
                    if (envelope.kind === 'tool-evidence' &&
                        envelope.toolStatus === 'completed' &&
                        envelope.executed === true &&
                        envelope.namespace === tameNamespace) {
                        const validRefs = envelope.evidenceRefs.filter((r) => r && r.namespace === tameNamespace && r.sessionID === envelope.sessionID && typeof r.callID === 'string' && r.callID.trim().length > 0);
                        if (validRefs.length > 0) {
                            const nowTool = envelope.observedAt || Date.now();
                            const prev = recentToolEvidence.get(envelope.sessionID);
                            const merged = prev && nowTool - prev.updatedAt <= RECENT_TOOL_TTL_MS ? [...prev.refs] : [];
                            for (const ref of validRefs) {
                                if (!merged.some((x) => x.callID === ref.callID))
                                    merged.push(ref);
                            }
                            while (merged.length > MAX_RECENT_TOOL_REFS)
                                merged.shift();
                            recentToolEvidence.delete(envelope.sessionID);
                            if (recentToolEvidence.size >= MAX_RECENT_TOOL_SESSIONS) {
                                recentToolEvidence.delete(recentToolEvidence.keys().next().value);
                            }
                            recentToolEvidence.set(envelope.sessionID, { refs: merged, updatedAt: nowTool });
                        }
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
                    const toolCorroboration = envelope.kind === 'assistant-text' &&
                        envelope.executionOutcome !== 'failed' &&
                        envelope.executionOutcome !== 'interrupted' &&
                        envelope.namespace === tameNamespace
                        ? (() => {
                            const rec = recentToolEvidence.get(envelope.sessionID);
                            if (!rec || (envelope.observedAt || Date.now()) - rec.updatedAt > RECENT_TOOL_TTL_MS)
                                return null;
                            return rec.refs.length > 0 ? rec.refs : null;
                        })()
                        : null;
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
                        else if (toolCorroboration &&
                            cand.authority === 'AGENT_OBSERVATION' &&
                            cand.evidenceLevel === 'REPORTED' &&
                            (cand.kind === 'ARCHITECTURE' || cand.kind === 'LESSON') &&
                            !cand.refOnly &&
                            !cand.parserReasons.includes('ASSISTANT_UNVERIFIED_APPROVAL_CLAIM') &&
                            (cand.parserReasons.includes('ASSISTANT_FINAL_REPORT') ||
                                cand.parserReasons.includes('ASSISTANT_ARCH_SIGNAL') ||
                                cand.parserReasons.includes('ASSISTANT_LESSON_SIGNAL'))) {
                            const mergedRefs = [...cand.evidenceRefs];
                            for (const tr of toolCorroboration) {
                                if (!mergedRefs.some((r) => r.callID && r.callID === tr.callID))
                                    mergedRefs.push(tr);
                            }
                            cand = {
                                ...cand,
                                evidenceLevel: 'CORROBORATED',
                                evidenceRefs: mergedRefs,
                                parserReasons: [...cand.parserReasons, 'SESSION_TOOL_CORROBORATED'],
                            };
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
                    const nowMs = Date.now();
                    try {
                        const envRes = tameStore.ingestEnvelope({
                            namespace: tameNamespace,
                            sessionID: envelope.sessionID,
                            eventKey,
                            eventID: envelope.eventID,
                            sequence: envelope.sequence,
                            candidates: resolvedCands,
                            now: nowMs,
                            dryRun: false,
                        });
                        if (envRes.committed) {
                            // If a newer event committed while an earlier deferred envelope for the same session is pending, flag gapUnknown honestly.
                            if (retryQueue.some((r) => r.sessionID === envelope.sessionID)) {
                                gapUnknown = true;
                            }
                            applyCommittedCounts(envRes.results);
                            if (retryQueue.length > 0 && envRes.evictedCount > 0) {
                                flushRetriesInternal(nowMs, false);
                            }
                        }
                        else if (envRes.deferred) {
                            // K04: Transaction rolled back -> NEVER count rolled-back decisions as accepted/linked!
                            tameCounters.deferred += 1;
                            budgetBlocked = true;
                            lastErrorCode = 'ACTIVE_BUDGET_EXHAUSTED';
                            enqueueDeferredRetry({
                                eventKey,
                                eventID: envelope.eventID,
                                sequence: envelope.sequence,
                                sessionID: envelope.sessionID,
                                epoch: startEpoch,
                                candidates: resolvedCands,
                            }, nowMs);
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
                        ev.type === 'session.revert.committed') {
                        recentToolEvidence.delete(ev.sessionID);
                        bumpSessionEpoch(ev.sessionID);
                    }
                    if (ev.type === 'session.deleted' ||
                        ev.type === 'session.moved' ||
                        ev.type === 'session.agent.selected' ||
                        ev.type === 'session.permissions') {
                        sessionInfoCache.delete(ev.sessionID);
                    }
                    if (ev.type === 'session.moved') {
                        const srcDir = canonDir(ev.movedFromDirectory);
                        const dstDir = canonDir(ev.movedToDirectory);
                        if (srcDir === localDir && dstDir === localDir) {
                            // Same-namespace move: volatile caches cleared above, durable records stay intact.
                            return;
                        }
                        bumpSessionEpoch(ev.sessionID);
                        recentToolEvidence.delete(ev.sessionID);
                        if (srcDir === localDir && dstDir && dstDir !== localDir) {
                            tameCapture?.markSessionMovedOut(ev.sessionID, ev.sourceTime ?? ev.observedAt, ev.sequence);
                            if (tameStore) {
                                try {
                                    tameStore.onSessionMovedOut(tameNamespace, ev.sessionID);
                                    flushRetriesInternal(ev.observedAt, false);
                                }
                                catch {
                                    tameDbError = true;
                                    lastErrorCode = 'MOVE_FAILED';
                                }
                            }
                        }
                        else if (dstDir === localDir && srcDir && srcDir !== localDir) {
                            // Incoming move into this namespace: never copy old namespace memory; lift any prior local move-out fence.
                            tameCapture?.clearSessionMovedOut(ev.sessionID);
                        }
                        return;
                    }
                    if (!tameStore)
                        return;
                    if (ev.type === 'session.deleted') {
                        try {
                            tameStore.onSessionDeleted(tameNamespace, ev.sessionID);
                            flushRetriesInternal(ev.observedAt, false);
                        }
                        catch {
                            tameDbError = true;
                            lastErrorCode = 'DELETE_FAILED';
                        }
                    }
                    else if (ev.type === 'session.revert.committed') {
                        try {
                            tameStore.onSessionReverted(tameNamespace, ev.sessionID, ev.revertTo, ev.observedAt);
                            flushRetriesInternal(ev.observedAt, false);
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
            recentToolEvidence.delete(sid);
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
        async flushCapture() {
            if (tameCapture)
                await tameCapture.flush();
        },
        flushRetries(now = Date.now()) {
            flushRetriesInternal(now, false);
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
            const effectiveGapUnknown = gapUnknown || capStats.gapCount > 0 || capStats.droppedCount > 0;
            const isDegraded = (!isObserve && (tameDbError || !tameStore || budgetBlocked || retryQueue.length > 0)) ||
                !promptHookRegistered ||
                !streamConnected ||
                effectiveGapUnknown;
            return {
                enabled: true,
                mode: tameOpts.mode,
                health: isDegraded ? 'degraded' : 'healthy',
                active: dbStats?.active ?? 0,
                candidates: isObserve ? tameCounters.observedCandidates : (dbStats?.candidates ?? 0),
                accepted: tameCounters.accepted,
                rejected: tameCounters.rejected,
                linked: tameCounters.linked,
                deferred: tameCounters.deferred,
                retryPending: retryQueue.length,
                retryDropped: tameCounters.retryDropped,
                conflicts: dbStats?.conflicts ?? 0,
                sourceUnavailable: dbStats?.sourceUnavailable ?? 0,
                queueDropped: capStats.droppedCount,
                gaps: capStats.gapCount,
                logicalBytes: dbStats?.logicalBytes ?? 0,
                promptHookRegistered,
                streamConnected,
                historyCapability: 'capture-only',
                gapUnknown: effectiveGapUnknown,
                budgetBlocked,
                lastErrorCode: lastErrorCode ?? (capStats.gapCount > 0 ? 'SEQUENCE_GAP' : capStats.droppedCount > 0 ? 'CAPTURE_DROPPED' : null),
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
            if (retryQueue.length > 0) {
                tameCounters.retryDropped += retryQueue.length;
                retryQueue.length = 0;
                retryQueueBytes = 0;
                gapUnknown = true;
            }
            openProposals.clear();
            recentToolEvidence.clear();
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

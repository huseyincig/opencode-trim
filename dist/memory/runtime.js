import { createTameCapture, TAME_SUBSCRIBED_EVENTS } from "./capture.js";
import { extractCandidates } from "./extract.js";
import { correlateShortApproval } from "./evidence.js";
import { openTameStore } from "./store.js";
import { canonDir, locationState, obj, pick, sessionOf, validReg } from "../memory-helpers.js";
const TAME_LIFECYCLE_EVENTS = new Set(['session.deleted', 'session.moved', 'session.revert.committed', 'session.forked']);
export function createTameRuntime(deps) {
    const { ctx, project, localDir, tameOpts, tameNamespace, sharedDb, hasAgentPolicy, isAgentAllowed, onSessionPurged, regs, isDisposed } = deps;
    let tameCapture = null;
    let tameStore = null;
    let tameHealth = tameOpts ? 'healthy' : 'off';
    const tameCounters = { accepted: 0, rejected: 0, linked: 0 };
    const openProposals = new Map();
    const childCache = new Map();
    const localSessionCache = new Map();
    if (tameOpts) {
        try {
            if (sharedDb) {
                tameStore = openTameStore(sharedDb, tameOpts);
                try {
                    tameStore.runMaintenance(tameNamespace);
                }
                catch {
                    tameHealth = 'degraded';
                }
            }
            else {
                tameHealth = 'degraded';
            }
        }
        catch {
            tameStore = null;
            tameHealth = 'degraded';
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
    const isLocalSession = async (sid) => {
        const cached = localSessionCache.get(sid);
        if (cached !== undefined)
            return cached;
        if (typeof ctx?.session?.get !== 'function')
            return true;
        try {
            const info = await ctx.session.get({ sessionID: sid });
            if (!obj(info)) {
                cacheSet(localSessionCache, sid, false);
                return false;
            }
            const rawDir = info.location?.directory ?? info.data?.location?.directory ?? info.properties?.location?.directory;
            if (rawDir !== undefined && rawDir !== null) {
                const dir = canonDir(rawDir);
                const ok = dir === localDir;
                cacheSet(localSessionCache, sid, ok);
                return ok;
            }
            cacheSet(localSessionCache, sid, true);
            return true;
        }
        catch {
            return false;
        }
    };
    const resolveChild = async (sid, ev) => {
        if (hasParentId(ev))
            return true;
        const cached = childCache.get(sid);
        if (cached !== undefined)
            return cached;
        if (typeof ctx?.session?.get !== 'function')
            return true;
        try {
            const info = await ctx.session.get({ sessionID: sid });
            const isChild = !obj(info) || hasParentId(info);
            cacheSet(childCache, sid, isChild);
            return isChild;
        }
        catch {
            return true;
        }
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
        markDegraded: () => { tameHealth = 'degraded'; },
        hasCapture: () => tameCapture !== null,
        subscribedEvents: () => (tameCapture ? TAME_SUBSCRIBED_EVENTS : []),
        async registerHooks() {
            if (!tameOpts || !tameStore)
                return;
            tameCapture = createTameCapture({
                namespace: tameNamespace,
                projectID: project,
                includeSubagents: tameOpts.includeSubagents,
                includeAutomations: tameOpts.includeAutomations,
                isChildSession: resolveChild,
                resolveMessageFallback: resolveFallback,
                onEnvelope: async (envelope) => {
                    if (!tameStore || !tameOpts)
                        return;
                    if (typeof envelope.content === 'string' && (envelope.content.includes('<recent_work>') || envelope.content.includes('[opencode-trim: historical memory records'))) {
                        return;
                    }
                    const cands = extractCandidates(envelope, { recordTargetBytes: tameOpts.recordTargetBytes });
                    const hasShortApproval = cands.some((c) => c.isShortApproval);
                    const hasProposal = cands.some((c) => c.isProposal);
                    if (envelope.kind === 'user-delivered' && !hasShortApproval) {
                        openProposals.delete(envelope.sessionID);
                    }
                    else if (envelope.kind === 'assistant-text' && !hasProposal) {
                        openProposals.delete(envelope.sessionID);
                    }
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
                        try {
                            const res = tameStore.ingestCandidate(cand, {
                                sequence: envelope.sequence,
                                dryRun: tameOpts.mode === 'observe',
                            });
                            if (!res.duplicateReceipt) {
                                if (res.decision.action === 'ACCEPT_ACTIVE' || res.decision.action === 'SUPERSEDE_TYPED')
                                    tameCounters.accepted += 1;
                                else if (res.decision.action === 'LINK_DUPLICATE')
                                    tameCounters.linked += 1;
                                else if (res.decision.action === 'REJECT')
                                    tameCounters.rejected += 1;
                            }
                        }
                        catch {
                            tameHealth = 'degraded';
                        }
                    }
                },
                onLifecycle: async (ev) => {
                    openProposals.delete(ev.sessionID);
                    if (ev.type === 'session.deleted' || ev.type === 'session.moved') {
                        childCache.delete(ev.sessionID);
                        localSessionCache.delete(ev.sessionID);
                    }
                    if (!tameStore)
                        return;
                    if (ev.type === 'session.deleted') {
                        try {
                            tameStore.onSessionDeleted(tameNamespace, ev.sessionID);
                        }
                        catch {
                            tameHealth = 'degraded';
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
                        if (hasAgentPolicy && !isAgentAllowed(event))
                            return;
                        const sid = typeof event?.sessionID === 'string' ? event.sessionID : '';
                        const mid = typeof event?.messageID === 'string' ? event.messageID : '';
                        if (!sid || !mid)
                            return;
                        if (ls === 'absent' && !(await isLocalSession(sid)))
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
            }
            catch { /* host without prompt hook */ }
            try {
                regs.push(validReg(await ctx.tool.hook('execute.after', (event) => {
                    try {
                        if (isDisposed() || !tameCapture)
                            return;
                        const ls = locationState(event, localDir);
                        if (ls !== 'local' && ls !== 'absent')
                            return;
                        if (hasAgentPolicy && !isAgentAllowed(event))
                            return;
                        const sid = typeof event?.sessionID === 'string' ? event.sessionID : '';
                        const cid = typeof event?.callID === 'string' ? event.callID : (typeof event?.id === 'string' ? event.id : '');
                        const toolName = typeof event?.tool === 'string' ? event.tool : '';
                        if (!sid || !cid || !toolName)
                            return;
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
                        childCache.delete(movedSid);
                        localSessionCache.delete(movedSid);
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
                        childCache.delete(delSid);
                        localSessionCache.delete(delSid);
                    }
                    await tameCapture.handleEvent(e);
                }
            }
            else {
                const ls = locationState(e, localDir);
                if (ls === 'local') {
                    if (TAME_LIFECYCLE_EVENTS.has(type) || (!hasAgentPolicy || isAgentAllowed(e))) {
                        await tameCapture.handleEvent(e);
                    }
                }
            }
        },
        forgetSession(sid) {
            openProposals.delete(sid);
            childCache.delete(sid);
            localSessionCache.delete(sid);
            try {
                tameCapture?.forgetSession(sid);
            }
            catch { }
            if (tameStore) {
                try {
                    tameStore.onSessionDeleted(tameNamespace, sid);
                }
                catch {
                    tameHealth = 'degraded';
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
            const dbStats = tameStore ? (() => { try {
                return tameStore.stats(tameNamespace);
            }
            catch {
                tameHealth = 'degraded';
                return null;
            } })() : null;
            const capStats = tameCapture?.stats() ?? { droppedCount: 0, gapCount: 0 };
            return {
                enabled: true,
                mode: tameOpts.mode,
                health: tameHealth,
                active: dbStats?.active ?? 0,
                candidates: dbStats?.candidates ?? 0,
                accepted: tameCounters.accepted,
                rejected: tameCounters.rejected,
                linked: tameCounters.linked,
                conflicts: dbStats?.conflicts ?? 0,
                sourceUnavailable: dbStats?.sourceUnavailable ?? 0,
                queueDropped: capStats.droppedCount,
                gaps: capStats.gapCount,
                logicalBytes: dbStats?.logicalBytes ?? 0,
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
            childCache.clear();
            localSessionCache.clear();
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

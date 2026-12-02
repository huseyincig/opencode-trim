/**
 * Model-wire-only, non-LLM tool-result pruning with protected-tail and
 * supersession reclaim. Never reads/writes the host database or replaces
 * user, system, assistant prose, tools or inputs.
 */
import { createHash } from 'node:crypto';
import { recordPrunedMsgChars } from "./pressure.js";
import { redactSecrets } from "./redact.js";
import { MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, READ_DEFAULT_LINES, at, data, isArr, obj, pathOf, safeString, stableMessageKey, } from "./prune/data.js";
import { PRUNED, PRUNED_DELEGATION_BRIEF, PRUNED_ERROR_INPUT, PRUNED_OLD_INPUT, PRUNED_REASONING, PRUNED_RESOLVED_ERROR, PRUNED_SUPERSEDED_WRITE, buildPreviewNotice, evaluateCacheBreakEven, expiredNotice, liveDiskNotice, recoverableNotice, } from "./prune/notices.js";
import { effectiveToolCharBudget, extractActiveTerms, messageTokens, scorePruningCandidate, scorePruningRelevance, } from "./prune/scoring.js";
import { extractShellWritePaths, isLiveDiskOutput, isLiveDiskTool, pathsMatchForStaleRead, } from "./prune/targets.js";
import { isTrimMeshProtected, protectedShell, supersedes } from "./prune/guards.js";
import { KEEP_RECENT_DELEGATION_CALLS, candidates, collapseSpanPairs } from "./prune/collectors.js";
export { data as ownData, isArr as isPlainArray, MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, READ_DEFAULT_LINES, stableMessageKey, PRUNED, PRUNED_ERROR_INPUT, PRUNED_REASONING, PRUNED_SUPERSEDED_WRITE, PRUNED_OLD_INPUT, PRUNED_DELEGATION_BRIEF, PRUNED_RESOLVED_ERROR, evaluateCacheBreakEven, recoverableNotice, liveDiskNotice, expiredNotice, buildPreviewNotice, scorePruningCandidate, extractActiveTerms, effectiveToolCharBudget, scorePruningRelevance, extractShellWritePaths, isLiveDiskTool, isLiveDiskOutput, protectedShell, isTrimMeshProtected, };
/** Called with an outgoing-only draft. plannedDrops contains stable per-session result keys. */
export function pruneContext(event, options, settings = {}) {
    if (!options.pruning || !Array.isArray(event?.messages))
        return { pruned: 0, removedChars: 0, reason: 'disabled', plannedIds: [] };
    const baseDir = typeof settings.directory === 'string' && settings.directory ? settings.directory : undefined;
    const pressure = settings.pressure?.ratio;
    const normalizedRatio = typeof pressure === 'number' && Number.isFinite(pressure) ? pressure : 0;
    const force = normalizedRatio >= options.pressureForceRatio;
    const critical = normalizedRatio >= options.pressureCriticalRatio;
    const latchedTier = typeof settings.adaptiveTier === 'number' && Number.isFinite(settings.adaptiveTier) ? settings.adaptiveTier : 0;
    const adaptiveForce = force || latchedTier >= 1;
    const adaptiveCritical = critical || latchedTier >= 2;
    const adaptive = options.adaptivePruning !== false;
    const effMinResultChars = adaptive && adaptiveCritical ? Math.min(options.pruneMinResultChars, 160) : adaptive && adaptiveForce ? Math.min(options.pruneMinResultChars, 250) : options.pruneMinResultChars;
    const effMinReasoningChars = adaptive && (adaptiveForce || adaptiveCritical) ? Math.min(options.pruneMinResultChars, 160) : options.pruneMinResultChars;
    const effPreviewLines = adaptive && adaptiveCritical ? 0 : adaptive && adaptiveForce ? Math.min(options.prunePreviewLines, 1) : options.prunePreviewLines;
    const agedDiffCutoff = Math.max(0, event.messages.length - Math.max(8, options.protectRecentMessages * 2));
    const plannedDrops = settings.plannedDrops instanceof Set ? settings.plannedDrops : new Set();
    const hydratedDrops = settings.hydratedDrops instanceof Set ? settings.hydratedDrops : null;
    const plannedPreview = settings.plannedPreview instanceof Map ? settings.plannedPreview : null;
    const plannedSpanSummaries = settings.plannedSpanSummaries instanceof Map ? settings.plannedSpanSummaries : null;
    const { entries, fileWrites, pairedReadOnly } = candidates(event, options, baseDir, {
        effMinResultChars,
        effMinReasoningChars,
        allowAgedDiffs: options.pruneAgedDiffs !== false && (adaptiveForce || adaptiveCritical),
        agedDiffCutoff,
        plannedDrops,
    });
    const isNonResult = (x) => !!(x.isErrorInput || x.isReasoning || x.isSupersededWriteInput || x.isOldToolInput || x.isDelegationBrief || x.isResolvedError);
    const resultEntries = entries.filter((x) => !isNonResult(x));
    const keep = new Set(resultEntries.slice(-options.keepRecentToolResults).map((x) => x.id));
    const tail = Math.max(0, event.messages.length - options.protectRecentMessages);
    const usableTokens = settings.pressure?.usableTokens;
    const derived = Number.isFinite(usableTokens) && usableTokens > 0
        ? Math.min(48000, Math.ceil(usableTokens * 0.06)) : 0;
    const cap = Number.isFinite(usableTokens) && usableTokens > 0
        ? Math.max(1024, Math.floor(usableTokens * 0.25)) : Infinity;
    const protectedTokens = Math.min(cap, Math.max(options.protectRecentTokens ?? 4096, derived));
    let tokenTail = event.messages.length - 1, accumulated = 0;
    for (let i = event.messages.length - 1; i >= 0; i--) {
        accumulated += messageTokens(at(event.messages, i));
        tokenTail = i;
        if (accumulated >= protectedTokens)
            break;
    }
    const protectedEntry = (e) => {
        const pm = typeof e.protectMi === 'number' ? e.protectMi : e.mi;
        return e.mi >= tail || e.mi >= tokenTail || pm >= tail || pm >= tokenTail || (!plannedDrops.has(e.id) && keep.has(e.id));
    };
    const plannedNoticeChars = (e) => {
        let est = 180;
        const frozen = plannedPreview?.get(e.id);
        const n = Math.min(20, typeof frozen === 'number' ? frozen : effPreviewLines);
        if (n > 0 && typeof e.original === 'string' && e.original) {
            let lines = 1;
            for (let i = e.original.indexOf('\n'); i >= 0; i = e.original.indexOf('\n', i + 1))
                lines++;
            if (lines > n * 2 + 2)
                est += 2 * n * Math.min(200, Math.ceil(e.original.length / lines));
        }
        return Math.min(e.length, est);
    };
    const total = resultEntries.reduce((sum, e) => sum + (plannedDrops.has(e.id) ? plannedNoticeChars(e) : e.length), 0);
    const sizeBudget = effectiveToolCharBudget(options, settings.pressure);
    const newDrops = settings.allowNewDrops !== false;
    const forceFlush = settings.forceFlush === true;
    const dueToSize = total > sizeBudget * 1.25;
    const hasRealTokens = typeof settings.pressure?.reportedTokens === 'number' && Number.isFinite(settings.pressure.reportedTokens);
    const dueToPressure = (normalizedRatio >= options.pressureStartRatio && (!settings.pressure?.mediaPresent || hasRealTokens)) || forceFlush;
    const groups = new Map();
    for (const e of resultEntries) {
        if (!e.supKey)
            continue;
        const arr = groups.get(e.supKey) ?? [];
        arr.push(e);
        groups.set(e.supKey, arr);
    }
    const superseded = [];
    const supersededIds = new Set();
    for (const arr of groups.values()) {
        for (let i = 0; i < arr.length - 1; i++) {
            const earlier = arr[i];
            if (protectedEntry(earlier))
                continue;
            for (let j = i + 1; j < arr.length; j++) {
                if (supersedes(arr[j], earlier)) {
                    superseded.push(earlier);
                    supersededIds.add(earlier.id);
                    break;
                }
            }
        }
    }
    if (fileWrites.length) {
        for (const earlier of resultEntries) {
            if (earlier.name !== 'read' || !earlier.readPath || protectedEntry(earlier) || supersededIds.has(earlier.id))
                continue;
            for (const w of fileWrites) {
                if (w.mi < earlier.mi || (w.mi === earlier.mi && w.pi <= earlier.pi))
                    continue;
                if (w.scope !== earlier.readScope && w.scope !== '\0' && earlier.readScope !== '\0')
                    continue;
                if (pathsMatchForStaleRead(earlier.readPath, w.path)) {
                    superseded.push(earlier);
                    supersededIds.add(earlier.id);
                    break;
                }
            }
        }
    }
    const errorInputs = entries.filter((e) => e.isErrorInput && !protectedEntry(e));
    const supersededWrites = entries.filter((e) => e.isSupersededWriteInput && !protectedEntry(e));
    const oldToolInputs = entries.filter((e) => e.isOldToolInput && !protectedEntry(e));
    const recentDelegCallKeys = new Set();
    const delegCallsByTool = new Map();
    for (const e of entries) {
        if (!e.isDelegationBrief)
            continue;
        const tk = String(e.toolKey ?? '');
        const ck = String(e.callKey ?? e.id);
        let list = delegCallsByTool.get(tk);
        if (!list) {
            list = [];
            delegCallsByTool.set(tk, list);
        }
        if (!list.includes(ck))
            list.push(ck);
    }
    for (const list of delegCallsByTool.values()) {
        for (const ck of list.slice(-KEEP_RECENT_DELEGATION_CALLS))
            recentDelegCallKeys.add(ck);
    }
    const delegationBriefs = entries.filter((e) => e.isDelegationBrief && !protectedEntry(e) && (plannedDrops.has(e.id) || !recentDelegCallKeys.has(String(e.callKey ?? e.id))));
    const resolvedErrors = entries.filter((e) => e.isResolvedError && !protectedEntry(e));
    const reasoningEntries = entries.filter((e) => e.isReasoning && !protectedEntry(e));
    const supersessionMass = superseded.reduce((n, e) => n + e.length, 0);
    const dueToSupersession = supersessionMass >= options.supersessionMinChars;
    const directives = Array.isArray(settings.reduceDirectives) ? settings.reduceDirectives : [];
    const directiveIds = new Set();
    let hasSpanDirective = false;
    if (directives.length) {
        const entryTarget = (e) => {
            const inp = e?.input;
            const raw = inp?.path ?? inp?.filePath ?? inp?.file_path ?? inp?.command ?? inp?.pattern ?? inp?.url ?? '';
            return typeof raw === 'string' ? raw.toLowerCase() : '';
        };
        for (const d of directives) {
            if (d.scope === 'span') {
                hasSpanDirective = true;
                continue;
            }
            const keepN = typeof d.keepRecent === 'number' && Number.isInteger(d.keepRecent) && d.keepRecent >= 0 ? d.keepRecent : 4;
            const recentGuard = new Set(resultEntries.slice(-Math.max(1, keepN)).map((x) => x.id));
            const toolFilter = typeof d.tool === 'string' && d.tool.trim() ? d.tool.trim().toLowerCase() : null;
            const targetFilter = typeof d.target === 'string' && d.target.trim() ? d.target.trim().toLowerCase() : null;
            if (d.scope === 'target' && !targetFilter && !toolFilter)
                continue;
            for (const e of resultEntries) {
                if (protectedEntry(e) || recentGuard.has(e.id))
                    continue;
                if (toolFilter && String(e.name ?? '').toLowerCase() !== toolFilter)
                    continue;
                if (d.scope === 'target' && targetFilter && !entryTarget(e).includes(targetFilter))
                    continue;
                directiveIds.add(e.id);
            }
        }
    }
    const hasDirectiveTargets = directiveIds.size > 0 || hasSpanDirective;
    const canReclaim = newDrops && (dueToSize || dueToPressure || dueToSupersession || errorInputs.length > 0 || supersededWrites.length > 0 || resolvedErrors.length > 0 || reasoningEntries.length > 0 || hasDirectiveTargets);
    const target = forceFlush ? 0 : critical ? Math.floor(sizeBudget * 0.4) : force ? Math.floor(sizeBudget * 0.6) : Math.floor(sizeBudget * 0.8);
    const supersededSet = new Set(superseded.map((e) => e.id));
    const activeTerms = extractActiveTerms(event.messages, tail, settings.workingState);
    const readPathFreq = new Map();
    let hasHotspot = false;
    for (const e of resultEntries) {
        if (e.name === 'read' && typeof e.readPath === 'string' && e.readPath) {
            const next = (readPathFreq.get(e.readPath) ?? 0) + 1;
            readPathFreq.set(e.readPath, next);
            if (next >= 2)
                hasHotspot = true;
        }
    }
    const nonsupResults = resultEntries.filter((e) => !supersededSet.has(e.id));
    if ((activeTerms.size > 0 || hasHotspot) && nonsupResults.length > 1) {
        const hotspot = { readPathFreq };
        for (const e of nonsupResults)
            e.relevance = scorePruningRelevance(e, activeTerms, hotspot);
        nonsupResults.sort((a, b) => (a.relevance - b.relevance) || (a.mi - b.mi) || (a.pi - b.pi));
    }
    const ordered = [...errorInputs, ...supersededWrites, ...resolvedErrors, ...reasoningEntries, ...superseded, ...oldToolInputs, ...delegationBriefs, ...nonsupResults];
    const pressureGoal = critical ? Math.max(0.35, options.pressureStartRatio - 0.15)
        : force ? Math.max(0.4, options.pressureStartRatio - 0.10)
            : Math.max(0.45, options.pressureStartRatio - 0.05);
    const needChars = dueToPressure && Number.isFinite(usableTokens) && usableTokens > 0
        ? Math.max(0, Math.ceil((normalizedRatio - pressureGoal) * usableTokens * 3)) : 0;
    const operations = [];
    let remaining = total;
    let reduction = 0;
    const applied = new Set();
    const vault = obj(settings.vault) && typeof settings.vault.store === 'function' && typeof settings.vault.has === 'function' ? settings.vault : null;
    const minLenOf = (e) => e.isErrorInput ? PRUNED_ERROR_INPUT.length : e.isSupersededWriteInput ? PRUNED_SUPERSEDED_WRITE.length : e.isOldToolInput ? PRUNED_OLD_INPUT.length : e.isDelegationBrief ? 360 : e.isResolvedError ? PRUNED_RESOLVED_ERROR.length : e.isReasoning ? PRUNED_REASONING.length : PRUNED.length;
    for (const e of ordered) {
        const minLen = minLenOf(e);
        if (protectedEntry(e) || e.length <= minLen || applied.has(e.id))
            continue;
        const already = plannedDrops.has(e.id);
        const obsolete = supersededSet.has(e.id);
        const directed = directiveIds.has(e.id);
        const pressureTarget = dueToSize || dueToPressure;
        const oldInputEligible = e.isOldToolInput && (pressureTarget || force || critical || hasDirectiveTargets);
        const delegationBriefEligible = e.isDelegationBrief && (dueToPressure || force || critical || hasDirectiveTargets);
        const selected = already || (canReclaim && (directed || e.isErrorInput || e.isSupersededWriteInput || e.isResolvedError || e.isReasoning || oldInputEligible || delegationBriefEligible || (obsolete && dueToSupersession) || (pressureTarget && (remaining > target || reduction < needChars))));
        if (!selected)
            continue;
        operations.push(e);
        applied.add(e.id);
        if (!isNonResult(e) && !already)
            remaining -= e.length - minLen;
        if (!already)
            reduction += e.length - minLen;
    }
    let warmCacheDeferred = false;
    const emergency = normalizedRatio >= 1.0;
    if (settings.warmCache === true && settings.coldCache !== true && !emergency && !hasDirectiveTargets && operations.length > 0) {
        const newOps = operations.filter((e) => !plannedDrops.has(e.id));
        if (newOps.length > 0) {
            const newSaved = newOps.reduce((sum, e) => sum + Math.max(0, e.length - minLenOf(e)), 0);
            const minFloor = options.cacheMinSavingsChars ?? 6000;
            const allow = critical
                ? newSaved >= minFloor
                : evaluateCacheBreakEven({
                    savedChars: newSaved,
                    remainingChars: Math.max(0, (typeof settings.pressure?.estimatedChars === 'number' && settings.pressure.estimatedChars > 0 ? settings.pressure.estimatedChars : total) - newSaved),
                    isColdCache: false,
                    isCritical: false,
                    minSavingsChars: minFloor,
                    ...(typeof settings.pressure?.cacheWriteOverheadRatio === 'number' ? { writeOverheadRatio: settings.pressure.cacheWriteOverheadRatio } : {}),
                }).allow;
            if (!allow) {
                const replays = operations.filter((e) => plannedDrops.has(e.id));
                operations.length = 0;
                operations.push(...replays);
                warmCacheDeferred = true;
            }
        }
    }
    const refIds = new Map();
    if (vault) {
        for (const e of operations) {
            if ((isNonResult(e) && !e.isDelegationBrief) || isLiveDiskOutput(e.name, e.input))
                continue;
            if (e.accessor.get() !== e.original)
                continue;
            const refId = `trm_${createHash('sha256').update(`${event?.sessionID ?? ''}\0${e.id}\0${e.original}`).digest('hex').slice(0, 32)}`;
            refIds.set(e, refId);
            const already = plannedDrops.has(e.id);
            if (!already && newDrops) {
                try {
                    vault.store(refId, e, event?.sessionID);
                }
                catch { /* best-effort vault store */ }
            }
        }
    }
    let removedChars = 0;
    let removedResultChars = 0;
    let replayedChars = 0;
    const committed = [];
    const newPreviewIds = [];
    try {
        for (const e of operations) {
            if (e.accessor.get() !== e.original)
                continue;
            let replacement;
            if (e.isErrorInput) {
                replacement = PRUNED_ERROR_INPUT;
            }
            else if (e.isSupersededWriteInput) {
                const p = pathOf(e.input);
                const estTok = Math.max(1, Math.ceil(e.length / 3));
                replacement = `${PRUNED_SUPERSEDED_WRITE} (${p && p !== '.' ? p.slice(0, 80) + ', ' : ''}~${estTok} tokens)`;
            }
            else if (e.isOldToolInput) {
                const estTok = Math.max(1, Math.ceil(e.length / 3));
                const head = redactSecrets(e.original.split('\n').find((l) => l.trim())?.trim() ?? '').replace(/\s+/g, ' ').slice(0, 80);
                replacement = head ? `${PRUNED_OLD_INPUT} (~${estTok} tokens; head: "${head}")` : `${PRUNED_OLD_INPUT} (~${estTok} tokens)`;
            }
            else if (e.isDelegationBrief) {
                const estTok = Math.max(1, Math.ceil(e.length / 3));
                const headLines = [];
                let headLen = 0;
                for (const rawLine of e.original.split('\n')) {
                    const clean = redactSecrets(rawLine).replace(/\s+/g, ' ').trim();
                    if (!clean)
                        continue;
                    const remain = 240 - headLen;
                    if (remain <= 20)
                        break;
                    const piece = clean.length > remain ? `${clean.slice(0, remain - 3)}...` : clean;
                    headLines.push(piece);
                    headLen += piece.length + 1;
                    if (headLines.length >= 3)
                        break;
                }
                const headBlock = headLines.join('\n');
                let footer;
                if (vault) {
                    const refId = refIds.get(e) ?? `trm_${createHash('sha256').update(`${event?.sessionID ?? ''}\0${e.id}\0${e.original}`).digest('hex').slice(0, 32)}`;
                    const already = plannedDrops.has(e.id);
                    if (vault.has(refId)) {
                        footer = `${PRUNED_DELEGATION_BRIEF} (~${estTok} tokens); call trim_expand({ id: "${refId}" }) for full text]`;
                    }
                    else if (already) {
                        footer = `${PRUNED_DELEGATION_BRIEF} (~${estTok} tokens); archived ref "${refId}" expired]`;
                    }
                    else {
                        continue;
                    }
                }
                else {
                    footer = `${PRUNED_DELEGATION_BRIEF} (~${estTok} tokens)]`;
                }
                replacement = headBlock ? `${headBlock}\n\n${footer}` : footer;
            }
            else if (e.isResolvedError) {
                const estTok = Math.max(1, Math.ceil(e.length / 3));
                const cmd = safeString(data(e.input, 'command')).trim().slice(0, 64);
                replacement = cmd ? `${PRUNED_RESOLVED_ERROR} (\`${cmd}\`, ~${estTok} tokens)` : `${PRUNED_RESOLVED_ERROR} (~${estTok} tokens)`;
            }
            else if (e.isReasoning) {
                replacement = PRUNED_REASONING;
            }
            else {
                replacement = PRUNED;
                if (vault) {
                    if (isLiveDiskOutput(e.name, e.input)) {
                        const lines = e.original.split('\n').length;
                        const estTok = Math.max(1, Math.ceil(e.length / 3));
                        const rawTarget = e?.input?.filePath ?? e?.input?.path ?? e?.input?.file_path ?? e?.input?.pattern ?? e?.input?.command ?? '';
                        const target = typeof rawTarget === 'string' ? rawTarget.trim() : '';
                        replacement = liveDiskNotice(e.name, target || undefined, estTok, lines);
                    }
                    else {
                        const refId = refIds.get(e) ?? `trm_${createHash('sha256').update(`${event?.sessionID ?? ''}\0${e.id}\0${e.original}`).digest('hex').slice(0, 32)}`;
                        const already = plannedDrops.has(e.id);
                        if (vault.has(refId)) {
                            const lines = e.original.split('\n').length;
                            const estTok = Math.max(1, Math.ceil(e.length / 3));
                            replacement = recoverableNotice(refId, e.name, estTok, lines, { truncated: e.length > 1_000_000 });
                        }
                        else if (already) {
                            replacement = expiredNotice(refId, e.name);
                        }
                        else {
                            continue;
                        }
                    }
                }
                const frozen = plannedPreview ? plannedPreview.get(e.id) : undefined;
                const previewLines = typeof frozen === 'number' ? frozen : effPreviewLines;
                if (previewLines > 0) {
                    replacement = buildPreviewNotice(e.original, replacement, previewLines);
                }
                if (plannedPreview && !plannedPreview.has(e.id) && e.length > replacement.length) {
                    plannedPreview.set(e.id, previewLines);
                    newPreviewIds.push(e.id);
                }
            }
            if (e.length <= replacement.length)
                continue;
            const delta = e.length - replacement.length;
            e.accessor.set(replacement);
            committed.push(e);
            removedChars += delta;
            if (!isNonResult(e))
                removedResultChars += delta;
            if (hydratedDrops && hydratedDrops.has(e.id))
                replayedChars += delta;
            recordPrunedMsgChars(at(event.messages, e.mi), delta);
        }
    }
    catch (cause) {
        if (plannedPreview)
            for (const id of newPreviewIds)
                plannedPreview.delete(id);
        for (const e of committed.reverse()) {
            try {
                const cur = e.accessor.get();
                const delta = typeof cur === 'string' ? Math.max(0, e.length - cur.length) : 0;
                e.accessor.set(e.original);
                if (delta > 0)
                    recordPrunedMsgChars(at(event.messages, e.mi), -delta);
            }
            catch { /* immutable after commit */ }
        }
        throw cause;
    }
    const spanRes = collapseSpanPairs(event.messages, pairedReadOnly, directives, plannedDrops, plannedSpanSummaries, newDrops, tail, tokenTail);
    removedChars += spanRes.removedChars;
    removedResultChars += spanRes.removedResultChars;
    const totalPruned = committed.length + spanRes.collapsed;
    const reason = totalPruned ? 'pruned' : (!newDrops || warmCacheDeferred) ? 'cache-deferred'
        : !(dueToSize || dueToPressure || dueToSupersession || errorInputs.length > 0 || supersededWrites.length > 0 || resolvedErrors.length > 0 || reasoningEntries.length > 0 || hasDirectiveTargets) ? 'below-pressure' : 'no-safe-target';
    return {
        pruned: totalPruned, removedChars, removedResultChars, replayedChars, reason,
        plannedIds: [...committed.map((e) => e.id), ...spanRes.ids],
        eligibleChars: total, estimatedContextRatio: settings.pressure?.ratio,
        consumedDirectives: directives.length > 0 && newDrops,
        warmCacheDeferred,
    };
}

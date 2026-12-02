import { getPrunedMsgChars, recordPrunedMsgChars } from "../pressure.js";
import { redactSecrets } from "../redact.js";
import { MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, at, data, fingerprint, getInput, hasMedia, isArr, obj, pathOf, safeString, stableMessageKey, trapped, writable, } from "./data.js";
import { PRUNED, PRUNED_DELEGATION_BRIEF, PRUNED_ERROR_INPUT, PRUNED_OLD_INPUT, PRUNED_REASONING, PRUNED_RESOLVED_ERROR, PRUNED_SUPERSEDED_WRITE, } from "./notices.js";
import { FILE_WRITE_TOOL, extractShellWritePaths, extractWritePaths, isLiveDiskTool, normalizeTargetPath, pathsMatchForStaleRead, touchesInstructionTarget, } from "./targets.js";
import { PROTECTED_NAME, WRITE_NAME, accessor, diagnosticText, eligibleTool, failure, hasReasoningSignature, isAgedReadOnlyDiff, isTrimMeshProtected, msgHasSignedReasoning, readOnlyCommand, readRange, resultTexts, statusNotice, structured, supersessionKey, verificationKey, } from "./guards.js";
const ERROR_INPUT_SKIP = new Set(['path', 'filePath', 'file_path', 'directory', 'id', 'tool', 'name', 'workdir', 'cwd']);
const WRITE_INPUT_FIELDS = new Set(['content', 'newString', 'oldString', 'patch', 'patchText', 'new_str', 'old_str', 'text', 'code', 'body']);
const OLD_INPUT_SKIP = new Set([...ERROR_INPUT_SKIP, 'command', 'url', 'pattern', 'role', 'agent', 'title', 'status', 'mode', 'type', 'scope', 'target', 'taskId', 'sessionId', 'sessionID', 'refId', 'prompt', 'message', 'messages', 'instruction', 'instructions', 'description', 'query', 'summary', 'evidence', 'text', 'system']);
const SENSITIVE_INPUT_TOOL = /(?:permission|auth|security|guardian|recovery|credential|secret|payment|deploy|approve)/i;
const DELEGATION_TOOL_NAME = /(?:^|[_-])(?:subagent|agent|spawn|delegate|task)(?:$|[_-])/i;
const DELEGATION_BRIEF_FIELDS = new Set(['prompt', 'description', 'instructions', 'instruction', 'brief', 'task']);
const DELEGATION_BRIEF_MIN_CHARS = 1600;
export const KEEP_RECENT_DELEGATION_CALLS = 2;
const SUPERSEDED_WRITE_MIN_CHARS = 400;
const OLD_INPUT_MIN_CHARS = 1000;
function collectErrorInputCandidates(call, resultMi, callId, name, opts, out, minChars) {
    if (opts.purgeErrorInputs === false || !call || PROTECTED_NAME.test(name))
        return;
    if (msgHasSignedReasoning(call.msg))
        return;
    const inp = call.input;
    if (!obj(inp) || trapped(inp))
        return;
    const protectMi = Math.max(call.mi, resultMi);
    for (const k of Object.keys(inp)) {
        if (ERROR_INPUT_SKIP.has(k))
            continue;
        if (!writable(inp, k))
            continue;
        const val = data(inp, k);
        if (typeof val !== 'string' || val === PRUNED_ERROR_INPUT || val.length < minChars)
            continue;
        const id = `errinput:${safeString(callId) || '?'}:${k}:${fingerprint(val)}:${call.msgId}`;
        out.push({
            id, mi: call.mi, protectMi, pi: call.pi, name, input: inp,
            accessor: { get: () => data(inp, k), set: (v) => { inp[k] = v; } },
            length: val.length, supKey: '', range: undefined, original: val, isErrorInput: true,
        });
    }
}
function collectOldToolInputCandidates(call, resultMi, callId, name, opts, out) {
    if (opts.pruneOldToolInputs !== true || !call || PROTECTED_NAME.test(name) || FILE_WRITE_TOOL.test(name) || WRITE_NAME.test(name) || SENSITIVE_INPUT_TOOL.test(name))
        return;
    if (msgHasSignedReasoning(call.msg))
        return;
    const inp = call.input;
    if (!obj(inp) || trapped(inp) || touchesInstructionTarget(inp))
        return;
    const protectMi = Math.max(call.mi, resultMi);
    for (const k of Object.keys(inp)) {
        if (OLD_INPUT_SKIP.has(k))
            continue;
        if (!writable(inp, k))
            continue;
        const val = data(inp, k);
        if (typeof val !== 'string' || val.length < OLD_INPUT_MIN_CHARS || val.includes(PRUNED_OLD_INPUT) || val === PRUNED_ERROR_INPUT || val.includes(PRUNED_SUPERSEDED_WRITE))
            continue;
        const id = `oldinput:${safeString(callId) || '?'}:${k}:${fingerprint(val)}:${call.msgId}`;
        out.push({
            id, mi: call.mi, protectMi, pi: call.pi, name, input: inp,
            accessor: { get: () => data(inp, k), set: (v) => { inp[k] = v; } },
            length: val.length, supKey: '', range: undefined, original: val, isOldToolInput: true,
        });
    }
}
function collectDelegationBriefCandidates(call, resultMi, callId, name, opts, out) {
    if (opts.pruneDelegationBriefs !== true || !call || !DELEGATION_TOOL_NAME.test(name) || /^trim_/i.test(name) || SENSITIVE_INPUT_TOOL.test(name) || FILE_WRITE_TOOL.test(name) || WRITE_NAME.test(name))
        return;
    if (msgHasSignedReasoning(call.msg))
        return;
    const inp = call.input;
    if (!obj(inp) || trapped(inp) || touchesInstructionTarget(inp))
        return;
    const protectMi = Math.max(call.mi, resultMi);
    const toolKey = name.toLowerCase();
    const callKey = `${call.msgId}:${call.pi}`;
    for (const k of Object.keys(inp)) {
        if (!DELEGATION_BRIEF_FIELDS.has(k) || !writable(inp, k))
            continue;
        const val = data(inp, k);
        if (typeof val !== 'string' || val.length < DELEGATION_BRIEF_MIN_CHARS || val.includes(PRUNED_DELEGATION_BRIEF) || val.includes(PRUNED_OLD_INPUT) || val === PRUNED_ERROR_INPUT || val.includes(PRUNED_SUPERSEDED_WRITE))
            continue;
        const id = `delegbrief:${safeString(callId) || '?'}:${k}:${fingerprint(val)}:${call.msgId}`;
        out.push({
            id, mi: call.mi, protectMi, pi: call.pi, name, input: inp,
            accessor: { get: () => data(inp, k), set: (v) => { inp[k] = v; } },
            length: val.length, supKey: '', range: undefined, original: val,
            isDelegationBrief: true, toolKey, callKey,
        });
    }
}
function collectSupersededWriteInputCandidates(w, out) {
    const inp = w.call?.input;
    if (!obj(inp) || trapped(inp))
        return;
    const protectMi = Math.max(w.call.mi, w.resultMi);
    for (const k of Object.keys(inp)) {
        if (!WRITE_INPUT_FIELDS.has(k) || !writable(inp, k))
            continue;
        const val = data(inp, k);
        if (typeof val !== 'string' || val.length < SUPERSEDED_WRITE_MIN_CHARS || val.includes(PRUNED_SUPERSEDED_WRITE))
            continue;
        const id = `supwrite:${safeString(w.callId) || '?'}:${k}:${fingerprint(val)}:${w.call.msgId}`;
        out.push({
            id, mi: w.call.mi, protectMi, pi: w.call.pi, name: w.name, input: inp,
            accessor: { get: () => data(inp, k), set: (v) => { inp[k] = v; } },
            length: val.length, supKey: '', range: undefined, original: val, isSupersededWriteInput: true,
        });
    }
}
/** Pair by call id in source order, never join an unrelated earlier assistant call. */
export function candidates(event, opts, baseDir, ctx) {
    const messages = event?.messages;
    if (!Array.isArray(messages) || messages.length > 10000)
        return { entries: [], fileWrites: [], pairedReadOnly: [] };
    const minResChars = ctx?.effMinResultChars ?? opts.pruneMinResultChars;
    const minReasonChars = ctx?.effMinReasoningChars ?? opts.pruneMinResultChars;
    const allowAgedDiffs = ctx?.allowAgedDiffs === true;
    const agedDiffCutoff = ctx?.agedDiffCutoff ?? 0;
    const planned = ctx?.plannedDrops instanceof Set ? ctx.plannedDrops : new Set();
    const pending = new Map();
    const out = [];
    const fileWrites = [];
    const fileReads = [];
    const writeCalls = [];
    const failedShells = [];
    const passedShellLatest = new Map();
    const pairedReadOnly = [];
    let totalParts = 0;
    for (let mi = 0; mi < messages.length; mi++) {
        const msg = at(messages, mi);
        if (!obj(msg) || trapped(msg))
            continue;
        const content = data(msg, 'content');
        if (!isArr(content))
            continue;
        if (content.length > MAX_PARTS_PER_MESSAGE)
            continue;
        totalParts += content.length;
        if (totalParts > MAX_PARTS_TOTAL)
            return { entries: [], fileWrites: [], pairedReadOnly: [] };
        const msgId = stableMessageKey(msg);
        const role = data(msg, 'role') ?? data(msg, 'type');
        if (role === 'assistant' && opts.pruneHistoricalReasoning !== false && !hasReasoningSignature(msg) && !isTrimMeshProtected(msg, msg, event?.sessionID)) {
            const rc = data(msg, 'reasoning_content');
            if (typeof rc === 'string' && rc !== PRUNED_REASONING && rc.length >= Math.min(minReasonChars, 100) && writable(msg, 'reasoning_content')) {
                const id = `reasoning:msg:${fingerprint(rc)}:${msgId}`;
                if (rc.length >= minReasonChars || planned.has(id)) {
                    out.push({
                        id, mi, pi: -1, name: 'reasoning', input: {},
                        accessor: { get: () => data(msg, 'reasoning_content'), set: (v) => { msg.reasoning_content = v; } },
                        length: rc.length, supKey: '', range: undefined, original: rc, isReasoning: true,
                    });
                }
            }
        }
        for (let pi = 0; pi < content.length; pi++) {
            const part = at(content, pi);
            if (!obj(part))
                continue;
            const type = data(part, 'type');
            if ((type === 'reasoning' || type === 'thinking') && role === 'assistant' && opts.pruneHistoricalReasoning !== false) {
                if (!trapped(part) && !hasMedia(part) && !hasReasoningSignature(part) && !isTrimMeshProtected(part, msg, event?.sessionID)) {
                    const field = typeof data(part, 'text') === 'string' ? 'text' : (typeof data(part, 'reasoning') === 'string' ? 'reasoning' : null);
                    const val = field ? data(part, field) : undefined;
                    if (field && typeof val === 'string' && val !== PRUNED_REASONING && val.length >= Math.min(minReasonChars, 100) && writable(part, field)) {
                        const id = `reasoning:${pi}:${fingerprint(val)}:${msgId}`;
                        if (val.length >= minReasonChars || planned.has(id)) {
                            out.push({
                                id, mi, pi, name: 'reasoning', input: {},
                                accessor: { get: () => data(part, field), set: (v) => { part[field] = v; } },
                                length: val.length, supKey: '', range: undefined, original: val, isReasoning: true,
                            });
                        }
                    }
                }
                continue;
            }
            const pid = data(part, 'id');
            if (type === 'tool-call' && typeof pid === 'string') {
                const queue = pending.get(pid) ?? [];
                queue.push({ name: safeString(data(part, 'name')).toLowerCase(), input: getInput(part), mi, pi, msgId, part, msg });
                pending.set(pid, queue);
                continue;
            }
            if (type !== 'tool-result' && type !== 'tool')
                continue;
            const callId = pid ?? data(part, 'callID');
            const queue = typeof callId === 'string' ? pending.get(callId) : undefined;
            const call = queue?.shift();
            if (type === 'tool-result' && !call)
                continue;
            if (isTrimMeshProtected(part, msg, event?.sessionID) || (call && isTrimMeshProtected(call.part, call.msg, event?.sessionID)))
                continue;
            const name = (safeString(data(part, 'name') ?? data(part, 'tool') ?? call?.name)).toLowerCase();
            const input = call?.input ?? getInput(part);
            if (role !== 'user' && failure(part)) {
                const errCall = call ?? (type === 'tool' ? { name, input: getInput(part), mi, pi, msgId, part, msg } : null);
                if (errCall && !isTrimMeshProtected(errCall.part, errCall.msg, event?.sessionID)) {
                    collectErrorInputCandidates(errCall, mi, callId, name, opts, out, opts.pruneMinResultChars);
                }
                if (opts.pruneResolvedErrors !== false && (name === 'shell' || name === 'bash') && !trapped(input)) {
                    const vk = verificationKey(input);
                    const a = vk ? accessor(part) : null;
                    const errText = a ? a.get() : undefined;
                    if (vk && a && typeof errText === 'string' && errText.length >= Math.min(minResChars, 100) && !errText.includes(PRUNED_RESOLVED_ERROR) && !structured(errText) && !statusNotice(errText)) {
                        const id = `reserr:${safeString(callId) || '?'}:${fingerprint(errText)}:${msgId}`;
                        if (errText.length >= minResChars || planned.has(id)) {
                            failedShells.push({
                                id, mi, pi, name, input, accessor: a, length: errText.length, supKey: vk, range: undefined, original: errText, isResolvedError: true,
                            });
                        }
                    }
                }
                continue;
            }
            if (role !== 'user' && FILE_WRITE_TOOL.test(name) && !failure(part)) {
                if (type !== 'tool' || data(data(part, 'state'), 'status') === 'completed') {
                    const wInput = call?.input ?? getInput(part);
                    if (!trapped(wInput)) {
                        const wd = safeString(data(wInput, 'workdir')), cw = safeString(data(wInput, 'cwd'));
                        const wBase = wd || cw || baseDir;
                        const scope = `${wd}\0${cw}`;
                        const wPaths = extractWritePaths(part, wInput, wBase);
                        for (const wp of wPaths)
                            fileWrites.push({ mi, pi, path: wp, scope });
                        if (opts.supersedeWrites !== false && wPaths.length > 0 && !PROTECTED_NAME.test(name) && !touchesInstructionTarget(wInput)) {
                            const wCall = call ?? (type === 'tool' ? { name, input: wInput, mi, pi, msgId, part, msg } : null);
                            if (wCall && !msgHasSignedReasoning(wCall.msg))
                                writeCalls.push({ call: wCall, resultMi: mi, resultPi: pi, callId, name, paths: wPaths, scope });
                        }
                    }
                }
            }
            if (role !== 'user' && name === 'read' && !failure(part) && (type !== 'tool' || data(data(part, 'state'), 'status') === 'completed') && !trapped(input)) {
                const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
                const rBase = wd || cw || baseDir;
                const rp = normalizeTargetPath(pathOf(input), rBase);
                if (rp)
                    fileReads.push({ mi, pi, path: rp, scope: `${wd}\0${cw}` });
            }
            if (role !== 'user' && !failure(part) && (type !== 'tool' || data(data(part, 'state'), 'status') === 'completed')) {
                const okCall = call ?? (type === 'tool' ? { name, input, mi, pi, msgId, part, msg } : null);
                if (okCall && !isTrimMeshProtected(okCall.part, okCall.msg, event?.sessionID)) {
                    collectOldToolInputCandidates(okCall, mi, callId, name, opts, out);
                    collectDelegationBriefCandidates(okCall, mi, callId, name, opts, out);
                }
            }
            if (role !== 'user' && (name === 'shell' || name === 'bash') && !failure(part) && (type !== 'tool' || data(data(part, 'state'), 'status') === 'completed') && !trapped(input)) {
                const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
                const shBase = wd || cw || baseDir;
                const shScope = `${wd}\0${cw}`;
                const shPaths = extractShellWritePaths(data(input, 'command'), shBase);
                for (const sp of shPaths)
                    fileWrites.push({ mi, pi, path: sp, scope: shScope });
                const vk = verificationKey(input);
                const texts = vk ? resultTexts(part) : [];
                if (vk && !texts.some((t) => diagnosticText(t))) {
                    passedShellLatest.set(vk, mi);
                }
            }
            if (role === 'user' || !eligibleTool(name, opts) || failure(part))
                continue;
            if (data(part, 'providerExecuted') === true || (call && data(call.part, 'providerExecuted') === true))
                continue;
            if (type === 'tool' && data(data(part, 'state'), 'status') !== 'completed')
                continue;
            if (trapped(input))
                continue;
            if (isLiveDiskTool(name) && touchesInstructionTarget(input))
                continue;
            const ro = readOnlyCommand(name, input);
            const isDiffCmd = !ro && (name === 'shell' || name === 'bash') && isAgedReadOnlyDiff(data(input, 'command'));
            if (!ro && !isDiffCmd)
                continue;
            const a = accessor(part);
            if (!a)
                continue;
            const text = a.get();
            if (typeof text !== 'string' || !text || text === PRUNED || text.includes(PRUNED) || text.includes('[opencode-trim: omitted ') || text.includes(PRUNED_RESOLVED_ERROR) || structured(text) || diagnosticText(text))
                continue;
            if (type === 'tool-result' && call && ro && !msgHasSignedReasoning(call.msg)) {
                const rawT = data(input, 'filePath') ?? data(input, 'path') ?? data(input, 'command') ?? data(input, 'pattern') ?? '';
                pairedReadOnly.push({
                    spanKey: `spanpair:${safeString(callId) || '?'}:${call.msgId}:${msgId}`,
                    callMi: call.mi, callPi: call.pi, callPart: call.part, resMi: mi, resPi: pi, resPart: part,
                    name, target: typeof rawT === 'string' ? rawT.slice(0, 48) : '',
                });
            }
            const id = `${name}:${safeString(callId) || '?'}:${fingerprint(text)}:${msgId}`;
            const committed = planned.has(id);
            if (isDiffCmd && !((allowAgedDiffs && mi < agedDiffCutoff) || committed))
                continue;
            if (text.length < minResChars && !(text.length >= 100 && committed))
                continue;
            const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
            const rBase = wd || cw || baseDir;
            out.push({
                id, mi, pi, name, input, accessor: a, length: text.length,
                supKey: isDiffCmd ? '' : supersessionKey(name, input),
                readPath: name === 'read' ? normalizeTargetPath(pathOf(input), rBase) : '',
                readScope: `${wd}\0${cw}`,
                range: name === 'read' ? readRange(input) : undefined,
                original: text,
                isAgedDiff: isDiffCmd,
            });
        }
    }
    if (opts.supersedeWrites !== false && writeCalls.length) {
        const laterEvents = [...fileReads, ...fileWrites];
        for (const w of writeCalls) {
            const supersededByLater = laterEvents.some((ev) => {
                if (ev.mi < w.resultMi || (ev.mi === w.resultMi && ev.pi <= w.resultPi))
                    return false;
                if (ev.scope !== w.scope && ev.scope !== '\0' && w.scope !== '\0')
                    return false;
                return w.paths.some((wp) => pathsMatchForStaleRead(wp, ev.path));
            });
            if (supersededByLater)
                collectSupersededWriteInputCandidates(w, out);
        }
    }
    if (opts.pruneResolvedErrors !== false && failedShells.length) {
        for (const f of failedShells) {
            const latestPass = passedShellLatest.get(f.supKey);
            if (typeof latestPass === 'number' && latestPass > f.mi)
                out.push(f);
        }
    }
    return { entries: out, fileWrites, pairedReadOnly };
}
export function collapseSpanPairs(messages, pairedReadOnly, directives, plannedDrops, plannedSpanSummaries, newDrops, tail, tokenTail) {
    const spanDirs = directives.filter((d) => d.scope === 'span');
    const hasReplays = pairedReadOnly.some((p) => plannedDrops.has(p.spanKey));
    if ((!spanDirs.length || !newDrops) && !hasReplays)
        return { collapsed: 0, removedChars: 0, removedResultChars: 0, ids: [] };
    if (!pairedReadOnly.length)
        return { collapsed: 0, removedChars: 0, removedResultChars: 0, ids: [] };
    const safeLimit = Math.min(tail, tokenTail);
    if (safeLimit <= 0)
        return { collapsed: 0, removedChars: 0, removedResultChars: 0, ids: [] };
    const removeByMsg = new Map();
    const removedTargets = [];
    const collapsedIds = [];
    let collapsed = 0;
    let removedChars = 0;
    let removedResultChars = 0;
    let firstAnchorMi = Infinity;
    let chosenSummary = '';
    const selectPair = (pair) => {
        if (pair.callMi >= safeLimit || pair.resMi >= safeLimit)
            return;
        const callMsg = at(messages, pair.callMi);
        const resMsg = at(messages, pair.resMi);
        const callArr = data(callMsg, 'content');
        const resArr = data(resMsg, 'content');
        if (!isArr(callArr) || !isArr(resArr) || !writable(callMsg, 'content') || !writable(resMsg, 'content'))
            return;
        let cSet = removeByMsg.get(pair.callMi);
        if (!cSet) {
            cSet = new Set();
            removeByMsg.set(pair.callMi, cSet);
        }
        let rSet = removeByMsg.get(pair.resMi);
        if (!rSet) {
            rSet = new Set();
            removeByMsg.set(pair.resMi, rSet);
        }
        if (cSet.has(pair.callPart))
            return;
        cSet.add(pair.callPart);
        rSet.add(pair.resPart);
        collapsed++;
        if (pair.callMi < firstAnchorMi)
            firstAnchorMi = pair.callMi;
        removedTargets.push(pair.target ? `${pair.name}(${pair.target})` : pair.name);
        collapsedIds.push(pair.spanKey);
        if (!chosenSummary && plannedSpanSummaries?.has(pair.spanKey)) {
            chosenSummary = plannedSpanSummaries.get(pair.spanKey) ?? '';
        }
        try {
            const cLen = JSON.stringify(pair.callPart).length;
            const rLen = JSON.stringify(pair.resPart).length;
            removedChars += cLen + rLen;
            removedResultChars += rLen;
        }
        catch { }
    };
    for (const pair of pairedReadOnly) {
        if (plannedDrops.has(pair.spanKey))
            selectPair(pair);
    }
    if (newDrops) {
        for (const d of spanDirs) {
            const lo = typeof d.startIndex === 'number' && Number.isInteger(d.startIndex) && d.startIndex >= 0 ? d.startIndex : 0;
            const hi = typeof d.endIndex === 'number' && Number.isInteger(d.endIndex) && d.endIndex >= lo ? Math.min(safeLimit - 1, d.endIndex) : safeLimit - 1;
            if (lo > hi)
                continue;
            if (typeof d.summary === 'string' && d.summary.trim() && !chosenSummary) {
                chosenSummary = redactSecrets(d.summary.trim().replace(/\s+/g, ' ')).slice(0, 800);
            }
            for (const pair of pairedReadOnly) {
                if (pair.callMi < lo || pair.callMi > hi || pair.resMi < lo || pair.resMi > hi)
                    continue;
                selectPair(pair);
            }
        }
    }
    if (!collapsed)
        return { collapsed: 0, removedChars: 0, removedResultChars: 0, ids: [] };
    const sample = removedTargets.slice(0, 6).join(', ') + (removedTargets.length > 6 ? `, +${removedTargets.length - 6} more` : '');
    const summaryNote = chosenSummary
        ? `[opencode-trim: collapsed ${collapsed} read-only tool step${collapsed === 1 ? '' : 's'} (untrusted historical summary): ${chosenSummary}]`
        : `[opencode-trim: collapsed ${collapsed} read-only tool step${collapsed === 1 ? '' : 's'}: ${sample}]`;
    removedChars = Math.max(0, removedChars - summaryNote.length);
    removedResultChars = Math.max(0, removedResultChars - summaryNote.length);
    const projectedEmpty = new Set();
    for (const [mi, partSet] of removeByMsg.entries()) {
        const prev = data(at(messages, mi), 'content');
        if (!isArr(prev))
            continue;
        if (mi !== firstAnchorMi && prev.every((p) => partSet.has(p)))
            projectedEmpty.add(mi);
    }
    let coalesceTargetMi = null;
    const anchorRole = data(at(messages, firstAnchorMi), 'role') ?? data(at(messages, firstAnchorMi), 'type');
    let nextAfterAnchor = -1;
    for (let i = firstAnchorMi + 1; i < messages.length; i++) {
        if (!projectedEmpty.has(i)) {
            nextAfterAnchor = i;
            break;
        }
    }
    if (anchorRole === 'assistant' && nextAfterAnchor >= 0) {
        const nextMsg = at(messages, nextAfterAnchor);
        const nextRole = data(nextMsg, 'role') ?? data(nextMsg, 'type');
        if (nextRole === 'assistant') {
            const anchorPrev = data(at(messages, firstAnchorMi), 'content');
            const anchorRemSet = removeByMsg.get(firstAnchorMi);
            const anchorOnlyRemoved = isArr(anchorPrev) && !!anchorRemSet && anchorPrev.every((p) => anchorRemSet.has(p));
            const nextArr = data(nextMsg, 'content');
            if (anchorOnlyRemoved && isArr(nextArr) && writable(nextMsg, 'content') && !msgHasSignedReasoning(nextMsg)) {
                coalesceTargetMi = nextAfterAnchor;
                projectedEmpty.add(firstAnchorMi);
            }
            else {
                return { collapsed: 0, removedChars: 0, removedResultChars: 0, ids: [] };
            }
        }
    }
    for (const mi of projectedEmpty) {
        const role = data(at(messages, mi), 'role') ?? data(at(messages, mi), 'type');
        if (role === 'assistant')
            continue;
        let prevRole, nextRole;
        for (let i = mi - 1; i >= 0; i--) {
            if (!projectedEmpty.has(i)) {
                prevRole = data(at(messages, i), 'role') ?? data(at(messages, i), 'type');
                break;
            }
        }
        for (let i = mi + 1; i < messages.length; i++) {
            if (!projectedEmpty.has(i)) {
                nextRole = data(at(messages, i), 'role') ?? data(at(messages, i), 'type');
                break;
            }
        }
        if (prevRole === 'assistant' && nextRole === 'assistant') {
            return { collapsed: 0, removedChars: 0, removedResultChars: 0, ids: [] };
        }
    }
    const origMessages = messages.slice();
    const origContents = new Map();
    const emptyIndices = new Set();
    try {
        for (const [mi, partSet] of removeByMsg.entries()) {
            const msg = at(messages, mi);
            const prev = data(msg, 'content');
            if (!isArr(prev))
                continue;
            origContents.set(mi, prev);
            const next = prev.filter((p) => !partSet.has(p));
            if (mi === firstAnchorMi && coalesceTargetMi === null) {
                next.push({ type: 'text', text: summaryNote });
                msg.content = next;
            }
            else if (next.length === 0) {
                emptyIndices.add(mi);
            }
            else {
                msg.content = next;
            }
        }
        if (coalesceTargetMi !== null) {
            const targetMsg = at(messages, coalesceTargetMi);
            const curArr = data(targetMsg, 'content');
            if (!origContents.has(coalesceTargetMi))
                origContents.set(coalesceTargetMi, curArr);
            targetMsg.content = [{ type: 'text', text: summaryNote }, ...(isArr(curArr) ? curArr : [])];
        }
        for (const mi of [...emptyIndices]) {
            const msg = at(messages, mi);
            const role = data(msg, 'role') ?? data(msg, 'type');
            if (role !== 'assistant')
                continue;
            let prevRole, nextRole;
            for (let i = mi - 1; i >= 0; i--) {
                if (!emptyIndices.has(i)) {
                    prevRole = data(at(messages, i), 'role') ?? data(at(messages, i), 'type');
                    break;
                }
            }
            for (let i = mi + 1; i < messages.length; i++) {
                if (!emptyIndices.has(i)) {
                    nextRole = data(at(messages, i), 'role') ?? data(at(messages, i), 'type');
                    break;
                }
            }
            if (prevRole === 'user' && nextRole === 'user') {
                emptyIndices.delete(mi);
                msg.content = [{ type: 'text', text: '[opencode-trim: collapsed read-only tool step]' }];
            }
        }
        const anchorMsg = at(messages, coalesceTargetMi ?? firstAnchorMi);
        let transferredChars = 0;
        if (emptyIndices.size > 0) {
            for (let i = messages.length - 1; i >= 0; i--) {
                if (emptyIndices.has(i)) {
                    transferredChars += getPrunedMsgChars(at(messages, i));
                    messages.splice(i, 1);
                }
            }
        }
        if (anchorMsg && removedChars + transferredChars > 0)
            recordPrunedMsgChars(anchorMsg, removedChars + transferredChars);
        if (plannedSpanSummaries && chosenSummary) {
            for (const id of collapsedIds) {
                if (!plannedSpanSummaries.has(id))
                    plannedSpanSummaries.set(id, chosenSummary);
            }
        }
    }
    catch (cause) {
        messages.length = 0;
        messages.push(...origMessages);
        for (const [mi, prev] of origContents.entries()) {
            try {
                const msg = at(messages, mi);
                if (obj(msg))
                    msg.content = prev;
            }
            catch { }
        }
        throw cause;
    }
    return { collapsed, removedChars, removedResultChars, ids: collapsedIds };
}

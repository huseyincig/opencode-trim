export const TAME_SUBSCRIBED_EVENTS = Object.freeze([
    'session.inbox.delivered',
    'session.text.ended',
    'session.step.ended',
    'session.tool.called',
    'session.tool.success',
    'session.tool.failed',
    'session.execution.started',
    'session.execution.succeeded',
    'session.execution.failed',
    'session.execution.interrupted',
    'session.agent.selected',
    'session.permissions',
    'session.forked',
    'session.deleted',
    'session.moved',
    'session.revert.committed',
]);
const MAX_STAGED_PROMPTS = 128;
const MAX_STAGED_TOOLS = 256;
const MAX_SEEN_EVENT_IDS = 1024;
const MAX_ENVELOPE_TEXT = 65_536;
const SYNTHETIC_SOURCES = new Set(['subagent', 'automation', 'system', 'compaction', 'plugin']);
function obj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function payloadOf(e) {
    return obj(e?.data) ? e.data : obj(e?.properties) ? e.properties : obj(e) ? e : {};
}
function hasParentRef(holder) {
    for (const h of [holder, holder?.data, holder?.properties, holder?.session]) {
        if (!obj(h))
            continue;
        for (const k of ['parentID', 'parentId', 'parent_id']) {
            if (typeof h[k] === 'string' && h[k].trim().length > 0)
                return true;
        }
    }
    return false;
}
/**
 * Extract human prompt text from V2.4.3 PromptInput.Prompt ({ text, files?, ... }),
 * plain strings, or text part arrays while skipping any synthetic/non-text parts.
 */
function extractPromptText(prompt) {
    if (typeof prompt === 'string') {
        return { text: prompt.slice(0, MAX_ENVELOPE_TEXT), allSynthetic: false, truncated: prompt.length > MAX_ENVELOPE_TEXT };
    }
    if (obj(prompt)) {
        if (typeof prompt.text === 'string') {
            return {
                text: prompt.text.slice(0, MAX_ENVELOPE_TEXT),
                allSynthetic: prompt.synthetic === true,
                truncated: prompt.text.length > MAX_ENVELOPE_TEXT,
            };
        }
        return { text: '', allSynthetic: false, truncated: false };
    }
    if (!Array.isArray(prompt))
        return { text: '', allSynthetic: false, truncated: false };
    const parts = [];
    let chars = 0;
    let sawAnyText = false;
    let sawNonSynthetic = false;
    let truncated = false;
    for (const item of prompt) {
        if (chars >= MAX_ENVELOPE_TEXT) {
            truncated = true;
            break;
        }
        if (typeof item === 'string') {
            if (item.length > MAX_ENVELOPE_TEXT - chars)
                truncated = true;
            const s = item.slice(0, MAX_ENVELOPE_TEXT - chars);
            parts.push(s);
            chars += s.length;
            sawAnyText = true;
            sawNonSynthetic = true;
        }
        else if (obj(item) && typeof item.text === 'string' && (item.type === undefined || item.type === 'text')) {
            sawAnyText = true;
            if (item.synthetic === true)
                continue;
            sawNonSynthetic = true;
            if (item.text.length > MAX_ENVELOPE_TEXT - chars)
                truncated = true;
            const s = item.text.slice(0, MAX_ENVELOPE_TEXT - chars);
            parts.push(s);
            chars += s.length;
        }
    }
    return { text: parts.join('\n'), allSynthetic: sawAnyText && !sawNonSynthetic, truncated };
}
function extractToolText(content, error) {
    const parts = [];
    let truncated = false;
    if (obj(error) && typeof error.message === 'string') {
        if (error.message.length > 512)
            truncated = true;
        parts.push(`error: ${error.message.slice(0, 512)}`);
    }
    if (typeof content === 'string') {
        if (content.length > 8192)
            truncated = true;
        parts.push(content.slice(0, 8192));
    }
    else if (Array.isArray(content)) {
        let chars = 0;
        if (content.length > 16)
            truncated = true;
        for (const p of content.slice(0, 16)) {
            if (chars >= 8192) {
                truncated = true;
                break;
            }
            if (obj(p) && p.type === 'text' && typeof p.text === 'string') {
                if (p.text.length > 8192 - chars)
                    truncated = true;
                const s = p.text.slice(0, 8192 - chars);
                parts.push(s);
                chars += s.length;
            }
        }
    }
    return { text: parts.join('\n').trim(), truncated };
}
export function createTameCapture(opts) {
    const maxItems = Math.max(4, Math.min(1024, opts.maxQueueItems ?? 128));
    const maxBytes = Math.max(4096, Math.min(4_194_304, opts.maxQueueBytes ?? 524_288));
    const stagedPrompts = new Map();
    const stagedTools = new Map();
    const seenEventIds = new Set();
    // Bind step.ended snapshots strictly to `${sessionID}:${assistantMessageID}` so stale snapshots never bleed across steps.
    const revisionByMessage = new Map();
    const lastSeqBySession = new Map();
    const queue = [];
    let queueBytes = 0;
    let droppedCount = 0;
    let gapCount = 0;
    let draining = false;
    let drainPromise = null;
    let disposed = false;
    let capEventStream = false;
    let capPromptHook = false;
    const rememberEventId = (id) => {
        if (seenEventIds.has(id))
            return false;
        seenEventIds.add(id);
        if (seenEventIds.size > MAX_SEEN_EVENT_IDS) {
            seenEventIds.delete(seenEventIds.values().next().value);
        }
        return true;
    };
    const trackSequence = (sid, e) => {
        const seq = e?.durable?.seq;
        if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0)
            return undefined;
        const prev = lastSeqBySession.get(sid);
        // durable.seq advances for ALL session events (including unsubscribed types), so only
        // non-monotonic regression flags a stream reset/gap; monotonic forward jumps are normal.
        if (prev !== undefined && seq < prev) {
            gapCount += 1;
        }
        if (prev === undefined || seq > prev) {
            lastSeqBySession.delete(sid);
            if (lastSeqBySession.size >= 256)
                lastSeqBySession.delete(lastSeqBySession.keys().next().value);
            lastSeqBySession.set(sid, seq);
        }
        return String(seq);
    };
    const purgeSessionState = (sid) => {
        for (const k of revisionByMessage.keys()) {
            if (k.startsWith(`${sid}:`))
                revisionByMessage.delete(k);
        }
        lastSeqBySession.delete(sid);
        for (const k of stagedPrompts.keys()) {
            if (k.startsWith(`${sid}:`))
                stagedPrompts.delete(k);
        }
        for (const k of stagedTools.keys()) {
            if (k.startsWith(`${sid}:`))
                stagedTools.delete(k);
        }
        // Remove queued envelopes for the deleted session so they cannot re-insert after deletion.
        for (let i = queue.length - 1; i >= 0; i--) {
            if (queue[i].envelope.sessionID === sid) {
                queueBytes = Math.max(0, queueBytes - queue[i].bytes);
                queue.splice(i, 1);
            }
        }
    };
    const enqueue = (envelope, priority) => {
        if (disposed)
            return;
        const bytes = Buffer.byteLength(envelope.content ?? '', 'utf8') + 256;
        while ((queue.length >= maxItems || queueBytes + bytes > maxBytes) && queue.length > 0) {
            let dropIdx = 0;
            for (let i = 1; i < queue.length; i++) {
                if (queue[i].priority < queue[dropIdx].priority)
                    dropIdx = i;
            }
            if (queue[dropIdx].priority > priority) {
                droppedCount += 1;
                return;
            }
            const [removed] = queue.splice(dropIdx, 1);
            queueBytes = Math.max(0, queueBytes - removed.bytes);
            droppedCount += 1;
        }
        if (bytes > maxBytes) {
            droppedCount += 1;
            return;
        }
        queue.push({ envelope, bytes, priority });
        queueBytes += bytes;
        scheduleDrain();
    };
    const scheduleDrain = () => {
        if (draining || disposed)
            return;
        draining = true;
        drainPromise = (async () => {
            try {
                while (queue.length > 0 && !disposed) {
                    const item = queue.shift();
                    queueBytes = Math.max(0, queueBytes - item.bytes);
                    try {
                        await opts.onEnvelope(item.envelope);
                    }
                    catch {
                        // Never crash event stream on single envelope failure.
                    }
                }
            }
            finally {
                draining = false;
            }
        })();
    };
    const isSessionAllowed = async (sid, event) => {
        if (!sid)
            return false;
        if (sid.startsWith('ses_aut_')) {
            return opts.includeAutomations === true;
        }
        if (opts.includeSubagents !== true) {
            if (hasParentRef(event))
                return false;
            if (typeof opts.isChildSession === 'function') {
                try {
                    if (await opts.isChildSession(sid, event))
                        return false;
                }
                catch {
                    return false;
                }
            }
        }
        return true;
    };
    return {
        stagePrompt(input) {
            if (disposed || !input.sessionID || !input.messageID)
                return;
            if (input.sessionID.startsWith('ses_aut_') && opts.includeAutomations !== true)
                return;
            const extracted = typeof input.text === 'string'
                ? { text: input.text.slice(0, MAX_ENVELOPE_TEXT), allSynthetic: false, truncated: input.text.length > MAX_ENVELOPE_TEXT }
                : extractPromptText(input.prompt);
            if (!extracted.text.trim())
                return;
            const metaSrc = typeof input.metadata?.source === 'string' ? input.metadata.source.toLowerCase() : '';
            const synthetic = Boolean(input.synthetic === true ||
                extracted.allSynthetic ||
                input.metadata?.synthetic === true ||
                SYNTHETIC_SOURCES.has(metaSrc));
            const key = `${input.sessionID}:${input.messageID}`;
            stagedPrompts.delete(key);
            if (stagedPrompts.size >= MAX_STAGED_PROMPTS) {
                stagedPrompts.delete(stagedPrompts.keys().next().value);
            }
            stagedPrompts.set(key, { text: extracted.text, synthetic, truncated: extracted.truncated, stagedAt: Date.now() });
        },
        /** Correlate exact shell toolName, command, and exitCode from tool.execute.after. */
        observeToolAfter(input) {
            if (disposed || !input.sessionID || !input.callID || !input.toolName)
                return;
            const key = `${input.sessionID}:${input.callID}`;
            const prev = stagedTools.get(key);
            stagedTools.delete(key);
            if (stagedTools.size >= MAX_STAGED_TOOLS) {
                stagedTools.delete(stagedTools.keys().next().value);
            }
            stagedTools.set(key, {
                toolName: input.toolName,
                command: input.command ?? prev?.command,
                exitCode: input.exitCode ?? prev?.exitCode,
                stagedAt: Date.now(),
            });
        },
        forgetSession(sid) {
            if (!sid)
                return;
            purgeSessionState(sid);
        },
        async handleEvent(e) {
            if (disposed || !obj(e))
                return;
            const type = typeof e.type === 'string' ? e.type : '';
            if (!type || type.startsWith('session.reasoning.') || type.endsWith('.delta'))
                return;
            const p = payloadOf(e);
            const sid = typeof p.sessionID === 'string' ? p.sessionID : typeof e.sessionID === 'string' ? e.sessionID : '';
            if (!sid)
                return;
            const observedAt = Date.now();
            const sourceTime = typeof e.created === 'number' && Number.isFinite(e.created) ? e.created : undefined;
            const eventID = typeof e.id === 'string' && e.id ? e.id : undefined;
            if (type === 'session.deleted' ||
                type === 'session.forked' ||
                type === 'session.moved' ||
                type === 'session.revert.committed' ||
                type === 'session.execution.failed' ||
                type === 'session.execution.interrupted' ||
                type === 'session.agent.selected' ||
                type === 'session.permissions') {
                if (eventID && !rememberEventId(eventID))
                    return;
                if (type === 'session.deleted' || type === 'session.moved') {
                    purgeSessionState(sid);
                    if (drainPromise)
                        await drainPromise;
                }
                if (opts.onLifecycle) {
                    await opts.onLifecycle({
                        type,
                        sessionID: sid,
                        ...(typeof p.parentID === 'string' ? { parentID: p.parentID } : {}),
                        ...(typeof p.to === 'string' ? { revertTo: p.to } : {}),
                        ...(typeof p.location?.directory === 'string' ? { movedToDirectory: p.location.directory } : {}),
                        ...(typeof p.agent === 'string' ? { agent: p.agent } : {}),
                        observedAt,
                    });
                }
                return;
            }
            if (type === 'session.execution.started' || type === 'session.execution.succeeded') {
                return;
            }
            if (!(await isSessionAllowed(sid, e)))
                return;
            const dedupeId = eventID ?? `${type}:${sid}:${p.inboxID ?? p.assistantMessageID ?? ''}:${p.ordinal ?? p.id ?? ''}`;
            if (!rememberEventId(dedupeId))
                return;
            const sequence = trackSequence(sid, e);
            if (type === 'session.step.ended') {
                const stepMsgID = typeof p.assistantMessageID === 'string' ? p.assistantMessageID : '';
                if (stepMsgID && typeof p.snapshot === 'string' && p.snapshot) {
                    const revKey = `${sid}:${stepMsgID}`;
                    revisionByMessage.delete(revKey);
                    if (revisionByMessage.size >= 256)
                        revisionByMessage.delete(revisionByMessage.keys().next().value);
                    revisionByMessage.set(revKey, p.snapshot);
                }
                return;
            }
            if (type === 'session.tool.called') {
                const callID = typeof p.id === 'string' ? p.id : '';
                const toolName = typeof p.name === 'string' ? p.name : '';
                const command = obj(p.input) && typeof p.input.command === 'string' ? p.input.command.slice(0, 512) : undefined;
                if (callID && toolName) {
                    const key = `${sid}:${callID}`;
                    const prev = stagedTools.get(key);
                    stagedTools.delete(key);
                    if (stagedTools.size >= MAX_STAGED_TOOLS) {
                        stagedTools.delete(stagedTools.keys().next().value);
                    }
                    // Preserve exitCode/command if synchronous tool.execute.after arrived before the async event stream.
                    stagedTools.set(key, {
                        toolName,
                        command: command ?? prev?.command,
                        exitCode: prev?.exitCode,
                        stagedAt: observedAt,
                    });
                }
                return;
            }
            if (type === 'session.inbox.delivered') {
                const inboxID = typeof p.inboxID === 'string' ? p.inboxID : '';
                if (!inboxID)
                    return;
                const key = `${sid}:${inboxID}`;
                let staged = stagedPrompts.get(key);
                stagedPrompts.delete(key);
                if (!staged && typeof opts.resolveMessageFallback === 'function') {
                    try {
                        const fb = await opts.resolveMessageFallback(sid, inboxID);
                        if (fb && typeof fb.text === 'string' && fb.text.trim()) {
                            staged = {
                                text: fb.text.slice(0, MAX_ENVELOPE_TEXT),
                                synthetic: fb.synthetic === true,
                                truncated: fb.text.length > MAX_ENVELOPE_TEXT,
                                stagedAt: observedAt,
                            };
                        }
                    }
                    catch {
                        // Bounded best-effort fallback.
                    }
                }
                if (!staged)
                    return;
                enqueue({
                    namespace: opts.namespace,
                    projectID: opts.projectID,
                    sessionID: sid,
                    eventID,
                    sequence,
                    messageID: inboxID,
                    kind: 'user-delivered',
                    role: 'user',
                    observedAt,
                    sourceTime,
                    content: staged.text,
                    truncated: staged.truncated,
                    isSynthetic: staged.synthetic,
                    evidenceRefs: [{ namespace: opts.namespace, sessionID: sid, messageID: inboxID, eventID }],
                }, 3);
                return;
            }
            if (type === 'session.text.ended') {
                if (typeof p.text !== 'string' || !p.text.trim())
                    return;
                const msgID = typeof p.assistantMessageID === 'string' ? p.assistantMessageID : undefined;
                const ordinal = typeof p.ordinal === 'number' && Number.isInteger(p.ordinal) ? p.ordinal : 0;
                const msgRev = msgID ? revisionByMessage.get(`${sid}:${msgID}`) : undefined;
                enqueue({
                    namespace: opts.namespace,
                    projectID: opts.projectID,
                    sessionID: sid,
                    eventID,
                    sequence,
                    messageID: msgID,
                    ordinal,
                    kind: 'assistant-text',
                    role: 'assistant',
                    observedAt,
                    sourceTime,
                    content: p.text.slice(0, MAX_ENVELOPE_TEXT),
                    truncated: p.text.length > MAX_ENVELOPE_TEXT,
                    sourceRevision: msgRev,
                    evidenceRefs: [{ namespace: opts.namespace, sessionID: sid, messageID: msgID, partOrdinal: ordinal, eventID }],
                }, 2);
                return;
            }
            if (type === 'session.tool.success' || type === 'session.tool.failed') {
                const msgID = typeof p.assistantMessageID === 'string' ? p.assistantMessageID : undefined;
                const callID = typeof p.id === 'string' ? p.id : undefined;
                const toolMeta = callID ? stagedTools.get(`${sid}:${callID}`) : undefined;
                if (callID)
                    stagedTools.delete(`${sid}:${callID}`);
                const extractedTool = extractToolText(p.content, p.error);
                if (!extractedTool.text)
                    return;
                const status = type === 'session.tool.failed' ? 'error' : 'completed';
                const exitCode = toolMeta?.exitCode ?? (typeof p.metadata?.exitCode === 'number' ? p.metadata.exitCode : typeof p.metadata?.exit === 'number' ? p.metadata.exit : undefined);
                const executed = typeof p.executed === 'boolean' ? p.executed : undefined;
                const msgRev = msgID ? revisionByMessage.get(`${sid}:${msgID}`) : undefined;
                enqueue({
                    namespace: opts.namespace,
                    projectID: opts.projectID,
                    sessionID: sid,
                    eventID,
                    sequence,
                    messageID: msgID,
                    callID,
                    kind: 'tool-evidence',
                    role: 'tool',
                    toolName: toolMeta?.toolName,
                    command: toolMeta?.command,
                    exitCode,
                    executed,
                    outputTruncated: extractedTool.truncated,
                    toolStatus: status,
                    observedAt,
                    sourceTime,
                    content: extractedTool.text,
                    sourceRevision: msgRev,
                    evidenceRefs: [{ namespace: opts.namespace, sessionID: sid, messageID: msgID, callID, eventID, ...(msgRev ? { sourceRevision: msgRev } : {}) }],
                }, 1);
            }
        },
        async flush() {
            if (drainPromise)
                await drainPromise;
        },
        dispose() {
            disposed = true;
            queue.length = 0;
            queueBytes = 0;
            stagedPrompts.clear();
            stagedTools.clear();
            seenEventIds.clear();
            revisionByMessage.clear();
            lastSeqBySession.clear();
        },
        stats() {
            return { queued: queue.length, queueBytes, droppedCount, gapCount };
        },
        setCapabilities(next) {
            if (typeof next.eventStream === 'boolean')
                capEventStream = next.eventStream;
            if (typeof next.promptHook === 'boolean')
                capPromptHook = next.promptHook;
        },
        capabilities() {
            return {
                eventStream: capEventStream,
                promptHook: capPromptHook,
                contextFallback: typeof opts.resolveMessageFallback === 'function',
                fullHistoryApi: false,
            };
        },
    };
}

/**
 * OpenCode V2 incremental capture adapter with bounded queue, V2.4.3 PromptInput.Prompt
 * correlation, verified shell tool-call correlation, child/automation isolation, and
 * honest capability reporting (fullHistoryApi: false).
 */
import type { CaptureEnvelope, TameCapabilities } from './types.ts';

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

export interface TameLifecycleEvent {
  readonly type:
    | 'session.forked'
    | 'session.deleted'
    | 'session.moved'
    | 'session.revert.committed'
    | 'session.execution.failed'
    | 'session.execution.interrupted'
    | 'session.agent.selected'
    | 'session.permissions';
  readonly sessionID: string;
  readonly parentID?: string;
  readonly revertTo?: string;
  readonly movedFromDirectory?: string;
  readonly movedToDirectory?: string;
  readonly agent?: string;
  readonly sourceTime?: number;
  readonly sequence?: string;
  readonly observedAt: number;
}

export interface TameCaptureOptions {
  readonly namespace: string;
  readonly projectID: string;
  readonly includeSubagents?: boolean;
  readonly includeAutomations?: boolean;
  readonly maxQueueItems?: number;
  readonly maxQueueBytes?: number;
  readonly resolveMessageFallback?: (sessionID: string, messageID: string) => Promise<{ text: string; synthetic?: boolean } | null>;
  readonly isChildSession?: (sessionID: string, event: any) => Promise<boolean>;
  readonly onEnvelope: (envelope: CaptureEnvelope) => Promise<void> | void;
  readonly onLifecycle?: (event: TameLifecycleEvent) => Promise<void> | void;
}

interface StagedPrompt {
  text: string;
  synthetic: boolean;
  truncated: boolean;
  stagedAt: number;
}

interface StagedToolCall {
  toolName: string;
  command?: string;
  exitCode?: number;
  stagedAt: number;
}

interface QueueItem {
  envelope: CaptureEnvelope;
  bytes: number;
  priority: number;
}

const MAX_STAGED_PROMPTS = 128;
const MAX_STAGED_TOOLS = 256;
const MAX_SEEN_EVENT_IDS = 1024;
const MAX_ENVELOPE_TEXT = 65_536;
const MAX_PENDING_STEP_BUCKETS = 32;
const MAX_PENDING_STEP_BYTES = 131_072;
const PENDING_STEP_TTL_MS = 120_000;
const MAX_ACTIVE_EXECUTIONS = 64;
const ACTIVE_EXECUTION_TTL_MS = 30 * 60_000;
const SYNTHETIC_SOURCES = new Set(['subagent', 'automation', 'system', 'compaction', 'plugin']);

function obj(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function payloadOf(e: any): Record<string, any> {
  return obj(e?.data) ? e.data : obj(e?.properties) ? e.properties : obj(e) ? e : {};
}

function hasParentRef(holder: any): boolean {
  for (const h of [holder, holder?.data, holder?.properties, holder?.session]) {
    if (!obj(h)) continue;
    for (const k of ['parentID', 'parentId', 'parent_id']) {
      if (typeof h[k] === 'string' && h[k].trim().length > 0) return true;
    }
  }
  return false;
}

/**
 * Extract human prompt text from V2.4.3 PromptInput.Prompt ({ text, files?, ... }),
 * plain strings, or text part arrays while skipping any synthetic/non-text parts.
 */
function extractPromptText(prompt: unknown): { text: string; allSynthetic: boolean; truncated: boolean } {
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
  if (!Array.isArray(prompt)) return { text: '', allSynthetic: false, truncated: false };
  const parts: string[] = [];
  let chars = 0;
  let sawAnyText = false;
  let sawNonSynthetic = false;
  let truncated = false;
  for (const item of prompt) {
    if (chars >= MAX_ENVELOPE_TEXT) { truncated = true; break; }
    if (typeof item === 'string') {
      if (item.length > MAX_ENVELOPE_TEXT - chars) truncated = true;
      const s = item.slice(0, MAX_ENVELOPE_TEXT - chars);
      parts.push(s);
      chars += s.length;
      sawAnyText = true;
      sawNonSynthetic = true;
    } else if (obj(item) && typeof item.text === 'string' && (item.type === undefined || item.type === 'text')) {
      sawAnyText = true;
      if (item.synthetic === true) continue;
      sawNonSynthetic = true;
      if (item.text.length > MAX_ENVELOPE_TEXT - chars) truncated = true;
      const s = item.text.slice(0, MAX_ENVELOPE_TEXT - chars);
      parts.push(s);
      chars += s.length;
    }
  }
  return { text: parts.join('\n'), allSynthetic: sawAnyText && !sawNonSynthetic, truncated };
}

const MAX_CAPTURED_TOOL_CHARS = 8192;
const TOOL_HEAD_CHARS = 2048;
const TOOL_OMIT_MARKER = '\n...[omitted]...\n';
const TOOL_TAIL_CHARS = MAX_CAPTURED_TOOL_CHARS - TOOL_HEAD_CHARS - TOOL_OMIT_MARKER.length;
const MAX_FULL_VERIFY_SCAN_CHARS = 262_144;
const MIDDLE_PASSING_LINE_RE = /^\s*(?:✔|✓|ok\s+\d+\s+-|PASS\s)/;
const MIDDLE_HARD_ABORT_RE = /\b(?:Bail out!|bailing out|FATAL ERROR|UNHANDLED)\b/i;
const MIDDLE_HIDDEN_FAILURE_RE =
  /\b(?:Bail out!|bailing out|AssertionError|UNHANDLED|FATAL ERROR|aborted|timed out|timeout|SIGKILL|SIGTERM|interrupted)\b|^\s*(?:not ok\s+\d+|✖|FAIL\s|FAILED\b|(?:ℹ\s*)?(?:fail|failed)\s+[1-9]\d*\b|[1-9]\d*\s+fail(?:ed|ing)?\b)/i;

function hasHiddenMiddleFailure(middle: string): boolean {
  if (!middle) return false;
  for (const line of middle.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (MIDDLE_HARD_ABORT_RE.test(line)) return true;
    if (MIDDLE_PASSING_LINE_RE.test(line)) continue;
    if (MIDDLE_HIDDEN_FAILURE_RE.test(line)) return true;
  }
  return false;
}

function compactToolPayload(raw: string, overflowedCap: boolean): { text: string; truncated: boolean } {
  if (!overflowedCap && raw.length <= MAX_CAPTURED_TOOL_CHARS) {
    return { text: raw, truncated: false };
  }
  const head = raw.slice(0, TOOL_HEAD_CHARS);
  const tail = raw.slice(Math.max(TOOL_HEAD_CHARS, raw.length - TOOL_TAIL_CHARS));
  const middle = raw.slice(TOOL_HEAD_CHARS, Math.max(TOOL_HEAD_CHARS, raw.length - TOOL_TAIL_CHARS));
  const hiddenFailure = overflowedCap || hasHiddenMiddleFailure(middle);
  return { text: `${head}${TOOL_OMIT_MARKER}${tail}`, truncated: hiddenFailure };
}

function extractToolText(content: unknown, error: unknown): { text: string; truncated: boolean } {
  const prefixParts: string[] = [];
  let truncated = false;
  if (obj(error) && typeof error.message === 'string') {
    if (error.message.length > 512) truncated = true;
    prefixParts.push(`error: ${error.message.slice(0, 512)}`);
  }
  let raw = '';
  let overflowedCap = false;
  if (typeof content === 'string') {
    overflowedCap = content.length > MAX_FULL_VERIFY_SCAN_CHARS;
    raw = overflowedCap ? content.slice(0, MAX_FULL_VERIFY_SCAN_CHARS) : content;
  } else if (Array.isArray(content)) {
    const chunks: string[] = [];
    let chars = 0;
    if (content.length > 64) overflowedCap = true;
    for (const p of content.slice(0, 64)) {
      if (chars >= MAX_FULL_VERIFY_SCAN_CHARS) { overflowedCap = true; break; }
      if (obj(p) && p.type === 'text' && typeof p.text === 'string') {
        const avail = MAX_FULL_VERIFY_SCAN_CHARS - chars;
        if (p.text.length > avail) overflowedCap = true;
        const s = p.text.slice(0, avail);
        chunks.push(s);
        chars += s.length;
      }
    }
    raw = chunks.join('\n');
  }
  if (raw) {
    const compacted = compactToolPayload(raw, overflowedCap);
    prefixParts.push(compacted.text);
    if (compacted.truncated) truncated = true;
  }
  return { text: prefixParts.join('\n').trim(), truncated };
}

export function createTameCapture(opts: TameCaptureOptions) {
  const maxItems = Math.max(4, Math.min(1024, opts.maxQueueItems ?? 128));
  const maxBytes = Math.max(4096, Math.min(4_194_304, opts.maxQueueBytes ?? 524_288));
  const stagedPrompts = new Map<string, StagedPrompt>();
  const stagedTools = new Map<string, StagedToolCall>();
  const seenEventIds = new Set<string>();
  // Bind step.ended snapshots strictly to `${sessionID}:${assistantMessageID}` so stale snapshots never bleed across steps.
  const revisionByMessage = new Map<string, string>();
  const lastSeqBySession = new Map<string, number>();
  // K02: Fence moved-out sessions so late pre-move events cannot resurrect deleted session records.
  const movedOutFence = new Map<string, { movedAt: number; movedSeq?: bigint }>();
  // K03 + N04: Bounded execution & step correlation (bounded Map with stale sweep) so tool.success -> step.ended
  // attaches the matching snapshot and aborted assistant-text is discarded while completed tool evidence survives.
  const activeExecution = new Map<string, number>();
  const pendingStepEnvelopes = new Map<string, { sessionID: string; envelopes: CaptureEnvelope[]; bytes: number; stagedAt: number }>();
  const pendingExecAssistant = new Map<string, { envelopes: CaptureEnvelope[]; bytes: number; stagedAt: number }>();
  let pendingStageBytes = 0;
  const queue: QueueItem[] = [];
  let queueBytes = 0;
  let droppedCount = 0;
  let gapCount = 0;
  let draining = false;
  let drainPromise: Promise<void> | null = null;
  let disposed = false;
  let capEventStream = false;
  let capPromptHook = false;

  const rememberEventId = (id: string): boolean => {
    if (seenEventIds.has(id)) return false;
    seenEventIds.add(id);
    if (seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      seenEventIds.delete(seenEventIds.values().next().value as string);
    }
    return true;
  };

  const trackSequence = (sid: string, e: any): string | undefined => {
    const seq = e?.durable?.seq;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined;
    const prev = lastSeqBySession.get(sid);
    // durable.seq advances for ALL session events (including unsubscribed types), so only
    // non-monotonic regression flags a stream reset/gap; monotonic forward jumps are normal.
    if (prev !== undefined && seq < prev) {
      gapCount += 1;
    }
    if (prev === undefined || seq > prev) {
      lastSeqBySession.delete(sid);
      if (lastSeqBySession.size >= 256) lastSeqBySession.delete(lastSeqBySession.keys().next().value as string);
      lastSeqBySession.set(sid, seq);
    }
    return String(seq);
  };

  const attachSnapshot = (env: CaptureEnvelope, snapshot: string | undefined): CaptureEnvelope => {
    if (!snapshot) return env;
    return {
      ...env,
      sourceRevision: snapshot,
      evidenceRefs: env.evidenceRefs.map((r) => ({ ...r, sourceRevision: snapshot })),
    };
  };

  const clearSessionStagedSteps = (sid: string, mode: 'discard-all' | 'flush-all' | 'flush-tools-only'): void => {
    for (const [k, bucket] of [...pendingStepEnvelopes.entries()]) {
      if (bucket.sessionID !== sid) continue;
      pendingStepEnvelopes.delete(k);
      pendingStageBytes = Math.max(0, pendingStageBytes - bucket.bytes);
      if (mode === 'discard-all') continue;
      const snap = revisionByMessage.get(k);
      for (const env of bucket.envelopes) {
        if (mode === 'flush-tools-only' && env.kind !== 'tool-evidence') continue;
        const withSnap = attachSnapshot(env, snap);
        const flushed =
          mode === 'flush-all' && withSnap.kind === 'assistant-text'
            ? { ...withSnap, executionOutcome: 'succeeded' as const }
            : withSnap;
        enqueue(flushed, flushed.kind === 'tool-evidence' ? 1 : 2);
      }
    }
    const execBucket = pendingExecAssistant.get(sid);
    if (execBucket) {
      pendingExecAssistant.delete(sid);
      pendingStageBytes = Math.max(0, pendingStageBytes - execBucket.bytes);
      if (mode === 'flush-all') {
        for (const env of execBucket.envelopes) {
          enqueue(
            env.kind === 'assistant-text' ? { ...env, executionOutcome: 'succeeded' as const } : env,
            2,
          );
        }
      }
    }
  };

  // N03 + N04: Shared bounded staging sweep across BOTH pendingStepEnvelopes and pendingExecAssistant.
  // Preserves completed tool-evidence (without fabricating a snapshot) and counts every non-flushed
  // TTL/capacity-evicted envelope ONCE in droppedCount (never conflating with intentional execution.failed discard).
  const evictStepBucket = (key: string, bucket: { envelopes: CaptureEnvelope[]; bytes: number }): void => {
    pendingStepEnvelopes.delete(key);
    pendingStageBytes = Math.max(0, pendingStageBytes - bucket.bytes);
    for (const item of bucket.envelopes) {
      if (item.kind === 'tool-evidence') {
        enqueue(item, 1);
      } else {
        droppedCount += 1;
      }
    }
  };

  const evictExecBucket = (sid: string, bucket: { envelopes: CaptureEnvelope[]; bytes: number }): void => {
    pendingExecAssistant.delete(sid);
    pendingStageBytes = Math.max(0, pendingStageBytes - bucket.bytes);
    droppedCount += bucket.envelopes.length;
  };

  const sweepStagingBuckets = (now: number, incomingBytes: number): boolean => {
    // 1. TTL sweep across BOTH step and exec-assistant staging maps.
    for (const [k, b] of [...pendingStepEnvelopes.entries()]) {
      if (now - b.stagedAt > PENDING_STEP_TTL_MS) {
        evictStepBucket(k, b);
      }
    }
    for (const [sid, b] of [...pendingExecAssistant.entries()]) {
      if (now - b.stagedAt > PENDING_STEP_TTL_MS) {
        evictExecBucket(sid, b);
      }
    }
    // 2. Hard pre-check: reject single oversized envelope without evicting healthy smaller buckets.
    if (incomingBytes > MAX_PENDING_STEP_BYTES) {
      return false;
    }
    // 3. Enforce shared bucket count and total byte ceiling across both staging maps.
    while (
      pendingStepEnvelopes.size + pendingExecAssistant.size >= MAX_PENDING_STEP_BUCKETS ||
      pendingStageBytes + incomingBytes > MAX_PENDING_STEP_BYTES
    ) {
      const oldestStepEntry = pendingStepEnvelopes.entries().next().value as
        | [string, { sessionID: string; envelopes: CaptureEnvelope[]; bytes: number; stagedAt: number }]
        | undefined;
      const oldestExecEntry = pendingExecAssistant.entries().next().value as
        | [string, { envelopes: CaptureEnvelope[]; bytes: number; stagedAt: number }]
        | undefined;
      if (!oldestStepEntry && !oldestExecEntry) break;
      if (oldestStepEntry && (!oldestExecEntry || oldestStepEntry[1].stagedAt <= oldestExecEntry[1].stagedAt)) {
        evictStepBucket(oldestStepEntry[0], oldestStepEntry[1]);
      } else if (oldestExecEntry) {
        evictExecBucket(oldestExecEntry[0], oldestExecEntry[1]);
      }
    }
    return pendingStageBytes + incomingBytes <= MAX_PENDING_STEP_BYTES;
  };

  const trackActiveExecution = (sid: string, now: number): void => {
    // Sweep stale active execution entries (> 30m without terminal event) and enforce hard session cap.
    for (const [oldSid, startedAt] of [...activeExecution.entries()]) {
      if (now - startedAt > ACTIVE_EXECUTION_TTL_MS) {
        activeExecution.delete(oldSid);
        for (const [k, b] of [...pendingStepEnvelopes.entries()]) {
          if (b.sessionID === oldSid) evictStepBucket(k, b);
        }
        const eb = pendingExecAssistant.get(oldSid);
        if (eb) evictExecBucket(oldSid, eb);
      }
    }
    activeExecution.delete(sid);
    while (activeExecution.size >= MAX_ACTIVE_EXECUTIONS) {
      const oldestSid = activeExecution.keys().next().value as string;
      activeExecution.delete(oldestSid);
      for (const [k, b] of [...pendingStepEnvelopes.entries()]) {
        if (b.sessionID === oldestSid) evictStepBucket(k, b);
      }
      const eb = pendingExecAssistant.get(oldestSid);
      if (eb) evictExecBucket(oldestSid, eb);
    }
    activeExecution.set(sid, now);
  };

  const stageStepEnvelope = (stepKey: string, sid: string, env: CaptureEnvelope, now: number): void => {
    const bytes = Buffer.byteLength(env.content ?? '', 'utf8') + 256;
    if (!sweepStagingBuckets(now, bytes)) {
      if (env.kind === 'tool-evidence') enqueue(env, 1);
      else droppedCount += 1;
      return;
    }
    const cur = pendingStepEnvelopes.get(stepKey) ?? { sessionID: sid, envelopes: [], bytes: 0, stagedAt: now };
    cur.envelopes.push(env);
    cur.bytes += bytes;
    pendingStepEnvelopes.delete(stepKey);
    pendingStepEnvelopes.set(stepKey, cur);
    pendingStageBytes += bytes;
  };

  const stageExecAssistant = (sid: string, env: CaptureEnvelope, now: number): void => {
    const bytes = Buffer.byteLength(env.content ?? '', 'utf8') + 256;
    if (!sweepStagingBuckets(now, bytes)) {
      droppedCount += 1;
      return;
    }
    const cur = pendingExecAssistant.get(sid) ?? { envelopes: [], bytes: 0, stagedAt: now };
    cur.envelopes.push(env);
    cur.bytes += bytes;
    pendingExecAssistant.delete(sid);
    pendingExecAssistant.set(sid, cur);
    pendingStageBytes += bytes;
  };

  const purgeSessionState = (sid: string): void => {
    activeExecution.delete(sid);
    clearSessionStagedSteps(sid, 'discard-all');
    for (const k of revisionByMessage.keys()) {
      if (k.startsWith(`${sid}:`)) revisionByMessage.delete(k);
    }
    lastSeqBySession.delete(sid);
    for (const k of stagedPrompts.keys()) {
      if (k.startsWith(`${sid}:`)) stagedPrompts.delete(k);
    }
    for (const k of stagedTools.keys()) {
      if (k.startsWith(`${sid}:`)) stagedTools.delete(k);
    }
    // Remove queued envelopes for the deleted session so they cannot re-insert after deletion.
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].envelope.sessionID === sid) {
        queueBytes = Math.max(0, queueBytes - queue[i].bytes);
        queue.splice(i, 1);
      }
    }
  };

  const enqueue = (envelope: CaptureEnvelope, priority: number): void => {
    if (disposed) return;
    const bytes = Buffer.byteLength(envelope.content ?? '', 'utf8') + 256;
    while ((queue.length >= maxItems || queueBytes + bytes > maxBytes) && queue.length > 0) {
      let dropIdx = 0;
      for (let i = 1; i < queue.length; i++) {
        if (queue[i].priority < queue[dropIdx].priority) dropIdx = i;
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

  const scheduleDrain = (): void => {
    if (draining || disposed) return;
    draining = true;
    drainPromise = (async () => {
      try {
        while (queue.length > 0 && !disposed) {
          const item = queue.shift()!;
          queueBytes = Math.max(0, queueBytes - item.bytes);
          try {
            await opts.onEnvelope(item.envelope);
          } catch {
            // Never crash event stream on single envelope failure.
          }
        }
      } finally {
        draining = false;
      }
    })();
  };

  const isSessionAllowed = async (sid: string, event: any): Promise<boolean> => {
    if (!sid) return false;
    if (sid.startsWith('ses_aut_')) {
      return opts.includeAutomations === true;
    }
    if (opts.includeSubagents !== true) {
      if (hasParentRef(event)) return false;
      if (typeof opts.isChildSession === 'function') {
        try {
          if (await opts.isChildSession(sid, event)) return false;
        } catch {
          return false;
        }
      }
    }
    return true;
  };

  const LIFECYCLE_EVENT_TYPES = new Set([
    'session.deleted',
    'session.forked',
    'session.moved',
    'session.revert.committed',
    'session.execution.failed',
    'session.execution.interrupted',
    'session.agent.selected',
    'session.permissions',
  ]);

  const handleLifecycleEvent = async (
    type: string,
    e: any,
    p: Record<string, any>,
    sid: string,
    observedAt: number,
    sourceTime: number | undefined,
    eventID: string | undefined,
  ): Promise<void> => {
    if (eventID && !rememberEventId(eventID)) return;
    const movedFromDirectory = typeof e.location?.directory === 'string' ? e.location.directory : undefined;
    const movedToDirectory = typeof p.location?.directory === 'string' ? p.location.directory : undefined;
    const isSameDirMove =
      type === 'session.moved' &&
      Boolean(movedFromDirectory && movedToDirectory && movedFromDirectory === movedToDirectory);
    const seqVal =
      typeof e?.durable?.seq === 'number' && Number.isSafeInteger(e.durable.seq) && e.durable.seq >= 0
        ? String(e.durable.seq)
        : undefined;
    if (type === 'session.deleted' || (type === 'session.moved' && !isSameDirMove)) {
      purgeSessionState(sid);
      if (drainPromise) await drainPromise;
    } else if (type === 'session.execution.failed' || type === 'session.execution.interrupted') {
      // K03: Discard uncompleted assistant claims from aborted execution, while flushing genuinely completed tool evidence!
      activeExecution.delete(sid);
      clearSessionStagedSteps(sid, 'flush-tools-only');
    }
    if (opts.onLifecycle) {
      await opts.onLifecycle({
        type: type as TameLifecycleEvent['type'],
        sessionID: sid,
        ...(typeof p.parentID === 'string' ? { parentID: p.parentID } : {}),
        ...(typeof p.to === 'string' ? { revertTo: p.to } : {}),
        ...(movedFromDirectory ? { movedFromDirectory } : {}),
        ...(movedToDirectory ? { movedToDirectory } : {}),
        ...(typeof p.agent === 'string' ? { agent: p.agent } : {}),
        ...(sourceTime !== undefined ? { sourceTime } : {}),
        ...(seqVal !== undefined ? { sequence: seqVal } : {}),
        observedAt,
      });
    }
  };

  const handleExecutionEvent = (type: string, sid: string, observedAt: number): boolean => {
    if (type === 'session.execution.started') {
      // Flush any orphaned prior-execution tool evidence before tracking the new bounded execution.
      clearSessionStagedSteps(sid, 'flush-tools-only');
      trackActiveExecution(sid, observedAt);
      return true;
    }
    if (type === 'session.execution.succeeded') {
      activeExecution.delete(sid);
      clearSessionStagedSteps(sid, 'flush-all');
      return true;
    }
    return false;
  };

  // K02: Reject late pre-move events for sessions that have left this namespace.
  const isFencedLateEvent = (sid: string, e: any, sourceTime: number | undefined): boolean => {
    const fence = movedOutFence.get(sid);
    if (!fence) return false;
    const evSeq =
      typeof e?.durable?.seq === 'number' && Number.isSafeInteger(e.durable.seq) && e.durable.seq >= 0
        ? BigInt(e.durable.seq)
        : undefined;
    const isOlderBySeq = fence.movedSeq !== undefined && evSeq !== undefined && evSeq <= fence.movedSeq;
    const isOlderByTime = sourceTime !== undefined && sourceTime <= fence.movedAt;
    return isOlderBySeq || isOlderByTime || (evSeq === undefined && sourceTime === undefined);
  };

  const handleStepEvent = (p: Record<string, any>, sid: string, observedAt: number): void => {
    const stepMsgID = typeof p.assistantMessageID === 'string' ? p.assistantMessageID : '';
    const snap = typeof p.snapshot === 'string' && p.snapshot ? p.snapshot : undefined;
    if (!stepMsgID) return;
    const revKey = `${sid}:${stepMsgID}`;
    if (snap) {
      revisionByMessage.delete(revKey);
      if (revisionByMessage.size >= 256) revisionByMessage.delete(revisionByMessage.keys().next().value as string);
      revisionByMessage.set(revKey, snap);
    }
    // K03: Correlate any staged envelopes from this exact (sessionID, assistantMessageID) with this step's snapshot.
    const pending = pendingStepEnvelopes.get(revKey);
    if (!pending) return;
    pendingStepEnvelopes.delete(revKey);
    pendingStageBytes = Math.max(0, pendingStageBytes - pending.bytes);
    for (const env of pending.envelopes) {
      const correlated = attachSnapshot(env, snap);
      if (correlated.kind === 'tool-evidence') {
        enqueue(correlated, 1);
      } else if (activeExecution.has(sid)) {
        stageExecAssistant(sid, correlated, observedAt);
      } else {
        enqueue(correlated, 2);
      }
    }
  };

  const handleToolCalledEvent = (p: Record<string, any>, sid: string, observedAt: number): void => {
    const callID = typeof p.id === 'string' ? p.id : '';
    const toolName = typeof p.name === 'string' ? p.name : '';
    const command = obj(p.input) && typeof p.input.command === 'string' ? p.input.command.slice(0, 512) : undefined;
    if (!callID || !toolName) return;
    const key = `${sid}:${callID}`;
    const prev = stagedTools.get(key);
    stagedTools.delete(key);
    if (stagedTools.size >= MAX_STAGED_TOOLS) {
      stagedTools.delete(stagedTools.keys().next().value as string);
    }
    // Preserve exitCode/command if synchronous tool.execute.after arrived before the async event stream.
    stagedTools.set(key, {
      toolName,
      command: command ?? prev?.command,
      exitCode: prev?.exitCode,
      stagedAt: observedAt,
    });
  };

  const handlePromptEvent = async (
    p: Record<string, any>,
    sid: string,
    observedAt: number,
    sequence: string | undefined,
    eventID: string | undefined,
    sourceTime: number | undefined,
  ): Promise<void> => {
    const inboxID = typeof p.inboxID === 'string' ? p.inboxID : '';
    if (!inboxID) return;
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
      } catch {
        // Bounded best-effort fallback.
      }
    }
    if (!staged) return;
    enqueue(
      {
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
      },
      3,
    );
  };

  const handleAssistantEvent = (
    p: Record<string, any>,
    sid: string,
    observedAt: number,
    sequence: string | undefined,
    eventID: string | undefined,
    sourceTime: number | undefined,
  ): void => {
    if (typeof p.text !== 'string' || !p.text.trim()) return;
    const msgID = typeof p.assistantMessageID === 'string' ? p.assistantMessageID : undefined;
    const ordinal = typeof p.ordinal === 'number' && Number.isInteger(p.ordinal) ? p.ordinal : 0;
    const stepKey = msgID ? `${sid}:${msgID}` : undefined;
    const msgRev = stepKey ? revisionByMessage.get(stepKey) : undefined;
    const env: CaptureEnvelope = {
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
      evidenceRefs: [{ namespace: opts.namespace, sessionID: sid, messageID: msgID, partOrdinal: ordinal, eventID, ...(msgRev ? { sourceRevision: msgRev } : {}) }],
    };
    if (activeExecution.has(sid)) {
      if (stepKey && !msgRev) stageStepEnvelope(stepKey, sid, env, observedAt);
      else stageExecAssistant(sid, env, observedAt);
    } else {
      enqueue(env, 2);
    }
  };

  const handleToolEvent = (
    p: Record<string, any>,
    type: string,
    sid: string,
    observedAt: number,
    sequence: string | undefined,
    eventID: string | undefined,
    sourceTime: number | undefined,
  ): void => {
    const msgID = typeof p.assistantMessageID === 'string' ? p.assistantMessageID : undefined;
    const callID = typeof p.id === 'string' ? p.id : undefined;
    const toolMeta = callID ? stagedTools.get(`${sid}:${callID}`) : undefined;
    if (callID) stagedTools.delete(`${sid}:${callID}`);
    const extractedTool = extractToolText(p.content, p.error);
    if (!extractedTool.text) return;
    const status: 'completed' | 'error' = type === 'session.tool.failed' ? 'error' : 'completed';
    const exitCode = toolMeta?.exitCode ?? (typeof p.metadata?.exitCode === 'number' ? p.metadata.exitCode : typeof p.metadata?.exit === 'number' ? p.metadata.exit : undefined);
    // OpenCode V2 `session.tool.success` sets `executed: false` for local host-executed tools
    // (it means "not providerExecuted"), so treat completed durable tool.success events as executed
    // unless explicitly marked dryRun/simulated; for tool.failed require provider-executed or real exitCode.
    const isSimulated = p.dryRun === true || p.simulated === true;
    const executed = isSimulated
      ? false
      : status === 'completed'
        ? true
        : p.executed === true || typeof exitCode === 'number';
    const stepKey = msgID ? `${sid}:${msgID}` : undefined;
    const msgRev = stepKey ? revisionByMessage.get(stepKey) : undefined;
    const hostTruncated =
      p.metadata?.truncated === true ||
      (typeof p.metadata?.fullOutputPath === 'string' && p.metadata.fullOutputPath.length > 0) ||
      (typeof p.metadata?.outputPath === 'string' && p.metadata.outputPath.length > 0);
    const env: CaptureEnvelope = {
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
      outputTruncated: extractedTool.truncated || hostTruncated,
      toolStatus: status,
      observedAt,
      sourceTime,
      content: extractedTool.text,
      sourceRevision: msgRev,
      evidenceRefs: [{ namespace: opts.namespace, sessionID: sid, messageID: msgID, callID, eventID, ...(msgRev ? { sourceRevision: msgRev } : {}) }],
    };
    if (activeExecution.has(sid) && stepKey && !msgRev) {
      stageStepEnvelope(stepKey, sid, env, observedAt);
    } else {
      enqueue(env, 1);
    }
  };

  return {
    stagePrompt(input: { sessionID: string; messageID: string; text?: string; prompt?: unknown; synthetic?: boolean; metadata?: Record<string, unknown> }): void {
      if (disposed || !input.sessionID || !input.messageID) return;
      if (input.sessionID.startsWith('ses_aut_') && opts.includeAutomations !== true) return;
      const extracted = typeof input.text === 'string'
        ? { text: input.text.slice(0, MAX_ENVELOPE_TEXT), allSynthetic: false, truncated: input.text.length > MAX_ENVELOPE_TEXT }
        : extractPromptText(input.prompt);
      if (!extracted.text.trim()) return;
      const metaSrc = typeof input.metadata?.source === 'string' ? input.metadata.source.toLowerCase() : '';
      const synthetic = Boolean(
        input.synthetic === true ||
        extracted.allSynthetic ||
        input.metadata?.synthetic === true ||
        SYNTHETIC_SOURCES.has(metaSrc),
      );
      const key = `${input.sessionID}:${input.messageID}`;
      stagedPrompts.delete(key);
      if (stagedPrompts.size >= MAX_STAGED_PROMPTS) {
        stagedPrompts.delete(stagedPrompts.keys().next().value as string);
      }
      stagedPrompts.set(key, { text: extracted.text, synthetic, truncated: extracted.truncated, stagedAt: Date.now() });
    },

    /** Correlate exact shell toolName, command, and exitCode from tool.execute.after. */
    observeToolAfter(input: { sessionID: string; callID: string; toolName: string; command?: string; exitCode?: number }): void {
      if (disposed || !input.sessionID || !input.callID || !input.toolName) return;
      const key = `${input.sessionID}:${input.callID}`;
      const prev = stagedTools.get(key);
      stagedTools.delete(key);
      if (stagedTools.size >= MAX_STAGED_TOOLS) {
        stagedTools.delete(stagedTools.keys().next().value as string);
      }
      stagedTools.set(key, {
        toolName: input.toolName,
        command: input.command ?? prev?.command,
        exitCode: input.exitCode ?? prev?.exitCode,
        stagedAt: Date.now(),
      });
    },

    forgetSession(sid: string): void {
      if (!sid) return;
      purgeSessionState(sid);
    },

    async handleEvent(e: any): Promise<void> {
      if (disposed || !obj(e)) return;
      const type = typeof e.type === 'string' ? e.type : '';
      if (!type || type.startsWith('session.reasoning.') || type.endsWith('.delta')) return;

      const p = payloadOf(e);
      const sid = typeof p.sessionID === 'string' ? p.sessionID : typeof e.sessionID === 'string' ? e.sessionID : '';
      if (!sid) return;

      const observedAt = Date.now();
      const sourceTime = typeof e.created === 'number' && Number.isFinite(e.created) ? e.created : undefined;
      const eventID = typeof e.id === 'string' && e.id ? e.id : undefined;

      if (LIFECYCLE_EVENT_TYPES.has(type)) {
        await handleLifecycleEvent(type, e, p, sid, observedAt, sourceTime, eventID);
        return;
      }
      if (handleExecutionEvent(type, sid, observedAt)) return;
      if (isFencedLateEvent(sid, e, sourceTime)) return;

      if (!(await isSessionAllowed(sid, e))) return;

      const dedupeId = eventID ?? `${type}:${sid}:${p.inboxID ?? p.assistantMessageID ?? ''}:${p.ordinal ?? p.id ?? ''}`;
      if (!rememberEventId(dedupeId)) return;

      const sequence = trackSequence(sid, e);

      if (type === 'session.step.ended') {
        handleStepEvent(p, sid, observedAt);
        return;
      }

      if (type === 'session.tool.called') {
        handleToolCalledEvent(p, sid, observedAt);
        return;
      }

      if (type === 'session.inbox.delivered') {
        await handlePromptEvent(p, sid, observedAt, sequence, eventID, sourceTime);
        return;
      }

      if (type === 'session.text.ended') {
        handleAssistantEvent(p, sid, observedAt, sequence, eventID, sourceTime);
        return;
      }

      if (type === 'session.tool.success' || type === 'session.tool.failed') {
        handleToolEvent(p, type, sid, observedAt, sequence, eventID, sourceTime);
      }
    },

    async flush(): Promise<void> {
      if (drainPromise) await drainPromise;
    },

    markSessionMovedOut(sessionID: string, movedAt: number, sequence?: string): void {
      if (!sessionID) return;
      const movedSeq = sequence && /^\d+$/.test(sequence) ? BigInt(sequence) : undefined;
      movedOutFence.delete(sessionID);
      if (movedOutFence.size >= 256) movedOutFence.delete(movedOutFence.keys().next().value as string);
      movedOutFence.set(sessionID, { movedAt, movedSeq });
      purgeSessionState(sessionID);
    },

    clearSessionMovedOut(sessionID: string): void {
      movedOutFence.delete(sessionID);
    },

    dispose(): void {
      disposed = true;
      queue.length = 0;
      queueBytes = 0;
      stagedPrompts.clear();
      stagedTools.clear();
      seenEventIds.clear();
      revisionByMessage.clear();
      lastSeqBySession.clear();
      movedOutFence.clear();
      activeExecution.clear();
      pendingStepEnvelopes.clear();
      pendingExecAssistant.clear();
      pendingStageBytes = 0;
    },

    stats(): {
      queued: number;
      queueBytes: number;
      droppedCount: number;
      gapCount: number;
      activeExecutions: number;
      stagedBuckets: number;
      stagedBytes: number;
    } {
      return {
        queued: queue.length,
        queueBytes,
        droppedCount,
        gapCount,
        activeExecutions: activeExecution.size,
        stagedBuckets: pendingStepEnvelopes.size + pendingExecAssistant.size,
        stagedBytes: pendingStageBytes,
      };
    },

    setCapabilities(next: { eventStream?: boolean; promptHook?: boolean }): void {
      if (typeof next.eventStream === 'boolean') capEventStream = next.eventStream;
      if (typeof next.promptHook === 'boolean') capPromptHook = next.promptHook;
    },

    capabilities(): TameCapabilities {
      return {
        eventStream: capEventStream,
        promptHook: capPromptHook,
        contextFallback: typeof opts.resolveMessageFallback === 'function',
        fullHistoryApi: false,
      };
    },
  };
}

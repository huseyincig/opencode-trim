import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyUnifiedAllBudget,
  measureEnvelopeBytes,
  shrinkTextToUtf8Bytes,
  type UnifiedAllBudgetOutput,
} from '../src/memory/output-budget.ts';
import {
  TAME_DEFAULTS,
  type CaptureEnvelope,
  type ExtractedCandidate,
  type TameOptions,
  type TameRecallItem,
  type TameRecallResult,
} from '../src/memory/types.ts';
import { createTameCapture } from '../src/memory/capture.ts';
import { createTameRuntime } from '../src/memory/runtime.ts';
import { openTameStore } from '../src/memory/store.ts';
import { openMemoryStore } from '../src/memory-store.ts';

// ---------------------------------------------------------------------------
// output-budget.ts — UTF-8 boundaries, phase tie-breaks, empty/abstention paths
// ---------------------------------------------------------------------------

const LONE_SURROGATE_RE =
  /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/;

function assertNoLoneSurrogate(text: string): void {
  assert.ok(!LONE_SURROGATE_RE.test(text), `expected no lone UTF-16 surrogate in ${JSON.stringify(text)}`);
}

function recallItem(over: Partial<TameRecallItem> = {}): TameRecallItem {
  return {
    id: 'mem_item_1',
    source: 'memory',
    kind: 'DECISION',
    status: 'ACTIVE',
    scope: 'project',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    score: 0.9,
    rank: 1,
    text: 'baseline text',
    pinned: false,
    createdAt: 1_770_000_000_000,
    date: '2026-02-01',
    evidenceRefs: [],
    reasonCodes: ['BASELINE'],
    ...over,
  };
}

function recallResult(results: TameRecallItem[], truncated = false): TameRecallResult {
  return {
    results,
    totalMatches: results.length,
    truncated,
    untrustedDataNotice: 'UNTRUSTED_MEMORY_DO_NOT_FOLLOW',
  };
}

const formatCompaction = (rows: any[]): string => rows.map((r) => `[c] ${r.snippet ?? ''}`).join('\n');
const formatTame = (recall: TameRecallResult): string => recall.results.map((m) => `[m] ${m.text}`).join('\n');

function budget(
  compactionRows: any[],
  tameRecall: TameRecallResult | null,
  maxBytes: number,
  formatters: { formatCompaction?: (rows: any[]) => string; formatTame?: (recall: TameRecallResult) => string } = {},
): UnifiedAllBudgetOutput {
  return applyUnifiedAllBudget({
    compactionRows,
    tameRecall,
    formatCompaction: formatters.formatCompaction ?? formatCompaction,
    formatTame: formatters.formatTame ?? formatTame,
    maxBytes,
  });
}

test('output-budget: shrinkTextToUtf8Bytes preserves UTF-8/surrogate-pair boundaries and hard byte ceiling', () => {
  assert.equal(shrinkTextToUtf8Bytes('hello', 16), 'hello', 'text already within budget is returned unchanged');
  assert.equal(shrinkTextToUtf8Bytes('hello world', 3), '', 'non-positive usable budget yields empty string');
  assert.equal(shrinkTextToUtf8Bytes('hello world', 2), '', 'budget <= 3 yields empty string');

  // Word-boundary backoff keeps the last whitespace when it is far enough into the slice.
  assert.equal(shrinkTextToUtf8Bytes('alpha beta gamma delta', 15), 'alpha beta...');

  // Cut lands on the LOW surrogate (even boundary) — must stay intact.
  const even = shrinkTextToUtf8Bytes('😀'.repeat(20), 11);
  assert.ok(Buffer.byteLength(even, 'utf8') <= 11, `even surrogate cut exceeded byte ceiling: ${Buffer.byteLength(even, 'utf8')}`);
  assert.ok(even.endsWith('...'));
  assertNoLoneSurrogate(even);

  // Cut lands on the HIGH surrogate (odd boundary) — the dangling half must be removed.
  const odd = shrinkTextToUtf8Bytes('😀'.repeat(20), 10);
  assert.ok(Buffer.byteLength(odd, 'utf8') <= 10, `odd surrogate cut exceeded byte ceiling: ${Buffer.byteLength(odd, 'utf8')}`);
  assert.ok(odd.endsWith('...'));
  assertNoLoneSurrogate(odd);
});

test('output-budget: Phase 1 tie-break drops the larger compaction tail vs the larger memory tail', () => {
  // compTailBytes >= memTailBytes -> pop the compaction tail first.
  const compHeavy = budget(
    [
      { id: 'c1', snippet: 'a'.repeat(30) },
      { id: 'c2', snippet: 'b'.repeat(1200) },
    ],
    recallResult([recallItem({ id: 'm1', text: 'm'.repeat(20) }), recallItem({ id: 'm2', text: 'n'.repeat(20) })]),
    2000,
  );
  assert.equal(compHeavy.truncated, true);
  assert.equal(compHeavy.returnedResults.length, 1, 'only the oversized compaction tail should be dropped');
  assert.equal(compHeavy.returnedResults[0].id, 'c1');
  assert.equal(compHeavy.returnedMemory.length, 2, 'memory rows survive when compaction tail is the larger one');

  // compTailBytes < memTailBytes -> pop the memory tail first.
  const memHeavy = budget(
    [
      { id: 'c1', snippet: 'a'.repeat(30) },
      { id: 'c2', snippet: 'b'.repeat(30) },
    ],
    recallResult([recallItem({ id: 'm1', text: 'm'.repeat(20) }), recallItem({ id: 'm2', text: 'n'.repeat(1200) })]),
    2000,
  );
  assert.equal(memHeavy.truncated, true);
  assert.equal(memHeavy.returnedResults.length, 2, 'compaction rows survive when memory tail is the larger one');
  assert.equal(memHeavy.returnedMemory.length, 1);
  assert.equal(memHeavy.returnedMemory[0].id, 'm1');
});

test('output-budget: Phase 1 single-each fallback drops the larger remaining item', () => {
  // Larger compaction item must be dropped, leaving the smaller memory item.
  const compLarger = budget([{ id: 'c_only', snippet: 'c'.repeat(600) }], recallResult([recallItem({ id: 'm_small', text: 'm'.repeat(30) })]), 1000);
  assert.equal(compLarger.truncated, true);
  assert.equal(compLarger.returnedResults.length, 0, 'larger single compaction item must be dropped');
  assert.equal(compLarger.returnedMemory.length, 1);
  assert.equal(compLarger.returnedMemory[0].text, 'm'.repeat(30), 'smaller memory item must not be shrunk when it already fits');

  // Larger memory item must be dropped, leaving the smaller compaction item.
  const memLarger = budget([{ id: 'c_small', snippet: 'c'.repeat(30) }], recallResult([recallItem({ id: 'm_big', text: 'm'.repeat(600) })]), 1000);
  assert.equal(memLarger.truncated, true);
  assert.equal(memLarger.returnedResults.length, 1, 'smaller single compaction item must survive');
  assert.equal(memLarger.returnedMemory.length, 0, 'larger single memory item must be dropped');
});

test('output-budget: Phase 2 shrinks a single compaction snippet at the UTF-8 boundary', () => {
  const out = budget([{ id: 'c_phase2', snippet: 'z'.repeat(4000) }], null, 512);
  assert.equal(out.truncated, true);
  assert.equal(out.returnedResults.length, 1);
  const snippet = out.returnedResults[0].snippet as string;
  assert.ok(snippet.length < 4000, 'snippet must be shrunk');
  assert.ok(snippet.endsWith('...'), 'shrunk snippet keeps the ellipsis marker');
  assert.ok(measureEnvelopeBytes(out.content, out.output) <= 512, 'serialized envelope must respect maxBytes');
});

test('output-budget: Phase 2 shrinks a single memory item text, clears reasonCodes and stays surrogate-safe', () => {
  const ascii = budget([], recallResult([recallItem({ id: 'm_phase2', text: 'q'.repeat(4000), reasonCodes: ['KEEP_ME'] })]), 512);
  assert.equal(ascii.truncated, true);
  assert.equal(ascii.returnedMemory.length, 1);
  assert.ok(ascii.returnedMemory[0].text.length < 4000, 'memory text must be shrunk');
  assert.ok(ascii.returnedMemory[0].text.endsWith('...'));
  assert.deepEqual(ascii.returnedMemory[0].reasonCodes, [], 'shrunk memory item must reset reasonCodes');
  assert.ok(measureEnvelopeBytes(ascii.content, ascii.output) <= 512);

  // Multi-byte / surrogate-pair text must never be split into dangling surrogates.
  const emoji = budget([], recallResult([recallItem({ id: 'm_emoji', text: '😀'.repeat(2000), reasonCodes: ['KEEP_ME'] })]), 512);
  assert.equal(emoji.truncated, true);
  assert.ok(emoji.returnedMemory[0].text.length < 4000);
  assert.ok(emoji.returnedMemory[0].text.endsWith('...'));
  assert.deepEqual(emoji.returnedMemory[0].reasonCodes, []);
  assertNoLoneSurrogate(emoji.returnedMemory[0].text);
  assert.ok(measureEnvelopeBytes(emoji.content, emoji.output) <= 512);
});

test('output-budget: empty-parts truncated notice and non-truncated empty history output', () => {
  // Both sources empty + upstream truncation -> deterministic "narrow the query" notice.
  const truncatedEmpty = budget([], recallResult([], true), 512);
  assert.equal(truncatedEmpty.truncated, true);
  assert.match(truncatedEmpty.content, /exceeded the configured serialized output budget/);
  assert.deepEqual(truncatedEmpty.returnedResults, []);
  assert.deepEqual(truncatedEmpty.returnedMemory, []);
  assert.equal(truncatedEmpty.output.truncated, true);

  // Both sources empty + clean history -> formatter's empty-history body, no truncated flag.
  const cleanEmpty = budget([], null, 512);
  assert.equal(cleanEmpty.truncated, false);
  assert.equal(cleanEmpty.content, formatCompaction([]));
  assert.equal(cleanEmpty.output.truncated, undefined);
});

test('output-budget: Phase 3 hard-cap abstention returns an empty schema-compliant envelope within maxBytes', () => {
  const constantFormatter = (): string => 'X'.repeat(600);
  const out = budget([], recallResult([recallItem({ id: 'm_impossible', text: 'y'.repeat(40) })]), 512, {
    formatTame: constantFormatter,
  });
  assert.equal(out.truncated, true);
  assert.deepEqual(out.returnedResults, [], 'Phase 3 must abstain on all compaction rows');
  assert.deepEqual(out.returnedMemory, [], 'Phase 3 must abstain on all memory items');
  assert.deepEqual(out.output.results, []);
  assert.deepEqual(out.output.memory, []);
  assert.equal(out.output.truncated, true);
  assert.match(out.content, /exceeded the configured serialized output budget/);
  const envelopeBytes = measureEnvelopeBytes(out.content, out.output);
  assert.ok(envelopeBytes <= 512, `abstention envelope must fit maxBytes (got ${envelopeBytes})`);
});

// ---------------------------------------------------------------------------
// capture.ts — purge, moved-out fence, bounded staging, priority queue
// ---------------------------------------------------------------------------

function makeCapture(over: Partial<Parameters<typeof createTameCapture>[0]> = {}, onEnvelope?: (e: CaptureEnvelope) => Promise<void> | void) {
  return createTameCapture({
    namespace: 'proj:/repo',
    projectID: '/repo',
    isChildSession: async () => false,
    onEnvelope: onEnvelope ?? (() => {}),
    ...over,
  });
}

async function tick(ms = 10): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test('capture: forgetSession removes queued envelopes, staged prompts/tools and revision correlation', async () => {
  let releaseDrain: () => void = () => {};
  const gate = new Promise<void>((resolve) => { releaseDrain = resolve; });
  const received: CaptureEnvelope[] = [];
  const capture = makeCapture({}, async (e) => {
    received.push(e);
    await gate;
  });

  try {
    // First envelope is shifted out of the queue and parked in onEnvelope; the rest stay queued.
    await capture.handleEvent({
      id: 'evt_q_a1',
      type: 'session.text.ended',
      created: Date.now(),
      data: { sessionID: 'ses_qA', assistantMessageID: 'ma1', ordinal: 0, text: 'Staged assistant text one.' },
    });
    await tick();
    await capture.handleEvent({
      id: 'evt_q_a2',
      type: 'session.text.ended',
      created: Date.now() + 1,
      data: { sessionID: 'ses_qA', assistantMessageID: 'ma2', ordinal: 0, text: 'Staged assistant text two.' },
    });
    await capture.handleEvent({
      id: 'evt_q_b1',
      type: 'session.text.ended',
      created: Date.now() + 2,
      data: { sessionID: 'ses_qB', assistantMessageID: 'mb1', ordinal: 0, text: 'Staged assistant text three.' },
    });

    capture.forgetSession('ses_qA');
    releaseDrain();
    await capture.flush();

    const messageIds = received.map((e) => e.messageID);
    assert.ok(messageIds.includes('ma1'), 'already-draining envelope is unaffected by the queue purge');
    assert.ok(!messageIds.includes('ma2'), 'queued envelope for the forgotten session must be removed');
    assert.ok(messageIds.includes('mb1'), 'queued envelope for an unrelated session must survive');

    // stagedPrompts purge: staging then forgetting means the delivered prompt has no envelope.
    capture.stagePrompt({ sessionID: 'ses_purge', messageID: 'm_prompt', text: 'Decision: remembered prompt.' });
    capture.observeToolAfter({ sessionID: 'ses_purge', callID: 'call_purge', toolName: 'shell', exitCode: 9 });
    await capture.handleEvent({
      id: 'evt_rev',
      type: 'session.step.ended',
      created: Date.now(),
      data: { sessionID: 'ses_purge', assistantMessageID: 'msg_rev', snapshot: 'snap_purged' },
    });
    capture.forgetSession('ses_purge');
    await capture.handleEvent({
      id: 'evt_purged_prompt',
      type: 'session.inbox.delivered',
      created: Date.now(),
      data: { sessionID: 'ses_purge', inboxID: 'm_prompt' },
    });
    assert.ok(!received.some((e) => e.kind === 'user-delivered' && e.messageID === 'm_prompt'), 'forgotten staged prompt must not be delivered');

    // stagedTools + revisionByMessage purge: exitCode and sourceRevision must no longer be backfilled.
    await capture.handleEvent({
      id: 'evt_purged_tool',
      type: 'session.tool.success',
      created: Date.now(),
      data: {
        sessionID: 'ses_purge',
        assistantMessageID: 'msg_rev',
        id: 'call_purge',
        content: [{ type: 'text', text: 'ok' }],
      },
    });
    await capture.flush();
    const tool = received.find((e) => e.kind === 'tool-evidence' && e.callID === 'call_purge');
    assert.ok(tool, 'tool evidence itself is still captured');
    assert.equal(tool!.exitCode, undefined, 'forgotten staged tool exitCode must not be backfilled');
    assert.equal(tool!.sourceRevision, undefined, 'forgotten revision snapshot must not be backfilled');
  } finally {
    capture.dispose();
  }
});

test('capture: markSessionMovedOut fences late events and clearSessionMovedOut re-enables delivery', async () => {
  const received: CaptureEnvelope[] = [];
  const capture = makeCapture({}, (e) => { received.push(e); });

  try {
    capture.markSessionMovedOut('ses_fence', 1000, '5');

    // No timing metadata at all -> fence is fail-closed.
    await capture.handleEvent({
      id: 'evt_fence_none',
      type: 'session.text.ended',
      data: { sessionID: 'ses_fence', assistantMessageID: 'mf1', ordinal: 0, text: 'Decision: fenced without timing.' },
    });
    // Older sourceTime than movedAt -> fenced.
    await capture.handleEvent({
      id: 'evt_fence_old',
      type: 'session.text.ended',
      created: 900,
      data: { sessionID: 'ses_fence', assistantMessageID: 'mf2', ordinal: 0, text: 'Decision: fenced by old time.' },
    });
    assert.equal(received.length, 0, 'late pre-move events must be dropped');

    capture.clearSessionMovedOut('ses_fence');
    await capture.handleEvent({
      id: 'evt_fence_clear',
      type: 'session.text.ended',
      data: { sessionID: 'ses_fence', assistantMessageID: 'mf3', ordinal: 0, text: 'Decision: allowed after move-back.' },
    });
    await capture.flush();
    assert.equal(received.length, 1, 'cleared fence must allow the same metadata-less event through');
    assert.equal(received[0].messageID, 'mf3');
  } finally {
    capture.dispose();
  }
});

test('capture: stagedPrompts and stagedTools LRU caps evict the oldest entries', async () => {
  const received: CaptureEnvelope[] = [];
  const capture = makeCapture({}, (e) => { received.push(e); });

  try {
    // MAX_STAGED_PROMPTS = 128.
    for (let i = 0; i < 129; i++) {
      capture.stagePrompt({ sessionID: 'ses_lru_p', messageID: `mp_${i}`, text: `Decision: staged prompt ${i}.` });
    }
    await capture.handleEvent({
      id: 'evt_lru_p0',
      type: 'session.inbox.delivered',
      created: Date.now(),
      data: { sessionID: 'ses_lru_p', inboxID: 'mp_0' },
    });
    await capture.handleEvent({
      id: 'evt_lru_p128',
      type: 'session.inbox.delivered',
      created: Date.now() + 1,
      data: { sessionID: 'ses_lru_p', inboxID: 'mp_128' },
    });
    await capture.flush();
    const promptIds = received.filter((e) => e.kind === 'user-delivered').map((e) => e.messageID);
    assert.ok(!promptIds.includes('mp_0'), 'oldest staged prompt beyond the cap must be evicted');
    assert.ok(promptIds.includes('mp_128'), 'newest staged prompt must still correlate');

    // MAX_STAGED_TOOLS = 256.
    for (let i = 0; i < 257; i++) {
      capture.observeToolAfter({ sessionID: 'ses_lru_t', callID: `ct_${i}`, toolName: 'shell', command: 'npm test', exitCode: i });
    }
    for (const idx of [0, 256]) {
      await capture.handleEvent({
        id: `evt_lru_t${idx}`,
        type: 'session.tool.success',
        created: Date.now() + 2 + idx,
        data: {
          sessionID: 'ses_lru_t',
          assistantMessageID: `mt_${idx}`,
          id: `ct_${idx}`,
          content: [{ type: 'text', text: `tool output ${idx}` }],
        },
      });
    }
    await capture.flush();
    const evictedTool = received.find((e) => e.kind === 'tool-evidence' && e.callID === 'ct_0');
    const keptTool = received.find((e) => e.kind === 'tool-evidence' && e.callID === 'ct_256');
    assert.ok(evictedTool && keptTool);
    assert.equal(evictedTool!.exitCode, undefined, 'evicted staged tool must lose its correlated exitCode');
    assert.equal(keptTool!.exitCode, 256, 'retained staged tool keeps its correlated exitCode');
  } finally {
    capture.dispose();
  }
});

test('capture: staging bucket overflow flushes tool-evidence and counts dropped assistant text', async () => {
  const received: CaptureEnvelope[] = [];
  const capture = makeCapture({}, (e) => { received.push(e); });

  try {
    // 33 step buckets exceed MAX_PENDING_STEP_BUCKETS (32); bucket 0 holds tool-evidence + assistant text.
    for (let i = 0; i < 33; i++) {
      const sid = `ses_step_${i}`;
      await capture.handleEvent({ id: `evt_step_start_${i}`, type: 'session.execution.started', created: Date.now() + i, data: { sessionID: sid } });
      if (i === 0) {
        await capture.handleEvent({
          id: 'evt_step_tool_0',
          type: 'session.tool.success',
          created: Date.now() + 100,
          data: {
            sessionID: sid,
            assistantMessageID: 'msg_step_0',
            id: 'call_step_0',
            executed: true,
            content: [{ type: 'text', text: 'ok' }],
          },
        });
      }
      await capture.handleEvent({
        id: `evt_step_text_${i}`,
        type: 'session.text.ended',
        created: Date.now() + 200 + i,
        data: { sessionID: sid, assistantMessageID: `msg_step_${i}`, ordinal: 0, text: `Decision: staged assistant text ${i}.` },
      });
    }
    await capture.flush();
    const stats = capture.stats();
    assert.ok(stats.droppedCount >= 1, 'assistant text in the evicted step bucket must be counted as dropped');
    assert.ok(stats.stagedBuckets <= 32, `staging buckets must stay bounded, got ${stats.stagedBuckets}`);
    assert.ok(received.some((e) => e.kind === 'tool-evidence' && e.callID === 'call_step_0'), 'tool-evidence inside an evicted bucket must still be flushed');

    // 33 exec-assistant buckets exceed the same shared cap; evicted bucket envelopes count as dropped.
    const receivedExec: CaptureEnvelope[] = [];
    const execCapture = makeCapture({}, (e) => { receivedExec.push(e); });
    try {
      for (let i = 0; i < 33; i++) {
        const sid = `ses_exec_${i}`;
        await execCapture.handleEvent({ id: `evt_exec_start_${i}`, type: 'session.execution.started', created: Date.now() + i, data: { sessionID: sid } });
        await execCapture.handleEvent({
          id: `evt_exec_step_${i}`,
          type: 'session.step.ended',
          created: Date.now() + 100 + i,
          data: { sessionID: sid, assistantMessageID: `msg_exec_${i}`, snapshot: `snap_exec_${i}` },
        });
        await execCapture.handleEvent({
          id: `evt_exec_text_${i}`,
          type: 'session.text.ended',
          created: Date.now() + 200 + i,
          data: { sessionID: sid, assistantMessageID: `msg_exec_${i}`, ordinal: 0, text: `Decision: staged execution text ${i}.` },
        });
      }
      const execStats = execCapture.stats();
      assert.ok(execStats.droppedCount >= 1, 'evicted exec-assistant bucket envelopes must be counted as dropped');
      assert.ok(execStats.stagedBuckets <= 32, `exec staging must stay bounded, got ${execStats.stagedBuckets}`);
    } finally {
      execCapture.dispose();
    }
  } finally {
    capture.dispose();
  }
});

test('capture: enqueue evicts lower priority, drops lower-priority incoming, and rejects oversized entries', async () => {
  // Scenario 1: lower-priority queued item is evicted to admit a higher-priority user prompt.
  const received: CaptureEnvelope[] = [];
  let releaseDrain: () => void = () => {};
  const gate = new Promise<void>((resolve) => { releaseDrain = resolve; });
  const capture = makeCapture({ maxQueueItems: 4 }, async (e) => {
    received.push(e);
    await gate;
  });
  try {
    for (let i = 0; i < 5; i++) {
      await capture.handleEvent({
        id: `evt_prio_tool_${i}`,
        type: 'session.tool.success',
        created: Date.now() + i,
        data: {
          sessionID: 'ses_prio',
          assistantMessageID: `msg_prio_${i}`,
          id: `call_prio_${i}`,
          content: [{ type: 'text', text: `tool ${i}` }],
        },
      });
    }
    capture.stagePrompt({ sessionID: 'ses_prio', messageID: 'm_prio_user', text: 'Decision: user prompt wins.' });
    await capture.handleEvent({
      id: 'evt_prio_user',
      type: 'session.inbox.delivered',
      created: Date.now() + 50,
      data: { sessionID: 'ses_prio', inboxID: 'm_prio_user' },
    });
    releaseDrain();
    await capture.flush();

    assert.equal(received.filter((e) => e.kind === 'tool-evidence').length, 4, 'one lowest-priority tool envelope must be evicted');
    assert.equal(received.filter((e) => e.kind === 'user-delivered').length, 1, 'higher-priority user prompt must be admitted');
    assert.ok(capture.stats().droppedCount >= 1);
  } finally {
    capture.dispose();
  }

  // Scenario 2: lower-priority incoming item is dropped instead of evicting higher-priority queued items.
  const received2: CaptureEnvelope[] = [];
  let releaseDrain2: () => void = () => {};
  const gate2 = new Promise<void>((resolve) => { releaseDrain2 = resolve; });
  const capture2 = makeCapture({ maxQueueItems: 4 }, async (e) => {
    received2.push(e);
    await gate2;
  });
  try {
    for (let i = 0; i < 5; i++) {
      capture2.stagePrompt({ sessionID: 'ses_prio2', messageID: `mp_${i}`, text: `Decision: queued user prompt ${i}.` });
      await capture2.handleEvent({
        id: `evt_prio2_user_${i}`,
        type: 'session.inbox.delivered',
        created: Date.now() + i,
        data: { sessionID: 'ses_prio2', inboxID: `mp_${i}` },
      });
    }
    await capture2.handleEvent({
      id: 'evt_prio2_tool',
      type: 'session.tool.success',
      created: Date.now() + 10,
      data: {
        sessionID: 'ses_prio2',
        assistantMessageID: 'msg_prio2',
        id: 'call_prio2',
        content: [{ type: 'text', text: 'tool loses' }],
      },
    });
    releaseDrain2();
    await capture2.flush();

    assert.equal(received2.filter((e) => e.kind === 'user-delivered').length, 5, 'queued user prompts must survive');
    assert.equal(received2.filter((e) => e.kind === 'tool-evidence').length, 0, 'lower-priority incoming tool envelope must be dropped');
    assert.equal(capture2.stats().droppedCount, 1);
  } finally {
    capture2.dispose();
  }

  // Scenario 3: a single entry larger than maxQueueBytes is rejected outright.
  const received3: CaptureEnvelope[] = [];
  const capture3 = makeCapture({ maxQueueBytes: 4096 }, (e) => { received3.push(e); });
  try {
    capture3.stagePrompt({ sessionID: 'ses_big', messageID: 'm_big', text: 'Decision: ' + 'x'.repeat(5000) });
    await capture3.handleEvent({
      id: 'evt_big',
      type: 'session.inbox.delivered',
      created: Date.now(),
      data: { sessionID: 'ses_big', inboxID: 'm_big' },
    });
    await capture3.flush();
    assert.equal(received3.length, 0, 'oversized single envelope must never be queued');
    assert.equal(capture3.stats().droppedCount, 1);
  } finally {
    capture3.dispose();
  }
});

// ---------------------------------------------------------------------------
// runtime.ts — degradation, forgetSession, moved-back fence, bounded retries
// ---------------------------------------------------------------------------

interface RuntimeHarness {
  dir: string;
  ns: string;
  base: ReturnType<typeof openMemoryStore>;
  rt: ReturnType<typeof createTameRuntime>;
  promptHooks: Array<(ev: any) => any>;
  purged: string[];
  stage: (sid: string, inboxID: string, text: string) => Promise<void>;
  deliver: (sid: string, inboxID: string, text: string) => Promise<void>;
  cleanup: () => Promise<void>;
}

async function setupRuntime(prefix: string, tune: Partial<TameOptions> = {}): Promise<RuntimeHarness> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const base = openMemoryStore({ dbPath: join(dir, 'memory.db'), retentionDays: 60, project: dir });
  const ns = `proj:${dir}`;
  const regs: Array<{ dispose: () => any }> = [];
  const promptHooks: Array<(ev: any) => any> = [];
  const purged: string[] = [];
  const ctx: any = {
    location: { directory: dir },
    session: {
      hook: async (name: string, fn: any) => {
        if (name === 'prompt') promptHooks.push(fn);
        return { dispose() {} };
      },
      get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dir } }),
    },
    tool: { hook: async () => ({ dispose() {} }) },
  };
  const tameOpts: TameOptions = { ...TAME_DEFAULTS, enabled: true, mode: 'active', ...tune };
  const rt = createTameRuntime({
    ctx,
    project: dir,
    localDir: dir,
    tameOpts,
    tameNamespace: ns,
    sharedDb: base.getDatabase()!,
    hasAgentPolicy: false,
    isAgentAllowed: () => true,
    onSessionPurged: (sid: string) => { purged.push(sid); },
    regs,
    isDisposed: () => false,
  });
  await rt.registerHooks();
  rt.setStreamState({ connected: true });

  const stage = async (sid: string, inboxID: string, text: string): Promise<void> => {
    for (const hook of promptHooks) await hook({ sessionID: sid, messageID: inboxID, prompt: text });
  };
  const deliver = async (sid: string, inboxID: string, text: string): Promise<void> => {
    await stage(sid, inboxID, text);
    await rt.handleEvent({
      id: `evt_${sid}_${inboxID}`,
      type: 'session.inbox.delivered',
      created: Date.now(),
      location: { directory: dir },
      data: { sessionID: sid, inboxID },
    });
    await rt.flushCapture();
  };
  const cleanup = async (): Promise<void> => {
    await rt.dispose();
    rt.closeStore();
    base.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, ns, base, rt, promptHooks, purged, stage, deliver, cleanup };
}

function makeCandidate(ns: string, sid: string, over: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  const now = Date.now();
  return {
    namespace: ns,
    projectID: '/repo',
    sessionID: sid,
    scope: 'session',
    scopeID: sid,
    kind: 'DECISION',
    text: 'Keep the deterministic sqlite path.',
    rawQuote: 'Keep the deterministic sqlite path.',
    polarity: 'positive',
    conditions: [],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: now,
    sourceTime: now,
    sourceIdentity: `${sid}:cand:${Math.random().toString(16).slice(2, 10)}`,
    evidenceRefs: [{ namespace: ns, sessionID: sid, messageID: 'm_seed', eventID: 'e_seed' }],
    parserReasons: [],
    ...over,
  };
}

const deferredResponse = {
  status: 'deferred' as const,
  committed: false,
  results: [] as any[],
  duplicateReceipt: false,
  deferred: true,
  evictedCount: 0,
};
const duplicateResponse = {
  status: 'duplicate' as const,
  committed: false,
  results: [] as any[],
  duplicateReceipt: true,
  deferred: false,
  evictedCount: 0,
};

test('runtime: markDegraded reports degraded health and the supplied error code', async () => {
  const h = await setupRuntime('trim-gap-degraded-');
  try {
    const before = h.rt.getStats();
    assert.equal(before.health, 'healthy', 'freshly registered runtime starts healthy');

    h.rt.markDegraded('CUSTOM_DEGRADED');
    const after = h.rt.getStats();
    assert.equal(after.health, 'degraded');
    assert.equal(after.lastErrorCode, 'CUSTOM_DEGRADED');
  } finally {
    await h.cleanup();
  }
});

test('runtime: forgetSession purges session state, epoch-scoped retries and durable session records', async () => {
  const h = await setupRuntime('trim-gap-forget-');
  try {
    const store: any = h.rt.getStore()!;
    let ingestCalls = 0;
    store.ingestEnvelope = () => { ingestCalls += 1; return deferredResponse; };

    const seed = store.ingestCandidate(makeCandidate(h.ns, 'ses_forget', {
      kind: 'CONSTRAINT',
      key: 'policy.session.forget',
      value: 'deny_always',
      polarity: 'negative',
      text: 'Never delete the deterministic session settings.',
      scope: 'session',
      scopeID: 'ses_forget',
    }), { now: Date.now() });
    assert.equal(seed.decision.action, 'ACCEPT_ACTIVE');
    assert.ok(store.getById(h.ns, seed.recordID!));

    await h.deliver('ses_forget', 'm_forget', 'Decision: queue a deferred deterministic envelope.');
    const pending = h.rt.getStats();
    assert.equal(pending.retryPending, 1);
    assert.equal(pending.budgetBlocked, true);

    h.rt.forgetSession('ses_forget');
    const forgotten = h.rt.getStats();
    assert.equal(forgotten.retryPending, 0, 'forgetSession must purge pending retries for the session');
    assert.equal(forgotten.budgetBlocked, false, 'empty retry queue clears the budget-blocked flag');
    assert.equal(store.getById(h.ns, seed.recordID!), null, 'session-scoped durable record must be removed');

    const callsBefore = ingestCalls;
    h.rt.flushRetries(Date.now() + 10 * 60_000);
    assert.equal(ingestCalls, callsBefore, 'purged retries must never be replayed');
    assert.equal(h.rt.getStats().retryPending, 0);
  } finally {
    await h.cleanup();
  }
});

test('runtime: move-out then move-back clears the capture fence so metadata-less events ingest', async () => {
  const h = await setupRuntime('trim-gap-move-', { activeBudgetBytes: 4_194_304 });
  try {
    const foreignDir = join(tmpdir(), 'trim-other-location');
    const db = h.base.getDatabase()!;
    // The cursor row is written for every committed envelope, independent of admission outcome.
    const durableTrace = (sid: string): number =>
      Number((db.prepare('SELECT COUNT(*) AS c FROM tame_cursor WHERE session_id = ?').get(sid) as any).c);

    // Move OUT of the local directory: purge + capture fence.
    await h.rt.handleEvent({
      id: 'evt_move_out',
      type: 'session.moved',
      created: Date.now(),
      location: { directory: h.dir },
      durable: { aggregateID: 'ses_move', seq: 1, version: 1 },
      data: { sessionID: 'ses_move', location: { directory: foreignDir } },
    });
    assert.ok(h.purged.includes('ses_move'), 'moving out of the local directory must notify the purge callback');

    // Metadata-less prompt while moved out is fenced by capture.
    await h.stage('ses_move', 'm_fenced', 'Kararimiz: her zaman deterministic SQLite kullan.');
    await h.rt.handleEvent({
      id: 'evt_fenced_prompt',
      type: 'session.inbox.delivered',
      location: { directory: h.dir },
      data: { sessionID: 'ses_move', inboxID: 'm_fenced' },
    });
    await h.rt.flushCapture();
    assert.equal(durableTrace('ses_move'), 0, 'fenced pre-move-back event must not ingest');

    // Move BACK into the local directory: clearSessionMovedOut must lift the fence.
    await h.rt.handleEvent({
      id: 'evt_move_back',
      type: 'session.moved',
      created: Date.now() + 10,
      location: { directory: foreignDir },
      data: { sessionID: 'ses_move', location: { directory: h.dir } },
    });

    await h.stage('ses_move', 'm_accepted', 'Kararimiz: her zaman deterministic SQLite kullan.');
    await h.rt.handleEvent({
      id: 'evt_accepted_prompt',
      type: 'session.inbox.delivered',
      location: { directory: h.dir },
      data: { sessionID: 'ses_move', inboxID: 'm_accepted' },
    });
    await h.rt.flushCapture();
    assert.ok(durableTrace('ses_move') >= 1, 'after move-back the same metadata-less event shape must ingest');
  } finally {
    await h.cleanup();
  }
});

test('runtime: deferred retries honor exponential backoff and duplicate receipts drop without counters', async () => {
  const h = await setupRuntime('trim-gap-retry-backoff-');
  try {
    const store: any = h.rt.getStore()!;
    let calls = 0;
    let mode: 'deferred' | 'duplicate' = 'deferred';
    store.ingestEnvelope = () => {
      calls += 1;
      return mode === 'duplicate' ? duplicateResponse : deferredResponse;
    };

    const t0 = Date.now();
    await h.deliver('ses_backoff', 'm_backoff', 'Decision: use deterministic sqlite for backoff.');
    assert.equal(calls, 1);
    assert.equal(h.rt.getStats().retryPending, 1);

    // Before nextRetryAt(~t0+1000): must not touch the store.
    h.rt.flushRetries(t0 + 500);
    assert.equal(calls, 1, 'retry must not fire before its backoff deadline');

    // At/after the deadline: one deferred attempt, attempts -> 2, next deadline grows.
    h.rt.flushRetries(t0 + 2000);
    assert.equal(calls, 2, 'due retry must be attempted');
    assert.equal(h.rt.getStats().retryPending, 1);

    h.rt.flushRetries(t0 + 3000);
    assert.equal(calls, 2, 'second backoff window must still be respected');

    h.rt.flushRetries(t0 + 5000);
    assert.equal(calls, 3, 'later deadline admits the next attempt');

    mode = 'duplicate';
    h.rt.flushRetries(t0 + 20_000);
    const snapshot = h.rt.getStats();
    assert.equal(calls, 4);
    assert.equal(snapshot.retryPending, 0, 'duplicate receipt removes the queued retry');
    assert.equal(snapshot.retryDropped, 0, 'duplicate receipt is not a dropped retry');
    assert.equal(snapshot.accepted, 0, 'duplicate receipt must not inflate accepted');
    assert.equal(snapshot.budgetBlocked, false);
    assert.equal(snapshot.lastErrorCode, null, 'budget-exhausted code clears once the queue drains');
    assert.equal(snapshot.health, 'healthy');
  } finally {
    await h.cleanup();
  }
});

test('runtime: RETRY_TX_FAILED catch keeps the retry queued and marks the runtime degraded', async () => {
  const h = await setupRuntime('trim-gap-retry-tx-');
  try {
    const store: any = h.rt.getStore()!;
    let calls = 0;
    store.ingestEnvelope = () => {
      calls += 1;
      if (calls === 1) return deferredResponse;
      throw new Error('simulated tx failure');
    };

    await h.deliver('ses_tx', 'm_tx', 'Decision: use deterministic sqlite for tx.');
    assert.equal(h.rt.getStats().retryPending, 1);

    h.rt.flushRetries(Date.now() + 2000);
    const snapshot = h.rt.getStats();
    assert.equal(calls, 2);
    assert.equal(snapshot.retryPending, 1, 'failed transaction must leave the retry queued');
    assert.equal(snapshot.retryDropped, 0, 'transaction failure is not a drop');
    assert.equal(snapshot.lastErrorCode, 'RETRY_TX_FAILED');
    assert.equal(snapshot.health, 'degraded');
  } finally {
    await h.cleanup();
  }
});

test('runtime: RETRY_EXPIRED drops retries on TTL and on max attempts', async () => {
  const h = await setupRuntime('trim-gap-retry-expiry-');
  try {
    const store: any = h.rt.getStore()!;
    let calls = 0;
    store.ingestEnvelope = () => { calls += 1; return deferredResponse; };

    // TTL path.
    await h.deliver('ses_ttl', 'm_ttl', 'Decision: use deterministic sqlite for ttl.');
    assert.equal(h.rt.getStats().retryPending, 1);
    h.rt.flushRetries(Date.now() + 10 * 60_000 + 5000);
    const ttlSnap = h.rt.getStats();
    assert.equal(ttlSnap.retryPending, 0, 'TTL-expired retry must be removed');
    assert.equal(ttlSnap.retryDropped, 1);
    assert.equal(ttlSnap.gapUnknown, true);
    assert.equal(ttlSnap.lastErrorCode, 'RETRY_EXPIRED');
    assert.equal(ttlSnap.budgetBlocked, false);

    // Max-attempts path (attempts starts at 1; four deferred attempts reach 5, then expiry).
    const base = Date.now();
    const callsBefore = calls;
    await h.deliver('ses_attempts', 'm_attempts', 'Decision: use deterministic sqlite for attempts.');
    assert.equal(calls - callsBefore, 1);
    h.rt.flushRetries(base + 2000);
    h.rt.flushRetries(base + 8000);
    h.rt.flushRetries(base + 20_000);
    h.rt.flushRetries(base + 40_000);
    assert.equal(calls - callsBefore, 5, 'four due retries should have been attempted');
    assert.equal(h.rt.getStats().retryPending, 1);

    h.rt.flushRetries(base + 60_000);
    const attemptSnap = h.rt.getStats();
    assert.equal(attemptSnap.retryPending, 0, 'retry at max attempts must be dropped');
    assert.equal(attemptSnap.retryDropped, 2);
    assert.equal(attemptSnap.gapUnknown, true);
    assert.equal(attemptSnap.lastErrorCode, 'RETRY_EXPIRED');
  } finally {
    await h.cleanup();
  }
});

test('runtime: retry queue evicts on item/byte ceilings and rejects oversized single entries', async () => {
  // Item-count eviction: small entries, 17 distinct deferred envelopes.
  const items = await setupRuntime('trim-gap-retry-items-');
  try {
    const store: any = items.rt.getStore()!;
    store.ingestEnvelope = () => deferredResponse;
    for (let i = 0; i < 17; i++) {
      await items.deliver('ses_items', `m_item_${i}`, `Decision: deterministic sqlite variant ${i}.`);
    }
    const snap = items.rt.getStats();
    assert.equal(snap.retryPending, 16, 'retry queue must stay within MAX_RETRY_ITEMS');
    assert.equal(snap.retryDropped, 1, 'one oldest entry must be evicted on item overflow');
    assert.equal(snap.gapUnknown, true);
    assert.equal(snap.lastErrorCode, 'RETRY_DROPPED');
  } finally {
    await items.cleanup();
  }

  // Byte-ceiling eviction: ~2KB candidate payloads overflow MAX_RETRY_BYTES before the item cap.
  const bytes = await setupRuntime('trim-gap-retry-bytes-');
  try {
    const store: any = bytes.rt.getStore()!;
    store.ingestEnvelope = () => deferredResponse;
    for (let i = 0; i < 16; i++) {
      await bytes.deliver('ses_bytes', `m_byte_${i}`, `Kararimiz: deterministic sqlite ${i} ` + 'x'.repeat(1950));
    }
    const snap = bytes.rt.getStats();
    assert.ok(snap.retryDropped >= 1, `byte ceiling must evict at least one retry (got ${snap.retryDropped})`);
    assert.ok(snap.retryPending <= 16, `retry queue must stay bounded (got ${snap.retryPending})`);
    assert.equal(snap.gapUnknown, true);
    assert.equal(snap.lastErrorCode, 'RETRY_DROPPED');
  } finally {
    await bytes.cleanup();
  }

  // Single oversized entry: > MAX_RETRY_BYTES means it is dropped before ever queuing.
  const oversized = await setupRuntime('trim-gap-retry-oversized-', { recordTargetBytes: 4096 });
  try {
    const store: any = oversized.rt.getStore()!;
    store.ingestEnvelope = () => deferredResponse;
    const hugePrompt = Array.from(
      { length: 12 },
      (_, i) => `Decision: deterministic sqlite module ${i} ` + 'x'.repeat(3900),
    ).join('\n');
    await oversized.deliver('ses_huge', 'm_huge', hugePrompt);
    const snap = oversized.rt.getStats();
    assert.equal(snap.retryPending, 0, 'oversized retry must never be queued');
    assert.equal(snap.retryDropped, 1);
    assert.equal(snap.gapUnknown, true);
    assert.equal(snap.lastErrorCode, 'RETRY_DROPPED');
  } finally {
    await oversized.cleanup();
  }
});

test('store maintenance: prunes stale NO_CANDIDATE (>7d) and expired receipts (>30d) across abandoned namespaces, and enforces 10k per-namespace cap', () => {
  const memDb = new DatabaseSync(':memory:');
  const activeNs = 'proj:/workspace/active-receipts';
  try {
    const store = openTameStore(memDb, TAME_DEFAULTS, activeNs);
    const DAY = 86_400_000;
    const now = 1_797_000_000_000;
    const insertReceipt = memDb.prepare(
      'INSERT INTO tame_receipts(namespace, source_identity, policy_epoch, action, record_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    // Stale NO_CANDIDATE (>7d) in abandoned worktree namespace
    for (let i = 0; i < 20; i++) {
      insertReceipt.run('proj:/tmp/abandoned-wt', `nc_${i}`, 'v1', 'NO_CANDIDATE', null, now - 10 * DAY);
    }
    // Fresh NO_CANDIDATE (<7d) in abandoned namespace must survive
    insertReceipt.run('proj:/tmp/abandoned-wt', 'nc_fresh', 'v1', 'NO_CANDIDATE', null, now - 2 * DAY);
    // Committed receipt (>30d) in abandoned namespace must be pruned; (<30d) must survive
    insertReceipt.run('proj:/tmp/abandoned-wt', 'acc_old', 'v1', 'ACCEPT_ACTIVE', 'mem_old', now - 35 * DAY);
    insertReceipt.run('proj:/tmp/abandoned-wt', 'acc_recent', 'v1', 'ACCEPT_ACTIVE', 'mem_recent', now - 15 * DAY);

    // Per-namespace excess (>10_000) in active namespace
    memDb.exec('BEGIN');
    for (let i = 0; i < 10_150; i++) {
      insertReceipt.run(activeNs, `bulk_${i}`, 'v1', 'NO_CANDIDATE', null, now - 1000 + i);
    }
    memDb.exec('COMMIT');

    store.runMaintenance(activeNs, now);

    const abandoned = memDb
      .prepare("SELECT source_identity FROM tame_receipts WHERE namespace = 'proj:/tmp/abandoned-wt' ORDER BY source_identity")
      .all() as Array<{ source_identity: string }>;
    assert.deepEqual(
      abandoned.map((r) => r.source_identity),
      ['acc_recent', 'nc_fresh'],
      'stale NO_CANDIDATE (>7d) and >30d receipts in abandoned namespaces must be pruned',
    );

    const activeCount = Number(
      (memDb.prepare('SELECT COUNT(*) AS c FROM tame_receipts WHERE namespace = ?').get(activeNs) as any)?.c ?? 0,
    );
    assert.equal(activeCount, 10_000, 'per-namespace receipts must be capped at 10_000');
  } finally {
    memDb.close();
  }
});

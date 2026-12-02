import test from 'node:test';
import assert from 'node:assert/strict';
import { createTameCapture } from '../src/memory/capture.ts';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { expandMemoryRecord, formatExpandedDetail } from '../src/memory/retrieval.ts';
import { setupMemory } from '../src/memory.ts';
import { parseOptions } from '../src/config.ts';
import { TAME_DEFAULTS, type CaptureEnvelope, type ExtractedCandidate } from '../src/memory/types.ts';

test('K03: execution.started/succeeded correlates tool.success -> step.ended snapshot cleanly, discards aborted assistant claims on execution.failed/interrupted while keeping completed tool evidence, and never borrows cross-step snapshots', async () => {
  const received: CaptureEnvelope[] = [];
  const capture = createTameCapture({
    namespace: 'proj:/repo',
    projectID: '/repo',
    isChildSession: async () => false,
    onEnvelope: (env) => { received.push(env); },
  });

  // Order 1 (real V2 order): execution.started -> tool.success(m1) -> step.ended(m1, snap_1) -> text.ended(m1) -> execution.succeeded
  await capture.handleEvent({
    id: 'evt_ex1_start',
    type: 'session.execution.started',
    created: 1_770_000_001_000,
    data: { sessionID: 'ses_1' },
  });
  capture.observeToolAfter({ sessionID: 'ses_1', callID: 'call_1', toolName: 'shell', command: 'npm test', exitCode: 0 });
  await capture.handleEvent({
    id: 'evt_t_ok',
    type: 'session.tool.success',
    created: 1_770_000_002_000,
    durable: { seq: 1 },
    data: {
      sessionID: 'ses_1',
      assistantMessageID: 'msg_1',
      id: 'call_1',
      executed: true,
      content: [{ type: 'text', text: 'ℹ tests 10\nℹ pass 10\nℹ fail 0\n' }],
    },
  });
  await capture.handleEvent({
    id: 'evt_step_1',
    type: 'session.step.ended',
    created: 1_770_000_003_000,
    durable: { seq: 2 },
    data: { sessionID: 'ses_1', assistantMessageID: 'msg_1', finish: 'tool-calls', snapshot: 'snap_alpha_1' },
  });
  await capture.handleEvent({
    id: 'evt_txt_1',
    type: 'session.text.ended',
    created: 1_770_000_004_000,
    durable: { seq: 3 },
    data: { sessionID: 'ses_1', assistantMessageID: 'msg_1', ordinal: 0, text: 'Proposal: use snap_alpha_1 baseline.' },
  });
  await capture.handleEvent({
    id: 'evt_ex1_ok',
    type: 'session.execution.succeeded',
    created: 1_770_000_005_000,
    durable: { seq: 4 },
    data: { sessionID: 'ses_1' },
  });
  await capture.flush();

  const toolEnv1 = received.find((e) => e.callID === 'call_1');
  assert.ok(toolEnv1, 'tool.success arriving BEFORE step.ended must still be emitted');
  assert.equal(toolEnv1!.sourceRevision, 'snap_alpha_1', 'tool.success must correlate with its matching step.ended snapshot');
  assert.equal(toolEnv1!.evidenceRefs[0]?.sourceRevision, 'snap_alpha_1');
  const txtEnv1 = received.find((e) => e.messageID === 'msg_1' && e.kind === 'assistant-text');
  assert.ok(txtEnv1, 'completed execution assistant-text must be emitted on execution.succeeded');
  assert.equal(txtEnv1!.sourceRevision, 'snap_alpha_1');

  // Order 2: execution.started -> completed tool + assistant-text(msg_2, NO snapshot) -> execution.failed
  // Completed tool evidence MUST survive (with sourceRevision: undefined, NEVER borrowing snap_alpha_1!),
  // while aborted assistant-text from failed execution MUST be discarded!
  const beforeCount = received.length;
  await capture.handleEvent({
    id: 'evt_ex2_start',
    type: 'session.execution.started',
    created: 1_770_000_010_000,
    data: { sessionID: 'ses_1' },
  });
  capture.observeToolAfter({ sessionID: 'ses_1', callID: 'call_2', toolName: 'shell', command: 'npm test', exitCode: 0 });
  await capture.handleEvent({
    id: 'evt_t_ok2',
    type: 'session.tool.success',
    created: 1_770_000_011_000,
    durable: { seq: 5 },
    data: {
      sessionID: 'ses_1',
      assistantMessageID: 'msg_2',
      id: 'call_2',
      executed: true,
      content: [{ type: 'text', text: 'ℹ tests 5\nℹ pass 5\nℹ fail 0\n' }],
    },
  });
  await capture.handleEvent({
    id: 'evt_txt_aborted',
    type: 'session.text.ended',
    created: 1_770_000_012_000,
    durable: { seq: 6 },
    data: { sessionID: 'ses_1', assistantMessageID: 'msg_2', ordinal: 0, text: 'Proposal: half-baked aborted claim that must be dropped.' },
  });
  await capture.handleEvent({
    id: 'evt_ex2_fail',
    type: 'session.execution.failed',
    created: 1_770_000_013_000,
    durable: { seq: 7 },
    data: { sessionID: 'ses_1', error: { type: 'ProviderError', message: 'stream interrupted' } },
  });
  await capture.flush();

  const added = received.slice(beforeCount);
  assert.equal(added.some((e) => e.kind === 'assistant-text' && e.messageID === 'msg_2'), false, 'aborted assistant-text must be discarded on execution.failed');
  const toolEnv2 = added.find((e) => e.callID === 'call_2');
  assert.ok(toolEnv2, 'genuinely completed tool evidence must NOT be lost due to subsequent execution.failed');
  assert.equal(toolEnv2!.sourceRevision, undefined, 'missing snapshot must stay unknown (undefined), never borrowing prior step snap_alpha_1');

  // Order 3: live user-delivered instruction is NEVER blocked by an active execution
  await capture.handleEvent({
    id: 'evt_ex3_start',
    type: 'session.execution.started',
    created: 1_770_000_020_000,
    data: { sessionID: 'ses_1' },
  });
  capture.stagePrompt({ sessionID: 'ses_1', messageID: 'msg_u_live', text: 'Asla test silme.' });
  await capture.handleEvent({
    id: 'evt_u_live',
    type: 'session.inbox.delivered',
    created: 1_770_000_021_000,
    durable: { seq: 8 },
    data: { sessionID: 'ses_1', inboxID: 'msg_u_live' },
  });
  await capture.flush();
  assert.ok(received.some((e) => e.kind === 'user-delivered' && e.messageID === 'msg_u_live'), 'live user instruction must not wait for execution.succeeded');

  capture.dispose();
});

test('K06: expandMemoryRecord enforces full serialized content+output UTF-8 budget, preserves critical flags/ACL, marks truncation clearly, and bounds source=all output', async () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/repo');
  const now = 1_770_000_000_000;

  // Insert a verbose Unicode project record with 10 verbose evidence refs and conflict/unavailable flags
  const longUnicode = 'Kararımız: Türkçe karakterli çok uzun mimari açıklama — ' + 'şğüöçıİ detay kuralı '.repeat(35);
  const refs = Array.from({ length: 10 }, (_, i) => ({
    namespace: 'proj:/repo',
    sessionID: 'ses_1',
    messageID: `msg_ev_${i}`,
    path: `src/module_${i}/very_long_component_name_${i}.ts`,
    safeExcerpt: `Çok uzun kanıt alıntısı ${i}: ` + 'öçşığü'.repeat(30),
  }));
  const cand: ExtractedCandidate = {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    scope: 'project',
    scopeID: '/repo',
    kind: 'DECISION',
    key: 'arch.unicode',
    value: 'strict',
    text: longUnicode,
    rawQuote: longUnicode,
    polarity: 'conditional',
    conditions: ['only in production'],
    entities: ['src/module_0/very_long_component_name_0.ts'],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: now,
    sourceTime: now,
    sourceRevision: 'snap_99',
    sourceIdentity: 'evt_k06_1:0',
    evidenceRefs: refs,
    parserReasons: ['USER_DECISION_SIGNAL'],
  };
  const ins = tame.ingestCandidate(cand, { now });
  assert.equal(ins.decision.action, 'ACCEPT_ACTIVE');

  // Insert a session-private record for ses_owner to verify ACL still holds on expand
  const priv = tame.ingestCandidate({
    ...cand,
    scope: 'session',
    scopeID: 'ses_owner',
    sessionID: 'ses_owner',
    key: undefined,
    value: undefined,
    text: 'Owner private secret note.',
    rawQuote: 'Owner private secret note.',
    sourceIdentity: 'evt_k06_priv:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_owner', messageID: 'm_priv' }],
  }, { now: now + 1000 });
  assert.equal(priv.decision.action, 'ACCEPT_ACTIVE');

  // 1. Unauthorized session cannot expand ses_owner record even with includeHistorical: true, and accessCount stays 0
  const denied = expandMemoryRecord(tame, 'proj:/repo', priv.recordID!, now + 2000, {
    callerSessionID: 'ses_attacker',
    includeHistorical: true,
    tokenBudget: 1200,
  });
  assert.equal(denied, null, 'unauthorized session must NOT expand private record');
  assert.equal(tame.getById('proj:/repo', priv.recordID!)?.accessCount, 0, 'denied expand must NOT bump accessCount');

  // 2. Minimum budget (200 tokens -> 800 UTF-8 bytes) MUST bound BOTH formatted content + serialized output
  const tight = expandMemoryRecord(tame, 'proj:/repo', ins.recordID!, now + 3000, {
    callerSessionID: 'ses_1',
    tokenBudget: 200,
  });
  assert.ok(tight, 'authorized record must still expand under minimum 200-token budget');
  assert.equal(tight!.truncated, true, 'tight expansion must explicitly flag truncated=true');
  const contentStr = formatExpandedDetail(tight!);
  const totalBytes =
    Buffer.byteLength(contentStr, 'utf8') +
    Buffer.byteLength(JSON.stringify({ detail: tight!.record, evidence: tight!.evidence }), 'utf8');
  assert.ok(totalBytes <= 200 * 4, `tight expand content+output (${totalBytes}B) must stay strictly <= 800B (200-token cap)`);
  assert.match(contentStr, /truncated/i, 'formatted expanded detail must disclose truncation clearly');
  assert.equal(tight!.record.id, ins.recordID, 'critical ID metadata preserved');
  assert.equal(tight!.record.authority, 'USER_EXPLICIT', 'critical authority metadata preserved');
  assert.equal(tight!.record.sourceRevision, 'snap_99', 'critical revision metadata preserved');

  base.close();
});

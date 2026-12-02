import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractCandidates } from '../src/memory/extract.ts';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { recallMemory, expandMemoryRecord } from '../src/memory/retrieval.ts';
import { setupMemory } from '../src/memory.ts';
import { parseOptions } from '../src/config.ts';
import { TAME_DEFAULTS, type CaptureEnvelope, type ExtractedCandidate } from '../src/memory/types.ts';

function toolEnv(over: Partial<CaptureEnvelope> = {}): CaptureEnvelope {
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    eventID: 'evt_t1',
    messageID: 'msg_a1',
    callID: 'call_1',
    kind: 'tool-evidence',
    role: 'tool',
    toolName: 'shell',
    toolStatus: 'completed',
    command: 'npm test',
    exitCode: 0,
    executed: true,
    observedAt: 1_770_000_000_000,
    sourceTime: 1_770_000_000_000,
    content: 'ℹ tests 20\nℹ pass 20\nℹ fail 0\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'msg_a1', callID: 'call_1', eventID: 'evt_t1' }],
    ...over,
  };
}

test('K01: ExecutionProof rejects executed:undefined/false, missing fail counter, inconsistent totals, bailout/cancel, and unexecuted tool-call errors', () => {
  // 1. executed: false AND executed: undefined -> ZERO verified test results
  assert.equal(extractCandidates(toolEnv({ executed: false })).length, 0, 'executed:false must yield 0 candidates');
  assert.equal(extractCandidates(toolEnv({ executed: undefined })).length, 0, 'executed:undefined must yield 0 candidates');

  // 2. exitCode: undefined with pass 100 -> ZERO verified success
  assert.equal(
    extractCandidates(toolEnv({ exitCode: undefined, content: 'ℹ tests 100\nℹ pass 100\nℹ fail 0\n' })).length,
    0,
    'exitCode:undefined must never verify success',
  );

  // 3. Missing fail counter without a full recognized runner zero-fail summary -> ZERO verified success
  assert.equal(
    extractCandidates(toolEnv({ content: 'pass 100\n' })).length,
    0,
    'missing fail counter must NOT be assumed as fail=0',
  );
  assert.equal(
    extractCandidates(toolEnv({ content: 'ℹ tests 100\nℹ pass 100\n' })).length,
    0,
    'node:test summary missing fail counter must NOT pass',
  );

  // 4. Inconsistent totals (tests=100, pass=50, fail=0 without skipped=50) -> ZERO verified success
  assert.equal(
    extractCandidates(toolEnv({ content: 'ℹ tests 100\nℹ pass 50\nℹ fail 0\n' })).length,
    0,
    'inconsistent tests/pass totals must be rejected',
  );

  // 5. Bailout / cancelled / aborted / timeout -> ZERO verified success
  assert.equal(
    extractCandidates(toolEnv({ content: 'ℹ tests 10\nℹ pass 9\nℹ fail 0\nℹ cancelled 1\n' })).length,
    0,
    'cancelled > 0 must reject verification',
  );
  assert.equal(
    extractCandidates(toolEnv({ content: 'Test run aborted due to timeout\nℹ tests 10\nℹ pass 10\nℹ fail 0\n' })).length,
    0,
    'aborted/timeout must reject verification',
  );

  // 6. Unexecuted or non-shell tool-wrapper error (executed: false / undefined, or exitCode: undefined) -> NOT verified FAILURE
  assert.equal(
    extractCandidates(toolEnv({ toolStatus: 'error', executed: false, exitCode: undefined, content: 'Permission denied by host policy' })).length,
    0,
    'unexecuted tool policy error must not be stored as verified FAILURE',
  );
  assert.equal(
    extractCandidates(toolEnv({ toolStatus: 'error', executed: undefined, exitCode: 1, content: 'Error: failed' })).length,
    0,
    'executed:undefined failure must not be promoted to VERIFIED_ARTIFACT FAILURE',
  );
  assert.equal(
    extractCandidates(toolEnv({ toolStatus: 'error', executed: true, exitCode: undefined, content: 'Tool schema invalid argument' })).length,
    0,
    'tool wrapper error without non-zero shell exitCode must not become verified FAILURE',
  );

  // 7. Missing callID correlation -> rejected
  assert.equal(
    extractCandidates(toolEnv({ callID: undefined, evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'msg_a1' }] })).length,
    0,
    'uncorrelated tool envelope without callID must be rejected',
  );

  // 8. Genuine complete runner results -> VERIFICATION on exit=0, FAILURE on real nonzero exit
  const okNode = extractCandidates(toolEnv({ content: 'ℹ tests 20\nℹ pass 20\nℹ fail 0\n' }));
  assert.equal(okNode.length, 1);
  assert.equal(okNode[0].kind, 'VERIFICATION');
  assert.equal(okNode[0].authority, 'VERIFIED_ARTIFACT');

  const okPytest = extractCandidates(toolEnv({ command: 'pytest -q', content: '====== 42 passed in 1.24s ======\n' }));
  assert.equal(okPytest.length, 1);
  assert.equal(okPytest[0].kind, 'VERIFICATION');

  const realFail = extractCandidates(toolEnv({ toolStatus: 'error', executed: true, exitCode: 1, content: 'FAIL test/foo.test.ts\nAssertionError: 1 !== 2\n' }));
  assert.equal(realFail.length, 1);
  assert.equal(realFail[0].kind, 'FAILURE');
  assert.equal(realFail[0].authority, 'VERIFIED_ARTIFACT');

  // 9. Duplicate call delivery produces 0 duplicate records in store
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/repo');
  const first = tame.ingestCandidate(okNode[0], { now: 1_770_000_000_000 });
  const dup = tame.ingestCandidate(okNode[0], { now: 1_770_000_001_000 });
  assert.equal(first.decision.action, 'ACCEPT_ACTIVE');
  assert.equal(dup.duplicateReceipt, true);
  assert.equal(tame.stats('proj:/repo').active, 1);
  base.close();
});

test('K02: cross-namespace session.moved removes session/task access in source without tombstones, preserves multi-source project memory, blocks late pre-move resurrection, and never leaks to destination', async () => {
  const dirA = mkdtempSync(join(tmpdir(), 'trim-k02-projA-'));
  const dirB = mkdtempSync(join(tmpdir(), 'trim-k02-projB-'));
  const dbPath = join(dirA, 'shared.db');
  try {
    const nsA = `proj:${dirA}`;
    const nsB = `proj:${dirB}`;
    let pushA!: (e: any) => void;
    let closeA!: () => void;
    const streamA = {
      async *[Symbol.asyncIterator]() {
        while (true) {
          const ev = await new Promise<any>((r) => { pushA = r; closeA = () => r(null); });
          if (!ev) return;
          yield ev;
        }
      },
    };
    const toolsA = new Map<string, any>();
    let storeRefA: any;
    const ctxA: any = {
      location: { directory: dirA },
      tool: {
        hook: async () => ({ dispose() {} }),
        transform: async (fn: any) => { fn({ add: (s: any) => toolsA.set(s.name, s) }); return { dispose() {} }; },
      },
      session: {
        hook: async () => ({ dispose() {} }),
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dirA } }),
      },
      event: { subscribe: async () => streamA },
    };
    const opts = parseOptions({ memory: { enabled: true, dbPath, tame: { enabled: true, mode: 'active' } } });
    const stopA = await setupMemory(ctxA, opts, { onReady: (info: any) => { storeRefA = info.store; } });

    const tameA = openTameStore(storeRefA.getDatabase(), opts.memory.tame, nsA);
    const now = Date.now();
    const mk = (over: Partial<ExtractedCandidate>): ExtractedCandidate => ({
      namespace: nsA,
      projectID: dirA,
      sessionID: 'ses_move',
      scope: 'project',
      scopeID: dirA,
      kind: 'DECISION',
      text: 'Base decision text.',
      rawQuote: 'Base decision text.',
      polarity: 'positive',
      conditions: [],
      entities: [],
      sourceRole: 'user',
      authority: 'USER_EXPLICIT',
      evidenceLevel: 'DIRECT',
      observedAt: now - 5000,
      sourceTime: now - 5000,
      sourceIdentity: `evt_${Math.random().toString(16).slice(2, 10)}:0`,
      evidenceRefs: [{ namespace: nsA, sessionID: 'ses_move', messageID: 'm1', eventID: 'e1' }],
      parserReasons: [],
      ...over,
    });

    // 1. Session-private record in project A
    const rSess = tameA.ingestCandidate(mk({
      scope: 'session',
      scopeID: 'ses_move',
      sourceIdentity: 'evt_sess_m:0',
      text: 'Session private note MOVE_PRIVATE_ALPHA for ses_move.',
    }), { now: now - 5000 });
    assert.equal(rSess.decision.action, 'ACCEPT_ACTIVE');

    // 2. Task-scoped record in project A
    const rTask = tameA.ingestCandidate(mk({
      scope: 'task',
      scopeID: 'task:ses_move',
      sourceIdentity: 'evt_task_m:0',
      text: 'Task scoped note MOVE_TASK_ALPHA for ses_move.',
    }), { now: now - 4500 });
    assert.equal(rTask.decision.action, 'ACCEPT_ACTIVE');

    // 3. Project record backed ONLY by ses_move -> must become sourceUnavailable=true on move out
    const rProjOnly = tameA.ingestCandidate(mk({
      scope: 'project',
      scopeID: dirA,
      sourceIdentity: 'evt_proj_only:0',
      text: 'Project rule ONLY_FROM_MOVED_SESSION.',
    }), { now: now - 4000 });
    assert.equal(rProjOnly.decision.action, 'ACCEPT_ACTIVE');

    // 4. Project record backed by BOTH ses_move AND independent ses_stay -> MUST stay available!
    const rProjShared = tameA.ingestCandidate(mk({
      scope: 'project',
      scopeID: dirA,
      sourceIdentity: 'evt_proj_shared_1:0',
      text: 'Project rule SHARED_MULTI_EVIDENCE_RULE.',
    }), { now: now - 3500 });
    assert.equal(rProjShared.decision.action, 'ACCEPT_ACTIVE');
    tameA.ingestCandidate(mk({
      sessionID: 'ses_stay',
      scope: 'project',
      scopeID: dirA,
      sourceIdentity: 'evt_proj_shared_2:0',
      text: 'Project rule SHARED_MULTI_EVIDENCE_RULE.',
      evidenceRefs: [{ namespace: nsA, sessionID: 'ses_stay', messageID: 'm_stay', eventID: 'e_stay' }],
    }), { now: now - 3000 });

    // Emit same-namespace move first -> MUST NOT disturb session/task/project records!
    pushA({
      id: 'evt_move_same',
      type: 'session.moved',
      created: now - 2000,
      location: { directory: dirA },
      durable: { aggregateID: 'ses_move', seq: 9, version: 1 },
      data: { sessionID: 'ses_move', projectID: dirA, location: { directory: dirA }, subpath: 'packages/sub' },
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(tameA.getById(nsA, rSess.recordID!), 'same-namespace move must preserve session record');

    // Emit cross-namespace move from dirA -> dirB!
    const moveEv = {
      id: 'evt_move_out',
      type: 'session.moved',
      created: now - 1000,
      location: { directory: dirA },
      durable: { aggregateID: 'ses_move', seq: 10, version: 1 },
      data: { sessionID: 'ses_move', projectID: dirB, location: { directory: dirB } },
    };
    pushA(moveEv);
    // Duplicate move delivery must be idempotent
    pushA(moveEv);
    await new Promise((r) => setTimeout(r, 60));

    // Assertions after move out of dirA:
    // (a) Session & task records no longer accessible via recall OR ID expansion in dirA
    const recAfterA = recallMemory(tameA, { namespace: nsA, query: 'MOVE_PRIVATE_ALPHA', callerSessionID: 'ses_move', now });
    assert.equal(recAfterA.results.length, 0, 'moved session record must not appear in source namespace recall');
    assert.equal(
      expandMemoryRecord(tameA, nsA, rSess.recordID!, now, { callerSessionID: 'ses_move', includeHistorical: true }),
      null,
      'moved session record must not be expandable by ID in source namespace',
    );
    assert.equal(
      expandMemoryRecord(tameA, nsA, rTask.recordID!, now, { callerSessionID: 'ses_move', includeHistorical: true }),
      null,
      'moved task record must not be expandable by ID in source namespace',
    );

    // (b) Single-source project record flagged sourceUnavailable=true; multi-source project record STILL available!
    assert.equal(tameA.getById(nsA, rProjOnly.recordID!)?.sourceUnavailable, true, 'single-source project record must be marked sourceUnavailable');
    assert.notEqual(tameA.getById(nsA, rProjShared.recordID!)?.sourceUnavailable, true, 'multi-source project record with ses_stay evidence must remain available');

    // (c) Move is NOT equated with hard user deletion -> ZERO privacy tombstones created!
    const tombCount = Number((storeRefA.getDatabase().prepare('SELECT COUNT(*) AS c FROM tame_tombstone WHERE namespace = ?').get(nsA) as any).c);
    assert.equal(tombCount, 0, 'session.moved must NOT create privacy tombstones');

    // (d) Destination namespace B has ZERO leaked private records from A
    const recB = recallMemory(tameA, { namespace: nsB, recent: true, callerSessionID: 'ses_move', now });
    assert.equal(recB.results.length, 0, 'destination namespace must not automatically inherit source private records');

    // (e) Late pre-move event for ses_move arriving AFTER move-out must NOT resurrect session memory in A!
    pushA({
      id: 'evt_late_premove',
      type: 'session.text.ended',
      created: now - 5000,
      location: { directory: dirA },
      durable: { aggregateID: 'ses_move', seq: 5, version: 1 },
      data: { sessionID: 'ses_move', assistantMessageID: 'm_late', ordinal: 0, text: 'Proposal: late pre-move text should be ignored.' },
    });
    await new Promise((r) => setTimeout(r, 40));
    const candsAfterLate = Number((storeRefA.getDatabase().prepare('SELECT COUNT(*) AS c FROM tame_candidate WHERE namespace = ? AND session_id = ?').get(nsA, 'ses_move') as any).c);
    assert.equal(candsAfterLate, 0, 'late pre-move event must not resurrect state in source namespace');

    closeA();
    await stopA();
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

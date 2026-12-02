import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { recallMemory, expandMemoryRecord, UNTRUSTED_MEMORY_NOTICE } from '../src/memory/retrieval.ts';
import { parseOptions } from '../src/config.ts';
import { setupMemory, TOOL_NAME } from '../src/memory.ts';
import { TAME_DEFAULTS, type ExtractedCandidate } from '../src/memory/types.ts';

function makeCand(overrides: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    scope: 'project',
    scopeID: '/repo',
    kind: 'CONSTRAINT',
    key: 'policy.git.commitPush',
    value: 'deny_without_approval',
    text: 'Açık onay olmadan git commit ve push yapılmayacak.',
    polarity: 'negative',
    conditions: ['açık onay olmadan'],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: 1_700_000_000_000,
    sourceIdentity: 'evt_1:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm1', eventID: 'evt_1' }],
    parserReasons: ['USER_CONSTRAINT_SIGNAL'],
    ...overrides,
  };
}

test('F06: parseOptions validates memory.tame strictly and preserves default-off compatibility', () => {
  const def = parseOptions({});
  assert.equal(def.memory.tame, undefined, 'default memory options must remain untouched when tame is omitted');

  const cfg = parseOptions({
    memory: {
      enabled: true,
      tame: { enabled: true, mode: 'active', acceptThreshold: 75, holdThreshold: 50, recallLimit: 5 },
    },
  });
  assert.equal(cfg.memory.tame?.enabled, true);
  assert.equal(cfg.memory.tame?.mode, 'active');
  assert.equal(cfg.memory.tame?.autoInject, false);

  assert.throws(() => parseOptions({ memory: { enabled: true, tame: { unknownKey: 1 } } }), /unknown/i);
  assert.throws(() => parseOptions({ memory: { enabled: true, tame: { enabled: true, autoInject: true } } }), /autoInject/i);
  assert.throws(() => parseOptions({ memory: { enabled: true, tame: { enabled: true, mode: 'invalid' } } }), /mode/i);
  assert.throws(() => parseOptions({ memory: { enabled: true, tame: { enabled: true, holdThreshold: 80, acceptThreshold: 70 } } }), /threshold/i);
});

test('F06: recallMemory enforces visibility before ranking, normalizes BM25, respects token cap, and supports progressive detail expansion', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS);

  const r1 = tame.ingestCandidate(makeCand({ sourceIdentity: 'evt_r1:0' }));
  const r2 = tame.ingestCandidate(makeCand({
    kind: 'LESSON',
    key: 'schema.field.plan.state',
    value: 'use:plan.state_not:plan.status',
    text: 'Lesson: in src/plan.ts:42 use plan.state instead of plan.status to avoid TS2339.',
    polarity: 'positive',
    conditions: [],
    entities: ['src/plan.ts:42', 'TS2339'],
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'CORROBORATED',
    sourceIdentity: 'evt_r2:0',
  }));
  // Foreign namespace record with identical keywords must never surface
  tame.ingestCandidate(makeCand({
    namespace: 'proj:/foreign',
    projectID: '/foreign',
    scopeID: '/foreign',
    text: 'Foreign secret project commit and push policy for plan.state.',
    sourceIdentity: 'evt_for:0',
    evidenceRefs: [{ namespace: 'proj:/foreign', sessionID: 'ses_f', messageID: 'mf1', eventID: 'evt_for' }],
  }));

  const recall = recallMemory(tame, {
    namespace: 'proj:/repo',
    query: 'plan.state TS2339',
    sessionID: 'ses_1',
    limit: 5,
    tokenBudget: 1200,
  });
  assert.equal(recall.untrustedDataNotice, UNTRUSTED_MEMORY_NOTICE);
  assert.equal(recall.results.length, 1);
  assert.equal(recall.results[0].id, r2.recordID);
  assert.ok(recall.results[0].rank >= 0 && recall.results[0].rank <= 1, 'normalized rank must be in [0, 1]');

  // Access count increments only on actual authorized retrieval
  assert.equal(tame.getById('proj:/repo', r2.recordID!)?.accessCount, 1);
  assert.equal(tame.getById('proj:/repo', r1.recordID!)?.accessCount, 0);

  // Progressive detail expansion returns full record + evidence refs; foreign namespace fails closed
  const detail = expandMemoryRecord(tame, 'proj:/repo', r2.recordID!);
  assert.ok(detail);
  assert.equal(detail.record.id, r2.recordID);
  assert.equal(detail.evidence.length, 1);
  assert.equal(expandMemoryRecord(tame, 'proj:/foreign', r2.recordID!), null);

  // Query injection characters do not throw
  const safeInj = recallMemory(tame, {
    namespace: 'proj:/repo',
    query: '"commit" OR NEAR/5 * ^ () [bad]',
    limit: 5,
    tokenBudget: 1200,
  });
  assert.ok(Array.isArray(safeInj.results));

  base.close();
});

test('F06: setupMemory with memory.tame active captures without compaction, keeps trim_history_search backwards-compatible, and respects observe vs active mode', async () => {
  const runScenario = async (mode: 'observe' | 'active') => {
    const tools = new Map<string, any>();
    let promptHook: any;
    const queue: any[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const emit = (ev: any) => { queue.push(ev); const w = wake; wake = null; w?.(); };
    let readyInfo: any;

    const ctx: any = {
      location: { directory: '/tmp/trim-f06-proj' },
      tool: {
        hook: async () => ({ dispose() {} }),
        transform: async (cb: any) => {
          cb({ add: (def: any) => tools.set(def.name, def) });
          return { dispose() {} };
        },
      },
      session: {
        hook: async (name: string, cb: any) => {
          if (name === 'prompt') promptHook = cb;
          return { dispose() {} };
        },
        get: async ({ sessionID }: any) => ({ id: sessionID, parentID: null }),
        context: async () => [],
      },
      event: {
        subscribe: async () => ({
          async *[Symbol.asyncIterator]() {
            while (!closed || queue.length > 0) {
              if (queue.length === 0) await new Promise<void>((r) => { wake = r; });
              while (queue.length > 0) yield queue.shift();
            }
          },
        }),
      },
    };

    const opts = parseOptions({
      memory: {
        enabled: true,
        dbPath: ':memory:',
        tame: { enabled: true, mode },
      },
    });
    const stop = await setupMemory(ctx, opts, { onReady: (info: any) => { readyInfo = info; } });
    await new Promise((r) => setTimeout(r, 15));

    // User delivers explicit constraint with ZERO compaction events!
    await promptHook({
      sessionID: 'ses_live',
      messageID: 'msg_u1',
      prompt: [{ type: 'text', text: 'Bundan sonra açık onay olmadan git commit ve push yapılmayacak.' }],
      delivery: 'queue',
    });
    emit({
      id: 'evt_d1',
      type: 'session.inbox.delivered',
      created: Date.now(),
      location: { directory: '/tmp/trim-f06-proj' },
      durable: { aggregateID: 'ses_live', seq: 1, version: 1 },
      data: { sessionID: 'ses_live', inboxID: 'msg_u1' },
    });
    await new Promise((r) => setTimeout(r, 30));

    const historyTool = tools.get(TOOL_NAME);
    assert.ok(historyTool);

    // Backwards-compatible default call (compaction archive only -> empty because no compaction happened)
    const legacyRes = await historyTool.execute({ query: 'commit push' }, { location: { directory: '/tmp/trim-f06-proj' }, sessionID: 'ses_live' });
    assert.equal(legacyRes.output.results.length, 0);

    // TAME memory query (source: 'memory')
    const memRes = await historyTool.execute({ query: 'commit push', source: 'memory' }, { location: { directory: '/tmp/trim-f06-proj' }, sessionID: 'ses_live' });
    const stats = readyInfo?.getTameStats?.();

    closed = true;
    const w = wake; wake = null; w?.();
    await stop();
    return { memRes, stats };
  };

  // Observe mode: dry-run counters only, ZERO durable records written
  const obs = await runScenario('observe');
  assert.equal(obs.memRes.output.memory.length, 0, 'observe mode must not persist active records');
  assert.equal(obs.stats.mode, 'observe');
  assert.ok(obs.stats.accepted >= 1, 'observe mode must track dry-run decision counters');

  // Active mode: durable constraint captured without compaction and recalled via source='memory'
  const act = await runScenario('active');
  assert.equal(act.memRes.output.memory.length, 1, 'active mode must capture and recall without compaction');
  assert.equal(act.memRes.output.memory[0].kind, 'CONSTRAINT');
  assert.equal(act.memRes.output.memory[0].authority, 'USER_EXPLICIT');
  assert.ok(act.memRes.content.includes(UNTRUSTED_MEMORY_NOTICE));
  assert.equal(act.stats.active, 1);
});

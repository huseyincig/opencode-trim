import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { recallMemory, expandMemoryRecord, formatTameRecall, UNTRUSTED_MEMORY_NOTICE } from '../src/memory/retrieval.ts';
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

    // Default call: when TAME is active, omitted `source` searches both compaction archive and TAME ("all");
    // when TAME is observe/off, omitted `source` stays compaction-only.
    const defaultRes = await historyTool.execute({ query: 'commit push' }, { location: { directory: '/tmp/trim-f06-proj' }, sessionID: 'ses_live' });
    assert.equal(defaultRes.output.results.length, 0);

    // Explicit compaction-only call always skips TAME memory
    const compOnlyRes = await historyTool.execute({ query: 'commit push', source: 'compaction' }, { location: { directory: '/tmp/trim-f06-proj' }, sessionID: 'ses_live' });
    assert.equal(compOnlyRes.output.results.length, 0);
    assert.equal(compOnlyRes.output.memory, undefined);

    // TAME memory query (source: 'memory')
    const memRes = await historyTool.execute({ query: 'commit push', source: 'memory' }, { location: { directory: '/tmp/trim-f06-proj' }, sessionID: 'ses_live' });
    const stats = readyInfo?.getTameStats?.();

    closed = true;
    const w = wake; wake = null; w?.();
    await stop();
    return { defaultRes, memRes, stats };
  };

  // Observe mode: dry-run counters only, ZERO durable records written, omitted source stays compaction-only
  const obs = await runScenario('observe');
  assert.equal(obs.defaultRes.output.memory, undefined, 'observe mode omitted source must stay compaction-only');
  assert.equal(obs.memRes.output.memory.length, 0, 'observe mode must not persist active records');
  assert.equal(obs.stats.mode, 'observe');
  assert.ok(obs.stats.accepted >= 1, 'observe mode must track dry-run decision counters');

  // Active mode: durable constraint captured without compaction and recalled BOTH by omitted source (default "all") and source="memory"
  const act = await runScenario('active');
  assert.ok(Array.isArray(act.defaultRes.output.memory) && act.defaultRes.output.memory.length === 1, 'active mode omitted source must default to "all" and return TAME records');
  assert.equal(act.defaultRes.output.memory[0].kind, 'CONSTRAINT');
  assert.equal(act.memRes.output.memory.length, 1, 'active mode must capture and recall without compaction');
  assert.equal(act.memRes.output.memory[0].kind, 'CONSTRAINT');
  assert.equal(act.memRes.output.memory[0].authority, 'USER_EXPLICIT');
  assert.ok(act.memRes.content.includes(UNTRUSTED_MEMORY_NOTICE));
  assert.equal(act.stats.active, 1);
});

test('F07: recall output includes UTC timestamp + relative age and ranks newer ASSISTANT_FINAL_REPORT snapshots above stale ones', () => {
  const db = new DatabaseSync(':memory:');
  const store = openTameStore(db, { ...TAME_DEFAULTS, enabled: true, mode: 'active' });
  const now = Date.parse('2026-12-04T16:00:00Z');
  const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000;
  const tenMinsAgo = now - 10 * 60 * 1000;

  const older = store.ingestCandidate(makeCand({
    kind: 'ARCHITECTURE',
    key: undefined,
    value: undefined,
    conditions: [],
    polarity: 'neutral',
    text: 'Auth audit snapshot: token rotation unresolved and pending verification in src/auth.ts.',
    entities: ['src/auth.ts'],
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'CORROBORATED',
    observedAt: twoDaysAgo,
    sourceTime: twoDaysAgo,
    sourceIdentity: 'evt_f07_old:report',
    sourceRevision: 'rev_old',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm_old', callID: 'call_old', eventID: 'evt_f07_old' }],
    parserReasons: ['ASSISTANT_FINAL_REPORT', 'SESSION_TOOL_CORROBORATED'],
  }), twoDaysAgo);

  const newer = store.ingestCandidate(makeCand({
    kind: 'ARCHITECTURE',
    key: undefined,
    value: undefined,
    conditions: [],
    polarity: 'neutral',
    text: 'Auth audit snapshot: token rotation resolved and verified cleanly in src/auth.ts.',
    entities: ['src/auth.ts'],
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'CORROBORATED',
    observedAt: tenMinsAgo,
    sourceTime: tenMinsAgo,
    sourceIdentity: 'evt_f07_new:report',
    sourceRevision: 'rev_new',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm_new', callID: 'call_new', eventID: 'evt_f07_new' }],
    parserReasons: ['ASSISTANT_FINAL_REPORT', 'SESSION_TOOL_CORROBORATED'],
  }), tenMinsAgo);

  assert.ok(older.recordID && newer.recordID, 'Expected both reports admitted');

  const rec = recallMemory(store, {
    namespace: 'proj:/repo',
    query: 'Auth audit snapshot token rotation',
    callerSessionID: 'ses_1',
    currentSessionID: 'ses_1',
    now,
    limit: 5,
  });
  assert.equal(rec.results.length, 2);
  assert.equal(rec.results[0].id, newer.recordID, 'Newer ASSISTANT_FINAL_REPORT snapshot must outrank stale report');
  assert.ok(rec.results[0].rank > rec.results[1].rank + 0.04, `Expected meaningful freshness separation (${rec.results[0].rank} vs ${rec.results[1].rank})`);

  const formatted = formatTameRecall(rec);
  assert.ok(formatted.includes('at:2026-12-04T15:50Z (10m ago)'), `Expected UTC timestamp + age in formatted recall: ${formatted}`);
  assert.ok(formatted.includes('at:2026-12-02T16:00Z (2d ago)'), `Expected older UTC timestamp + age in formatted recall: ${formatted}`);
  db.close();
});

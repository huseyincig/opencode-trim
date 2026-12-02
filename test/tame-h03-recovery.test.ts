import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { parseOptions } from '../src/config.ts';
import { setupMemory } from '../src/memory.ts';
import { TAME_DEFAULTS, type ExtractedCandidate } from '../src/memory/types.ts';

const T0 = 1_760_000_000_000;

function makeCand(overrides: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_h03',
    scope: 'project',
    scopeID: '/repo',
    kind: 'DECISION',
    key: undefined,
    value: undefined,
    text: 'Kararımız: deterministik atomik envelope transaction kullanacağız.',
    polarity: 'positive',
    conditions: [],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: T0,
    sourceTime: T0,
    sourceIdentity: 'evt_env_1:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_h03', messageID: 'm1', eventID: 'evt_env_1' }],
    parserReasons: ['USER_DECISION_SIGNAL'],
    ...overrides,
  };
}

test('H03-T08: ingestEnvelope commits all candidates + NO_CANDIDATE receipt atomically, rolls back whole envelope on DEFER_BUDGET, and keeps cursor BigInt-monotonic', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tight = openTameStore(base.getDatabase()!, { ...TAME_DEFAULTS, activeBudgetBytes: 700 }, 'proj:/repo');

  // 1. Atomic multi-candidate rollback on DEFER_BUDGET on candidate #2: candidate #1 MUST roll back and cursor MUST NOT advance!
  const c1 = makeCand({ key: 'project.rule.one', value: 'v1', text: 'Kararımız: birinci kuralı kaydet.', sourceIdentity: 'evt_multi:0' });
  const c2 = makeCand({ key: 'project.rule.two', value: 'v2', text: `Kararımız: ikinci kural bütçeyi aşar ${'uzun '.repeat(120)}.`, sourceIdentity: 'evt_multi:1' });
  const defRes = tight.ingestEnvelope({
    namespace: 'proj:/repo',
    sessionID: 'ses_h03',
    eventKey: 'evt_multi',
    eventID: 'evt_multi',
    sequence: '10',
    candidates: [c1, c2],
    now: T0,
  });
  assert.equal(defRes.deferred, true, 'Envelope with DEFER_BUDGET on candidate #2 must defer whole envelope');
  assert.equal(tight.stats('proj:/repo').active, 0, 'Candidate #1 must roll back atomically when candidate #2 defers');
  assert.equal(tight.getCursor('proj:/repo', 'ses_h03'), null, 'Cursor MUST NOT advance on deferred envelope');

  // 2. NO_CANDIDATE envelope writes an atomic event receipt and advances cursor
  const noCandRes = tight.ingestEnvelope({
    namespace: 'proj:/repo',
    sessionID: 'ses_h03',
    eventKey: 'evt_empty_1',
    eventID: 'evt_empty_1',
    sequence: '10',
    candidates: [],
    now: T0 + 1000,
  });
  assert.equal(noCandRes.duplicateReceipt, false);
  assert.equal(tight.getCursor('proj:/repo', 'ses_h03')?.lastSequence, '10');

  // Duplicate NO_CANDIDATE delivery hits event receipt cleanly
  const noCandDup = tight.ingestEnvelope({
    namespace: 'proj:/repo',
    sessionID: 'ses_h03',
    eventKey: 'evt_empty_1',
    eventID: 'evt_empty_1',
    sequence: '10',
    candidates: [],
    now: T0 + 1500,
  });
  assert.equal(noCandDup.duplicateReceipt, true);

  // 3. Monotonic BigInt cursor: out-of-order seq '9' MUST NOT regress cursor '10' (even though '9' > '10' lexicographically!)
  tight.ingestEnvelope({
    namespace: 'proj:/repo',
    sessionID: 'ses_h03',
    eventKey: 'evt_ooo_9',
    eventID: 'evt_ooo_9',
    sequence: '9',
    candidates: [],
    now: T0 + 2000,
  });
  assert.equal(tight.getCursor('proj:/repo', 'ses_h03')?.lastSequence, '10', 'Cursor must use numeric BigInt comparison and never regress from 10 to 9');

  tight.close();
  base.close();
});

test('H03-T05/T21: stream EOF triggers bounded reconnect, sets gapUnknown & degraded health honestly, and failed prompt hook marks promptHookRegistered=false', async () => {
  const opts = parseOptions({
    memory: {
      enabled: true,
      dbPath: ':memory:',
      tame: { enabled: true, mode: 'active', acceptThreshold: 60, holdThreshold: 40 },
    },
  });

  let subscribeCalls = 0;
  let secondStreamOpen = false;
  const ctx: any = {
    location: { directory: '/tmp/h03-reconnect' },
    session: {
      get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: '/tmp/h03-reconnect' } }),
      hook: async (name: string) => {
        // Simulate missing/failing prompt hook on host!
        if (name === 'prompt') throw new Error('prompt hook unsupported');
        return { dispose() {} };
      },
    },
    tool: {
      hook: async () => ({ dispose() {} }),
      transform: async () => ({ dispose() {} }),
    },
    event: {
      subscribe: async ({ signal }: any) => {
        subscribeCalls += 1;
        const callNum = subscribeCalls;
        return {
          async *[Symbol.asyncIterator]() {
            if (callNum === 1) {
              // First stream ends unexpectedly (EOF) immediately!
              return;
            }
            secondStreamOpen = true;
            await new Promise<void>((r) => signal?.addEventListener('abort', () => r(), { once: true }));
          },
        };
      },
    },
  };

  let getStats: any;
  const stop = await setupMemory(ctx, opts, { onReady: (r: any) => { getStats = r.getTameStats; } });

  // Wait for first stream EOF + bounded backoff reconnect
  await new Promise((r) => setTimeout(r, 320));

  const stats = getStats();
  assert.ok(subscribeCalls >= 2, `Expected reconnect after stream EOF, got subscribeCalls=${subscribeCalls}`);
  assert.equal(secondStreamOpen, true, 'Second stream should have reconnected');
  assert.equal(stats.promptHookRegistered, false, 'Failed prompt hook must be reported honestly as false');
  assert.equal(stats.historyCapability, 'capture-only', 'v2.4.3 Promise plugin must report capture-only honestly');
  assert.equal(stats.gapUnknown, true, 'Unexpected stream EOF must set gapUnknown=true');
  assert.equal(stats.health, 'degraded', 'Missing prompt hook + stream EOF gap must report degraded health');

  await stop();
});

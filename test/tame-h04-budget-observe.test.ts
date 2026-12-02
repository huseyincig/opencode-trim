import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { recallMemory, formatTameRecall } from '../src/memory/retrieval.ts';
import { setupMemory } from '../src/memory.ts';
import { parseOptions } from '../src/config.ts';
import { TAME_DEFAULTS, type ExtractedCandidate } from '../src/memory/types.ts';

function makeCand(over: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  const now = 1_700_000_000_000;
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    scope: 'project',
    scopeID: '/repo',
    kind: 'DECISION',
    key: undefined,
    value: undefined,
    text: 'Keep default settings minimal and deterministic.',
    polarity: 'positive',
    conditions: [],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    rawQuote: over.text ?? 'Keep default settings minimal and deterministic.',
    parserReasons: [],
    sourceIdentity: `evt_${Math.random().toString(16).slice(2, 10)}:0`,
    observedAt: now,
    sourceTime: now,
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm1', eventID: 'e1' }],
    ...over,
  };
}

test('H04-T09: per-memory evidence cap (<=12), candidate hard pre-check, admission-before-eviction incumbent protection, historical cap, and rate-limited accessCount', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const db = base.getDatabase()!;
  const opts = {
    ...TAME_DEFAULTS,
    activeBudgetBytes: 950,
    candidateBudgetBytes: 300,
    recordTargetBytes: 1024,
  };
  const tame = openTameStore(db, opts, 'proj:/repo');

  // 1. Per-memory evidence cap <= 12 even after 20 duplicate links
  const seed = makeCand({
    sourceIdentity: 'evt_dup_0:0',
    kind: 'CONSTRAINT',
    key: 'git.push',
    value: 'deny_without_approval',
    text: 'Never push without explicit user approval.',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm_0', eventID: 'e_0' }],
  });
  const r0 = tame.ingestCandidate(seed, { now: 1_700_000_000_000 });
  assert.equal(r0.decision.action, 'ACCEPT_ACTIVE');
  for (let i = 1; i <= 20; i++) {
    tame.ingestCandidate(
      makeCand({
        sourceIdentity: `evt_dup_${i}:0`,
        kind: 'CONSTRAINT',
        key: 'git.push',
        value: 'deny_without_approval',
        text: 'Never push without explicit user approval.',
        evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: `m_${i}`, eventID: `e_${i}` }],
      }),
      { now: 1_700_000_000_000 + i * 1000 },
    );
  }
  const ev = tame.getEvidence('proj:/repo', r0.recordID!);
  assert.ok(ev.length <= 12, `per-memory evidence must be capped at <= 12, got ${ev.length}`);

  // 2. Rate-limited accessCount: 10 rapid queries within the same second only bump once
  const t0 = 1_700_000_100_000;
  for (let i = 0; i < 10; i++) {
    tame.recordAccess('proj:/repo', r0.recordID!, t0 + i * 10);
  }
  const afterSpam = tame.getById('proj:/repo', r0.recordID!);
  assert.equal(afterSpam?.accessCount, 1, 'rapid spam accesses within cooldown must not inflate accessCount');
  tame.recordAccess('proj:/repo', r0.recordID!, t0 + 120_000);
  assert.equal(tame.getById('proj:/repo', r0.recordID!)?.accessCount, 2, 'access after cooldown increments once');

  // 3. Candidate hard pre-check: oversized HOLD_CANDIDATE must NOT evict existing candidates or exceed candidateBudgetBytes
  const okHold = makeCand({
    sourceIdentity: 'evt_hold_small:0',
    kind: 'LESSON',
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'CORROBORATED',
    refOnly: true,
    entities: ['src/memory/store.ts'],
    text: 'Short held lesson candidate.',
  });
  const rOkHold = tame.ingestCandidate(okHold, { now: t0 + 1000 });
  assert.equal(rOkHold.decision.action, 'HOLD_CANDIDATE');
  const beforeCandCount = Number((db.prepare('SELECT COUNT(*) AS c FROM tame_candidate').get() as any).c);
  assert.equal(beforeCandCount, 1);

  const hugeHold = makeCand({
    sourceIdentity: 'evt_hold_huge:0',
    kind: 'LESSON',
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'CORROBORATED',
    refOnly: true,
    entities: ['src/memory/store.ts'],
    text: 'X'.repeat(400), // exceeds candidateBudgetBytes (300)
  });
  const rHugeHold = tame.ingestCandidate(hugeHold, { now: t0 + 2000 });
  assert.equal(rHugeHold.decision.action, 'HOLD_CANDIDATE');
  const cands = db.prepare('SELECT source_identity, logical_bytes FROM tame_candidate').all() as any[];
  assert.equal(cands.length, 1, 'oversized candidate must not evict smaller existing candidate');
  assert.equal(cands[0].source_identity, 'evt_hold_small:0');
  assert.ok(cands.reduce((s, r) => s + Number(r.logical_bytes), 0) <= opts.candidateBudgetBytes);

  // 4. Admission-before-eviction: lower-value newcomer must NOT evict higher-value active incumbent
  const highIncumbent = makeCand({
    sourceIdentity: 'evt_high_inc:0',
    kind: 'DECISION',
    key: 'arch.db',
    value: 'sqlite',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    text: 'Use embedded SQLite with FTS5 for deterministic storage and zero runtime dependencies across all platforms.',
  });
  const rHigh = tame.ingestCandidate(highIncumbent, { now: t0 + 3000 });
  assert.equal(rHigh.decision.action, 'ACCEPT_ACTIVE');

  // Fill remaining active budget with a lower-value newcomer that would force evicting highIncumbent
  const lowNewcomer = makeCand({
    sourceIdentity: 'evt_low_new:0',
    kind: 'LESSON',
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'CORROBORATED',
    entities: ['src/memory/store.ts'],
    text: 'Observed temporary build warning in scratch directory during local exploration: ' + 'z'.repeat(240),
  });
  const rLow = tame.ingestCandidate(lowNewcomer, { now: t0 + 4000 });
  assert.equal(rLow.decision.action, 'DEFER_BUDGET', 'lower-value newcomer must not evict higher-value active incumbent');
  assert.ok(tame.getById('proj:/repo', rHigh.recordID!), 'higher-value incumbent must survive');

  // 5. Historical quota cap: many superseded records get trimmed during maintenance instead of growing unbounded
  const base2 = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const db2 = base2.getDatabase()!;
  const tame2 = openTameStore(db2, { ...TAME_DEFAULTS, activeBudgetBytes: 8192 }, 'proj:/repo');
  for (let i = 0; i < 40; i++) {
    tame2.ingestCandidate(
      makeCand({
        sourceIdentity: `evt_hist_${i}:0`,
        kind: 'DECISION',
        key: 'config.mode',
        value: `v${i}`,
        text: `Set config.mode to v${i} with explanation: ${'a'.repeat(180)}`,
        observedAt: t0 + i * 1000,
        sourceTime: t0 + i * 1000,
      }),
      { now: t0 + i * 1000 },
    );
  }
  tame2.runMaintenance('proj:/repo', t0 + 60_000);
  const histBytes = Number(
    (db2.prepare(`SELECT COALESCE(SUM(logical_bytes), 0) AS total FROM tame_memory WHERE namespace = 'proj:/repo' AND status != 'ACTIVE'`).get() as any).total,
  );
  assert.ok(histBytes <= 4096, `historical bytes must be bounded under historical quota (<= 4096), got ${histBytes}`);
  base2.close();
  base.close();
});

test('H04-T12: recall enforces full serialized content+output budget even on item #1, shrinks safely, and keeps list minimal', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/repo');
  const now = 1_700_000_000_000;

  // Insert 3 verbose records with multiple evidence refs and safeExcerpts
  for (let i = 0; i < 3; i++) {
    tame.ingestCandidate(
      makeCand({
        sourceIdentity: `evt_bud_${i}:0`,
        kind: 'DECISION',
        text: `Decision ${i} about token budget enforcement: ` + 'detailed constraint context word '.repeat(14),
        evidenceRefs: [
          { namespace: 'proj:/repo', sessionID: 'ses_1', messageID: `m_${i}_a`, safeExcerpt: 'E'.repeat(220) },
          { namespace: 'proj:/repo', sessionID: 'ses_1', messageID: `m_${i}_b`, safeExcerpt: 'F'.repeat(220) },
          { namespace: 'proj:/repo', sessionID: 'ses_1', messageID: `m_${i}_c`, safeExcerpt: 'G'.repeat(220) },
        ],
        observedAt: now + i * 1000,
        sourceTime: now + i * 1000,
      }),
      { now: now + i * 1000 },
    );
  }

  // Tight 200-token budget (600 bytes conservative cap across content + structured output)
  const rec = recallMemory(tame, {
    namespace: 'proj:/repo',
    query: 'token budget enforcement',
    callerSessionID: 'ses_1',
    tokenBudget: 200,
    limit: 5,
    now: now + 10_000,
  });

  assert.ok(rec.results.length >= 1, 'should still return a safely shrunk item #1');
  assert.equal(rec.truncated, true, 'must flag truncation under tight budget');
  // List view must be minimal: at most 1 compact evidenceRef and NO safeExcerpt dump
  for (const item of rec.results) {
    assert.ok(item.evidenceRefs.length <= 1, 'list view should include at most 1 compact primary evidenceRef');
    assert.equal(item.evidenceRefs[0]?.safeExcerpt, undefined, 'list view must omit safeExcerpt dump');
  }
  const contentBytes = Buffer.byteLength(formatTameRecall(rec), 'utf8');
  const outputBytes = Buffer.byteLength(JSON.stringify(rec.results), 'utf8');
  assert.ok(
    contentBytes + outputBytes <= 200 * 4,
    `full serialized content (${contentBytes}B) + output (${outputBytes}B) must respect tight 200-token cap (<= 800B)`,
  );
  base.close();
});

test('H04-T19: observe mode is strictly side-effect-free (zero TAME DDL, zero DB writes/mutations, counters-only)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-h04-obs-'));
  const dbPath = join(dir, 'memory.db');
  try {
    const tools = new Map<string, any>();
    const promptHooks: Array<(ev: any) => any> = [];
    const handlers: Array<(ev: any) => any> = [];
    let pushEvent!: (ev: any) => void;
    let finishStream!: () => void;

    const eventStream = {
      async *[Symbol.asyncIterator]() {
        while (true) {
          const next = await new Promise<any>((resolve) => {
            pushEvent = resolve;
            finishStream = () => resolve(null);
          });
          if (!next) return;
          yield next;
        }
      },
    };

    const ctx: any = {
      location: { directory: dir },
      tool: {
        hook: async () => ({ dispose() {} }),
        transform: async (fn: any) => {
          fn({ add: (spec: any) => tools.set(spec.name, spec) });
          return { dispose() {} };
        },
      },
      session: {
        hook: async (name: string, fn: any) => {
          if (name === 'prompt') promptHooks.push(fn);
          return { dispose() {} };
        },
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dir } }),
      },
      event: {
        subscribe: async () => eventStream,
      },
    };

    let getTameStats: any;
    const opts = parseOptions({
      memory: {
        enabled: true,
        dbPath,
        tame: { enabled: true, mode: 'observe' },
      },
    });
    const dispose = await setupMemory(ctx, opts, {
      onReady: (info: any) => { getTameStats = info.getTameStats; },
    });

    // Trigger a realistic user constraint in observe mode
    for (const fn of promptHooks) {
      await fn({
        sessionID: 'ses_obs',
        messageID: 'msg_obs_1',
        prompt: [{ type: 'text', text: 'Asla kullanici onayi olmadan git push yapma.' }],
      });
    }
    pushEvent({
      id: 'evt_obs_1',
      type: 'session.inbox.delivered',
      location: { directory: dir },
      created: Date.now(),
      durable: { seq: 1 },
      data: { sessionID: 'ses_obs', inboxID: 'msg_obs_1' },
    });
    await new Promise((r) => setTimeout(r, 60));

    // Verify observe counters counted the accepted shadow decision
    const snap = getTameStats();
    assert.equal(snap.mode, 'observe');
    assert.ok(snap.accepted >= 1, `observe shadow counter must track accepted decisions, got ${JSON.stringify(snap)}`);

    // Verify recall in observe mode returns empty without touching DB
    const searchTool = tools.get('trim_history_search');
    const memRes = await searchTool.execute(
      { source: 'memory', query: 'git push' },
      { location: { directory: dir }, sessionID: 'ses_obs' },
    );
    assert.equal(memRes.output.memory.length, 0);
    assert.match(memRes.content, /observe mode/i);

    finishStream();
    await dispose();

    // CRITICAL T19 assertion: ZERO tame_* tables were created in memory.db!
    const verify = openMemoryStore({ dbPath, retentionDays: 60 });
    const tameTables = verify.getDatabase()!
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'tame_%'`)
      .all() as any[];
    assert.equal(tameTables.length, 0, `observe mode must perform ZERO TAME DDL, found tables: ${tameTables.map((t) => t.name).join(', ')}`);
    verify.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('H04-T20: source=memory enforces SQL days filter and explicitly rejects unsupported section/fullSection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-h04-t20-'));
  const dbPath = join(dir, 'memory.db');
  try {
    const tools = new Map<string, any>();
    let finishStream!: () => void;
    const eventStream = {
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((resolve) => { finishStream = resolve; });
      },
    };
    const ctx: any = {
      location: { directory: dir },
      tool: {
        hook: async () => ({ dispose() {} }),
        transform: async (fn: any) => {
          fn({ add: (spec: any) => tools.set(spec.name, spec) });
          return { dispose() {} };
        },
      },
      session: {
        hook: async () => ({ dispose() {} }),
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dir } }),
      },
      event: { subscribe: async () => eventStream },
    };
    let readyStore: any;
    const opts = parseOptions({
      memory: { enabled: true, dbPath, tame: { enabled: true, mode: 'active' } },
    });
    const dispose = await setupMemory(ctx, opts, {
      onReady: (info: any) => { readyStore = info.store; },
    });

    const ns = `proj:${dir}`;
    const tame = openTameStore(readyStore.getDatabase(), opts.memory.tame, ns);
    const now = Date.now();
    const oldMs = now - 20 * 86_400_000;
    tame.ingestCandidate(
      makeCand({
        namespace: ns,
        projectID: dir,
        scopeID: dir,
        sourceIdentity: 'evt_old_days:0',
        text: 'Legacy deployment constraint from twenty days ago.',
        observedAt: oldMs,
        sourceTime: oldMs,
        evidenceRefs: [{ namespace: ns, sessionID: 'ses_1', messageID: 'm_old' }],
      }),
      { now: oldMs },
    );
    tame.ingestCandidate(
      makeCand({
        namespace: ns,
        projectID: dir,
        scopeID: dir,
        sourceIdentity: 'evt_new_days:0',
        text: 'Fresh deployment constraint from today.',
        observedAt: now - 1000,
        sourceTime: now - 1000,
        evidenceRefs: [{ namespace: ns, sessionID: 'ses_1', messageID: 'm_new' }],
      }),
      { now },
    );

    const searchTool = tools.get('trim_history_search');
    const within7 = await searchTool.execute(
      { source: 'memory', query: 'deployment constraint', days: 7 },
      { location: { directory: dir }, sessionID: 'ses_1' },
    );
    assert.equal(within7.output.memory.length, 1, 'days=7 must filter out 20-day-old TAME records');
    assert.match(within7.output.memory[0].text, /Fresh deployment/);

    // section and fullSection must be explicitly rejected on source='memory'
    await assert.rejects(
      () => searchTool.execute(
        { source: 'memory', query: 'deployment', section: 'Decisions' },
        { location: { directory: dir }, sessionID: 'ses_1' },
      ),
      /section/i,
    );
    await assert.rejects(
      () => searchTool.execute(
        { source: 'memory', query: 'deployment', fullSection: true },
        { location: { directory: dir }, sessionID: 'ses_1' },
      ),
      /fullSection/i,
    );

    finishStream();
    await dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

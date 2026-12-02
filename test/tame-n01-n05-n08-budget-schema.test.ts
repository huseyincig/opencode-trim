import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { expandMemoryRecord, formatExpandedDetail } from '../src/memory/retrieval.ts';
import { setupMemory, TOOL_NAME } from '../src/memory.ts';
import { parseOptions } from '../src/config.ts';
import { TAME_DEFAULTS, type ExtractedCandidate } from '../src/memory/types.ts';

function envelopeBytes(content: string, output: unknown): number {
  return Buffer.byteLength(content, 'utf8') + Buffer.byteLength(JSON.stringify(output), 'utf8');
}

test('N01 & N08: source=all enforces unified serialized UTF-8 content+output budget across compaction+TAME (including fullSection, Unicode, fallback) and declares truncated in tool output schema', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-n01-all-'));
  const dbPath = join(dir, 'memory.db');
  try {
    const tools = new Map<string, any>();
    let readyStore: any;
    let searchHookCount = -1;
    let finishStream!: () => void;
    const stream = {
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((resolve) => { finishStream = resolve; });
      },
    };
    const ctx: any = {
      location: { directory: dir },
      tool: {
        hook: async () => ({ dispose() {} }),
        transform: async (fn: any) => { fn({ add: (s: any) => tools.set(s.name, s) }); return { dispose() {} }; },
      },
      session: {
        hook: async () => ({ dispose() {} }),
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dir } }),
      },
      event: { subscribe: async () => stream },
    };

    const budgetTokens = 500; // 2000 UTF-8 bytes unified ceiling
    const maxBytes = budgetTokens * 4;
    const opts = parseOptions({
      memory: {
        enabled: true,
        dbPath,
        tame: { enabled: true, mode: 'active', recallEstimatedTokenBudget: budgetTokens },
      },
    });
    const dispose = await setupMemory(ctx, opts, {
      onReady: (info: any) => { readyStore = info.store; },
      onSearch: (info: any) => { searchHookCount = info.results.length; },
    });

    const historyTool = tools.get(TOOL_NAME);
    assert.ok(historyTool);

    // N08: output schema explicitly declares optional boolean `truncated`
    assert.deepEqual(
      historyTool.output?.properties?.truncated,
      { type: 'boolean' },
      'trim_history_search output schema must explicitly declare truncated: { type: "boolean" }',
    );

    // Seed 6 huge compaction summaries with Turkish/CJK/emoji + 6 verbose TAME records
    const now = Date.now();
    for (let i = 0; i < 6; i++) {
      readyStore.archive({
        event_id: `comp_n01_${i}`,
        project: dir,
        session_id: 'ses_1',
        model: 'test-model',
        reason: 'auto',
        created_at: now - i * 1000,
        text: `## Decisions\nKarar ${i}: bütçe kontrolü 日本語 🚀 ${'detaylı mimari açıklama '.repeat(80)}`,
        tokens: {},
        context_before_tokens: 50000,
        context_after_tokens: 5000,
      });
    }
    const ns = `proj:${dir}`;
    const tame = openTameStore(readyStore.getDatabase(), opts.memory.tame, ns);
    for (let i = 0; i < 6; i++) {
      tame.ingestCandidate({
        namespace: ns,
        projectID: dir,
        sessionID: 'ses_1',
        scope: 'project',
        scopeID: dir,
        kind: 'DECISION',
        text: `TAME Karar ${i}: bütçe kontrolü şğüöçıİ 🚀 ` + 'uzun kural metni '.repeat(22),
        rawQuote: `TAME Karar ${i}`,
        polarity: 'positive',
        conditions: [],
        entities: [],
        sourceRole: 'user',
        authority: 'USER_EXPLICIT',
        evidenceLevel: 'DIRECT',
        observedAt: now - i * 1000,
        sourceTime: now - i * 1000,
        sourceIdentity: `evt_n01_m_${i}:0`,
        evidenceRefs: [{ namespace: ns, sessionID: 'ses_1', messageID: `m_${i}` }],
        parserReasons: [],
      }, { now: now - i * 1000 });
    }

    // Query source: 'all' with max limit=20 and fullSection=true!
    const res = await historyTool.execute(
      { source: 'all', query: 'bütçe kontrolü', limit: 20, fullSection: true },
      { location: { directory: dir }, sessionID: 'ses_1' },
    );
    const totalBytes = envelopeBytes(res.content, res.output);
    assert.ok(
      totalBytes <= maxBytes,
      `source="all" real content+output (${totalBytes}B) must stay strictly <= ${maxBytes}B`,
    );
    assert.equal(res.output.truncated, true, 'truncated flag must be true when combined results are bounded');
    // Text and JSON result counts must match what onSearch received
    assert.equal(
      searchHookCount,
      res.output.results.length + res.output.memory.length,
      'onSearch must report the exact returned result count',
    );
    // Every JSON memory ID returned must appear in content text (consistent dual representation)
    for (const m of res.output.memory) {
      assert.ok(res.content.includes(m.id), `returned JSON memory ${m.id} must also appear in formatted content`);
    }

    finishStream();
    await dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('N05: expandMemoryRecord enforces hard UTF-8 output cap even when metadata alone exceeds minimum budget (safe abstention, zero access bump)', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const longPath = '/very/long/monorepo/namespace/path/' + 'segment_'.repeat(30) + 'repo';
  const ns = `proj:${longPath}`;
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, ns);
  const now = 1_770_000_000_000;

  // Adversarial metadata-heavy record: long namespace + long projectID + long scopeID + long conditions + long key/value
  const cand: ExtractedCandidate = {
    namespace: ns,
    projectID: longPath,
    sessionID: 'ses_1',
    scope: 'project',
    scopeID: longPath,
    kind: 'CONSTRAINT',
    key: 'policy.deployment.production.approval.gate',
    value: 'deny_without_two_independent_approvals_and_signed_tag',
    text: 'Never deploy without signed tag and approval.',
    rawQuote: 'Never deploy without signed tag and approval.',
    polarity: 'conditional',
    conditions: [
      'only on production release branches matching release/*',
      'except emergency hotfix with explicit incident ticket',
      'requires passing full verification suite without skipped tests',
    ],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: now,
    sourceTime: now,
    sourceRevision: 'snap_' + 'a'.repeat(48),
    sourceIdentity: 'evt_n05_meta:0',
    evidenceRefs: [{ namespace: ns, sessionID: 'ses_1', messageID: 'm_meta' }],
    parserReasons: [],
  };
  const ins = tame.ingestCandidate(cand, { now });
  assert.equal(ins.decision.action, 'ACCEPT_ACTIVE');

  // Tight 200-token budget (800B hard ceiling): metadata alone exceeds 800B!
  const detail = expandMemoryRecord(tame, ns, ins.recordID!, now + 1000, {
    callerSessionID: 'ses_1',
    tokenBudget: 200,
  });
  assert.ok(detail, 'authorized record must return safe abstention detail rather than null/not-found');
  const content = formatExpandedDetail(detail!);
  const output = {
    results: [],
    detail: detail!.record,
    ...(detail!.truncated ? { truncated: true } : {}),
    untrustedDataNotice: detail!.untrustedDataNotice,
  };
  const bytes = envelopeBytes(content, output);
  assert.ok(bytes <= 200 * 4, `hard cap violated: real expand content+output is ${bytes}B > 800B`);
  assert.equal(detail!.budgetExceeded, true, 'must flag budgetExceeded when required metadata cannot fit safely');
  assert.equal(detail!.record, null, 'must abstain (detail=null) instead of returning broken/partial conditions');
  assert.equal(tame.getById(ns, ins.recordID!)?.accessCount, 0, 'abstained expand must NOT increment accessCount');

  base.close();
});

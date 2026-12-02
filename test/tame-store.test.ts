import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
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

test('F05: additive TAME migration preserves existing memory.db tables and commits memory+evidence+FTS+receipt+cursor atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-tame-store-'));
  const dbPath = join(dir, 'memory.db');
  try {
    // 1. Pre-populate an existing opencode-trim memory.db (compaction archive + vault)
    const base = openMemoryStore({ dbPath, retentionDays: 60 });
    const arch = base.archive({
      event_id: 'cmp_legacy_1',
      project: '/repo',
      session_id: 'ses_old',
      model: 'm',
      reason: 'manual',
      created_at: Date.now(),
      text: '## Objective\nExisting compaction archive must stay intact.',
    });
    assert.equal(arch.inserted, true);

    // 2. Open additive TAME store on the same connection
    const db = base.getDatabase();
    assert.ok(db, 'memory-store must expose shared DatabaseSync handle');
    const tame = openTameStore(db, TAME_DEFAULTS);

    // Existing archive still untouched and searchable
    const oldHits = base.search({ project: '/repo', query: 'compaction archive' });
    assert.equal(oldHits.length, 1);

    // 3. Atomic ingest + idempotent duplicate receipt replay
    const c1 = makeCand();
    const r1 = tame.ingestCandidate(c1, { sequence: '1' });
    assert.equal(r1.decision.action, 'ACCEPT_ACTIVE');
    assert.ok(r1.recordID);
    assert.equal(r1.duplicateReceipt, false);

    // Replaying exact same sourceIdentity is an idempotent no-op
    const rDup = tame.ingestCandidate(c1, { sequence: '1' });
    assert.equal(rDup.duplicateReceipt, true);
    assert.equal(tame.stats('proj:/repo').active, 1);

    // Cursor advanced atomically with commit
    const cur = tame.getCursor('proj:/repo', 'ses_1', 'events');
    assert.equal(cur?.lastSequence, '1');

    // FTS5 synced automatically and enforces namespace isolation
    const ftsLocal = tame.searchFts('proj:/repo', 'commit push', { limit: 5 });
    assert.equal(ftsLocal.length, 1);
    assert.equal(ftsLocal[0].record.id, r1.recordID);

    const ftsForeign = tame.searchFts('proj:/other', 'commit push', { limit: 5 });
    assert.equal(ftsForeign.length, 0, 'foreign namespace must never see local records');
    assert.equal(tame.getById('proj:/other', r1.recordID!), null, 'foreign getById must fail closed');

    // 4. Authorized typed supersession transitions old row to SUPERSEDED and keeps partial unique ACTIVE slot valid
    const c2 = makeCand({
      value: 'allow_with_ci',
      text: 'Commit ve push CI yeşilse yapılabilir.',
      polarity: 'positive',
      conditions: ['açık onay olmadan'],
      sourceIdentity: 'evt_2:0',
      observedAt: 1_700_000_010_000,
    });
    const r2 = tame.ingestCandidate(c2, { sequence: '2' });
    assert.equal(r2.decision.action, 'SUPERSEDE_TYPED');
    assert.equal(tame.getById('proj:/repo', r1.recordID!)?.status, 'SUPERSEDED');
    assert.equal(tame.getById('proj:/repo', r2.recordID!)?.status, 'ACTIVE');

    // Default active-only FTS returns only the new ACTIVE row; historical mode sees both
    const activeOnly = tame.searchFts('proj:/repo', 'push', { limit: 5, includeHistorical: false });
    assert.equal(activeOnly.length, 1);
    assert.equal(activeOnly[0].record.id, r2.recordID);
    const withHist = tame.searchFts('proj:/repo', 'push', { limit: 5, includeHistorical: true });
    assert.equal(withHist.length, 2);

    // 5. Hard delete purges record, FTS, and blocks re-ingestion via tombstone
    const deleted = tame.hardDeleteRecord('proj:/repo', r2.recordID!);
    assert.equal(deleted, true);
    assert.equal(tame.getById('proj:/repo', r2.recordID!), null);
    assert.equal(tame.searchFts('proj:/repo', 'push', { limit: 5, includeHistorical: false }).length, 0);

    // Re-ingesting the tombstoned sourceIdentity is rejected cleanly
    const reingest = tame.ingestCandidate(c2, { sequence: '3' });
    assert.equal(reingest.duplicateReceipt, true);

    // 6. Restart persistence check: close and re-open DB
    base.close();
    const base2 = openMemoryStore({ dbPath, retentionDays: 60 });
    const tame2 = openTameStore(base2.getDatabase()!, TAME_DEFAULTS);
    assert.equal(tame2.getCursor('proj:/repo', 'ses_1', 'events')?.lastSequence, '2');
    assert.equal(tame2.getById('proj:/repo', r1.recordID!)?.status, 'SUPERSEDED');
    base2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F05: TAME store enforces conflict preservation, budget eviction without touching pinned/constraints, and session delete purge', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tightOpts = { ...TAME_DEFAULTS, activeBudgetBytes: 900 };
  const tame = openTameStore(base.getDatabase()!, tightOpts);

  // 1. Insert protected constraint (~260 logical bytes)
  const c1 = makeCand({ sourceIdentity: 'evt_b1:0' });
  const r1 = tame.ingestCandidate(c1);
  assert.equal(r1.decision.action, 'ACCEPT_ACTIVE');

  // 2. Unproven assistant contradiction against USER_EXPLICIT constraint -> MARK_CONFLICT, existing stays ACTIVE!
  const conflictCand = makeCand({
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'REPORTED',
    value: 'allow_force',
    text: 'Commit ve push serbesttir.',
    polarity: 'positive',
    sourceIdentity: 'evt_b2:0',
  });
  const rConf = tame.ingestCandidate(conflictCand);
  assert.equal(rConf.decision.action, 'MARK_CONFLICT');
  assert.equal(tame.getById('proj:/repo', r1.recordID!)?.status, 'ACTIVE');
  assert.equal(tame.getById('proj:/repo', r1.recordID!)?.hasConflict, true);

  // 3. Budget exhaustion with only protected constraints -> DEFER_BUDGET (never deletes protected constraint!)
  const hugeConstraint = makeCand({
    key: 'policy.deploy.prod',
    value: 'deny',
    text: `Asla onay olmadan deploy yapma. ${'detay '.repeat(140)}`,
    sourceIdentity: 'evt_b3:0',
  });
  const rDefer = tame.ingestCandidate(hugeConstraint);
  assert.equal(rDefer.decision.action, 'DEFER_BUDGET');
  assert.equal(tame.getById('proj:/repo', r1.recordID!)?.status, 'ACTIVE', 'protected constraint must survive budget exhaustion');

  // 4. Session delete purges session-scoped records & cursors while preserving project-scoped records marked source-unavailable
  const sessCand = makeCand({
    scope: 'session',
    scopeID: 'ses_1',
    key: 'session.note.tmp',
    value: 'x',
    text: 'Bu oturumda sadece src/a.ts dosyasına odaklan.',
    sourceIdentity: 'evt_b4:0',
  });
  const rSess = tame.ingestCandidate(sessCand);
  assert.equal(rSess.decision.action, 'ACCEPT_ACTIVE');
  tame.onSessionDeleted('proj:/repo', 'ses_1');
  assert.equal(tame.getById('proj:/repo', rSess.recordID!), null, 'session-scoped record purged on session.deleted');
  assert.equal(tame.getById('proj:/repo', r1.recordID!)?.sourceUnavailable, true, 'project-scoped record flagged sourceUnavailable after session delete');

  base.close();
});

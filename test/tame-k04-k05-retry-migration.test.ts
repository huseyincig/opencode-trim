import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { createTameRuntime } from '../src/memory/runtime.ts';
import { conditionFingerprint } from '../src/memory/dedupe.ts';
import { TAME_DEFAULTS, TAME_SCHEMA_VERSION, type ExtractedCandidate } from '../src/memory/types.ts';

function makeCand(over: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  const now = 1_770_000_000_000;
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    scope: 'project',
    scopeID: '/repo',
    kind: 'DECISION',
    text: 'Keep default settings deterministic.',
    rawQuote: 'Keep default settings deterministic.',
    polarity: 'positive',
    conditions: [],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: now,
    sourceTime: now,
    sourceIdentity: `evt_${Math.random().toString(16).slice(2, 10)}:0`,
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm1', eventID: 'e1' }],
    parserReasons: [],
    ...over,
  };
}

test('K05: schema migration backfills cond_fp from conditions_json on both v1 and broken v2 DBs, quarantines malformed conditions, preserves legacy tables, and is idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-k05-mig-'));
  const dbPath = join(dir, 'legacy.db');
  try {
    // 1. Seed a legacy memory.db + v1 TAME schema (no cond_fp column, no unavailable column)
    const base = openMemoryStore({ dbPath, retentionDays: 60, project: '/repo' });
    base.archive({
      event_id: 'comp_1',
      project: '/repo',
      session_id: 'ses_old',
      model: 'test-model',
      reason: 'manual',
      created_at: Date.now() - 1000,
      text: '## Decisions\nKeep legacy compaction history untouched.',
      tokens: {},
      context_before_tokens: 1000,
      context_after_tokens: 200,
    });
    const db = base.getDatabase()!;
    db.exec(`
      CREATE TABLE tame_schema (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO tame_schema(id, version, updated_at) VALUES (1, 1, 1760000000000);
      CREATE TABLE tame_memory (
        namespace TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT,
        scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, kind TEXT NOT NULL,
        typed_key TEXT, safe_value TEXT, text TEXT NOT NULL, polarity TEXT NOT NULL,
        conditions_json TEXT NOT NULL, source_message_ids_json TEXT NOT NULL,
        source_role TEXT NOT NULL, authority TEXT NOT NULL, evidence_level TEXT NOT NULL,
        status TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, score REAL NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, observed_at INTEGER NOT NULL,
        valid_from INTEGER, valid_until INTEGER, source_revision TEXT, supersedes_id TEXT,
        content_hash TEXT NOT NULL, policy_version TEXT NOT NULL, reason_codes_json TEXT NOT NULL,
        access_count INTEGER NOT NULL DEFAULT 0, last_accessed_at INTEGER,
        source_unavailable INTEGER NOT NULL DEFAULT 0, has_conflict INTEGER NOT NULL DEFAULT 0,
        logical_bytes INTEGER NOT NULL,
        PRIMARY KEY (namespace, id)
      );
      CREATE UNIQUE INDEX tame_active_typed_idx
        ON tame_memory(namespace, scope_kind, scope_id, kind, typed_key)
        WHERE status = 'ACTIVE' AND typed_key IS NOT NULL;
      CREATE TABLE tame_evidence (
        namespace TEXT NOT NULL, memory_id TEXT NOT NULL, source_identity TEXT NOT NULL,
        session_id TEXT NOT NULL, message_id TEXT, part_ordinal INTEGER, event_id TEXT,
        call_id TEXT, path TEXT, line_start INTEGER, line_end INTEGER, source_revision TEXT,
        safe_excerpt TEXT, created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, memory_id, source_identity)
      );
    `);

    const insV1 = db.prepare(`
      INSERT INTO tame_memory(
        namespace, id, project_id, session_id, scope_kind, scope_id, kind, typed_key, safe_value,
        text, polarity, conditions_json, source_message_ids_json, source_role, authority,
        evidence_level, status, pinned, score, created_at, updated_at, observed_at,
        content_hash, policy_version, reason_codes_json, logical_bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 95, 1760000000000, 1760000000000, 1760000000000, ?, 'tame-v1', '[]', 240)
    `);
    // Conditional v1 row + malformed-conditions v1 row
    insV1.run(
      'proj:/repo', 'mem_000000000000000000000001', '/repo', 'ses_1', 'project', '/repo',
      'CONSTRAINT', 'policy.git.push', 'allow_under_condition',
      'Allow git push only on release branch.', 'conditional',
      JSON.stringify(['only on release branch']), '["m1"]', 'user', 'USER_EXPLICIT', 'DIRECT', 'ACTIVE', 'hash_cond_1',
    );
    insV1.run(
      'proj:/repo', 'mem_000000000000000000000002', '/repo', 'ses_1', 'project', '/repo',
      'CONSTRAINT', 'policy.git.commit', 'deny_always',
      'Corrupt conditions row.', 'negative',
      '{NOT_VALID_JSON', '["m2"]', 'user', 'USER_EXPLICIT', 'DIRECT', 'ACTIVE', 'hash_corrupt_2',
    );

    // Run migration (v1 -> current)
    const tame = openTameStore(db, TAME_DEFAULTS, 'proj:/repo');
    const ver = Number((db.prepare('SELECT version FROM tame_schema WHERE id = 1').get() as any).version);
    assert.ok(ver >= 3 && ver === TAME_SCHEMA_VERSION, `expected schema version >= 3, got ${ver}`);

    const r1 = db.prepare(`SELECT cond_fp, status FROM tame_memory WHERE id = 'mem_000000000000000000000001'`).get() as any;
    const expectedFp = conditionFingerprint(['only on release branch'], 'CONSTRAINT');
    assert.equal(r1.cond_fp, expectedFp, 'v1 conditional record must get exact recomputed cond_fp');
    assert.equal(r1.status, 'ACTIVE');

    const r2 = db.prepare(`SELECT status, cond_fp FROM tame_memory WHERE id = 'mem_000000000000000000000002'`).get() as any;
    assert.equal(r2.status, 'QUARANTINED', 'malformed conditions_json must be quarantined, not coerced to global');
    assert.notEqual(r2.cond_fp, '', 'malformed conditions_json must not occupy global cond_fp slot');

    // Global rule on same typed_key can now coexist cleanly without colliding with conditional slot!
    const globalAdd = tame.ingestCandidate(makeCand({
      kind: 'CONSTRAINT',
      key: 'policy.git.push',
      value: 'deny_without_approval',
      polarity: 'negative',
      conditions: [],
      text: 'Never push without explicit user approval.',
      sourceIdentity: 'evt_global_push:0',
    }), { now: 1_770_000_000_000 });
    assert.equal(globalAdd.decision.action, 'ACCEPT_ACTIVE');
    assert.equal(tame.getById('proj:/repo', 'mem_000000000000000000000001')?.status, 'ACTIVE', 'global rule must NOT overwrite conditional exception');

    // Updating the SAME conditional slot supersedes ONLY the conditional slot, preserving the global rule!
    const condUpdate = tame.ingestCandidate(makeCand({
      kind: 'CONSTRAINT',
      key: 'policy.git.push',
      value: 'deny_always',
      polarity: 'negative',
      conditions: ['only on release branch'],
      text: 'Never push on release branch without signed tag.',
      sourceIdentity: 'evt_cond_update:0',
      observedAt: 1_770_000_010_000,
      sourceTime: 1_770_000_010_000,
    }), { now: 1_770_000_010_000 });
    assert.equal(condUpdate.decision.action, 'SUPERSEDE_TYPED');
    assert.equal(tame.getById('proj:/repo', 'mem_000000000000000000000001')?.status, 'SUPERSEDED');
    assert.equal(tame.getById('proj:/repo', globalAdd.recordID!)?.status, 'ACTIVE', 'global rule survives conditional slot update');

    // Legacy compaction history preserved!
    assert.equal(base.search({ project: '/repo', query: 'legacy compaction' }).length, 1);

    // 2. Broken v2 fixture (version=2 with empty cond_fp on a conditional row) MUST also be healed on open!
    db.exec(`UPDATE tame_schema SET version = 2 WHERE id = 1`);
    db.exec(`DROP INDEX IF EXISTS tame_active_typed_idx`);
    db.exec(`UPDATE tame_memory SET cond_fp = '' WHERE id = '${condUpdate.recordID}'`);
    const tameReopen = openTameStore(db, TAME_DEFAULTS, 'proj:/repo');
    const healed = db.prepare(`SELECT cond_fp FROM tame_memory WHERE id = ?`).get(condUpdate.recordID!) as any;
    assert.equal(healed.cond_fp, expectedFp, 'broken v2 DB with empty cond_fp must be healed by v2->v3 migration');

    // 3. Re-opening v3 is idempotent
    const tameIdem = openTameStore(db, TAME_DEFAULTS, 'proj:/repo');
    assert.equal(tameIdem.getById('proj:/repo', globalAdd.recordID!)?.status, 'ACTIVE');
    tame.close();
    tameReopen.close();
    tameIdem.close();
    base.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('K04: DEFER_BUDGET rollback never inflates accepted/linked counters, bounded retry commits once when budget frees, gap stays honest, and invalidated retries never resurrect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-k04-retry-'));
  const dbPath = join(dir, 'retry.db');
  try {
    const base = openMemoryStore({ dbPath, retentionDays: 60, project: dir });
    const ns = `proj:${dir}`;
    // Tight budget: enough for 1 protected constraint (~410B) + candidate #1 (~245B), NOT enough for candidate #2 (~370B)!
    const tameOpts = {
      ...TAME_DEFAULTS,
      enabled: true,
      mode: 'active' as const,
      activeBudgetBytes: 760,
    };
    const regs: Array<{ dispose: () => any }> = [];
    const promptHooks: Array<(ev: any) => any> = [];
    const ctx: any = {
      location: { directory: dir },
      session: {
        hook: async (name: string, fn: any) => { if (name === 'prompt') promptHooks.push(fn); return { dispose() {} }; },
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dir } }),
      },
      tool: { hook: async () => ({ dispose() {} }) },
    };
    const rt = createTameRuntime({
      ctx,
      project: dir,
      localDir: dir,
      tameOpts,
      tameNamespace: ns,
      sharedDb: base.getDatabase()!,
      hasAgentPolicy: false,
      isAgentAllowed: () => true,
      onSessionPurged: () => {},
      regs,
      isDisposed: () => false,
    });
    await rt.registerHooks();
    rt.setStreamState({ connected: true });

    // 1. Seed a protected USER_EXPLICIT constraint (~270B) to consume budget in ses_seed
    const store = rt.getStore()!;
    const seed = store.ingestCandidate(makeCand({
      namespace: ns,
      projectID: dir,
      scopeID: 'ses_seed',
      sessionID: 'ses_seed',
      scope: 'session',
      kind: 'CONSTRAINT',
      key: 'policy.git.push',
      value: 'deny_without_approval',
      polarity: 'negative',
      text: 'Asla kullanici onayi olmadan git push yapilmayacak ' + 'x'.repeat(160),
      sourceIdentity: 'evt_seed_prot:0',
      evidenceRefs: [{ namespace: ns, sessionID: 'ses_seed', messageID: 'm_seed' }],
    }), { now: Date.now() });
    assert.equal(seed.decision.action, 'ACCEPT_ACTIVE');

    // 2. Deliver a 2-unit user message where candidate #1 fits (~260B) and candidate #2 overflows (DEFER_BUDGET)!
    const twoUnitMsg =
      'Kararimiz: her zaman deterministic SQLite kullan.\n' +
      'Bundan sonra asla ~/.config/opencode dosyalarina dokunma ' + 'y'.repeat(140) + '.';
    for (const h of promptHooks) {
      await h({ sessionID: 'ses_retry', messageID: 'msg_r1', prompt: [{ type: 'text', text: twoUnitMsg }] });
    }
    await rt.handleEvent({
      id: 'evt_r1',
      type: 'session.inbox.delivered',
      created: Date.now(),
      location: { directory: dir },
      durable: { aggregateID: 'ses_retry', seq: 1, version: 1 },
      data: { sessionID: 'ses_retry', inboxID: 'msg_r1' },
    });
    await new Promise((r) => setTimeout(r, 50));

    // CRITICAL K04 assertions on rollback:
    // accepted & linked MUST remain 0 (candidate #1 was rolled back!), deferred MUST be >= 1, budgetBlocked === true, cursor NOT advanced!
    const snapDeferred = rt.getStats();
    assert.equal(snapDeferred.accepted, 0, 'rolled-back envelope must NOT increment accepted counter');
    assert.equal(snapDeferred.linked, 0, 'rolled-back envelope must NOT increment linked counter');
    assert.ok((snapDeferred.deferred ?? 0) >= 1, 'deferred counter must reflect rolled-back envelope');
    assert.equal(snapDeferred.budgetBlocked, true);
    assert.equal(snapDeferred.health, 'degraded');
    assert.equal(store.getCursor(ns, 'ses_retry', 'events'), null, 'cursor must NOT advance on deferred rollback');

    // 3. Free budget by deleting ses_seed -> bounded retry should now commit the deferred envelope ONCE!
    await rt.handleEvent({
      id: 'evt_del_seed',
      type: 'session.deleted',
      created: Date.now() + 2000,
      location: { directory: dir },
      durable: { aggregateID: 'ses_seed', seq: 2, version: 1 },
      data: { sessionID: 'ses_seed' },
    });
    // Advance retry clock past initial backoff and flush retries
    await rt.flushRetries(Date.now() + 5000);

    const snapRecovered = rt.getStats();
    assert.equal(snapRecovered.accepted, 2, 'once budget frees, both candidates commit and accepted increments to 2');
    assert.equal(snapRecovered.budgetBlocked, false, 'budgetBlocked clears once retry queue drains');
    assert.equal(store.getCursor(ns, 'ses_retry', 'events')?.lastSequence, '1', 'cursor advances upon committed retry');

    // Calling flushRetries again is an idempotent no-op (never double-commits!)
    await rt.flushRetries(Date.now() + 10_000);
    assert.equal(rt.getStats().accepted, 2, 're-flushing must not double-commit');

    // 4. Deferred envelope invalidated by session.deleted MUST NOT resurrect when budget later opens!
    for (const h of promptHooks) {
      await h({ sessionID: 'ses_doomed', messageID: 'msg_d1', prompt: [{ type: 'text', text: 'Asla anahtar silme ' + 'z'.repeat(220) + '.' }] });
    }
    await rt.handleEvent({
      id: 'evt_d1',
      type: 'session.inbox.delivered',
      created: Date.now() + 12_000,
      location: { directory: dir },
      durable: { aggregateID: 'ses_doomed', seq: 1, version: 1 },
      data: { sessionID: 'ses_doomed', inboxID: 'msg_d1' },
    });
    await new Promise((r) => setTimeout(r, 40));
    await rt.handleEvent({
      id: 'evt_del_doomed',
      type: 'session.deleted',
      created: Date.now() + 13_000,
      location: { directory: dir },
      durable: { aggregateID: 'ses_doomed', seq: 2, version: 1 },
      data: { sessionID: 'ses_doomed' },
    });
    await rt.flushRetries(Date.now() + 30_000);
    const doomedRows = base.getDatabase()!.prepare(`SELECT COUNT(*) AS c FROM tame_memory WHERE session_id = 'ses_doomed'`).get() as any;
    assert.equal(Number(doomedRows.c), 0, 'invalidated deferred retry must never resurrect deleted session');

    await rt.dispose();
    rt.closeStore();
    base.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

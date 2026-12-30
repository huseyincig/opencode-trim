import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { pruneEditDiagnostics } from '../src/edit-diagnostics.ts';
import { createShellObserver, sanitizeCommandLabel } from '../src/shell-observer.ts';
import { openMemoryStore, MAX_TEXT_CHARS } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { createTameQueries } from '../src/memory/store-queries.ts';
import { TAME_DEFAULTS } from '../src/memory/types.ts';
import { buildExpandToolSpec, buildHistorySearchToolSpec } from '../src/memory-tools.ts';

const DAY = 86_400_000;

function memoryStore(opts: Record<string, unknown> = {}) {
  return openMemoryStore({ dbPath: ':memory:', ...opts } as any);
}

// ---------------------------------------------------------------------------
// edit-diagnostics: path resolution + edited-target shapes + pruning
// ---------------------------------------------------------------------------

test('edit-diagnostics: resolves relative/absolute paths, ignores missing bases, and preserves untouched diagnostics', () => {
  const dir = '/opt/proj';
  const meta = {
    extraKey: 'preserved',
    diagnostics: {
      'src/target.ts': [{ line: 1 }],
      '/opt/proj/src/other.ts': [{ line: 2 }],
      '': [{ line: 3 }],
    },
  };

  // Relative input resolves against the supplied directory (cwd/workdir equivalent).
  const rel = pruneEditDiagnostics('edit', { filePath: 'src/target.ts' }, meta, dir);
  assert.equal(rel.changed, true);
  assert.equal(rel.removedFiles, 1);
  assert.deepEqual(Object.keys(rel.metadata.diagnostics), ['src/target.ts', '']);
  assert.equal(rel.metadata.extraKey, 'preserved');

  // Absolute input matches the same relative diagnostic key.
  const abs = pruneEditDiagnostics('edit', { filePath: '/opt/proj/src/target.ts' }, meta, dir);
  assert.equal(abs.changed, true);
  assert.equal(abs.removedFiles, 1);

  // No base directory: relative input cannot be resolved -> fail open.
  const noBase = pruneEditDiagnostics('edit', { filePath: 'src/target.ts' }, meta);
  assert.equal(noBase.changed, false);
  assert.equal(noBase.metadata, meta);

  // No base directory: absolute input is resolvable directly.
  const absMeta = { diagnostics: { '/opt/proj/src/a.ts': [1], '/opt/proj/src/b.ts': [2] } };
  const absNoBase = pruneEditDiagnostics('edit', { filePath: '/opt/proj/src/a.ts' }, absMeta);
  assert.equal(absNoBase.changed, true);
  assert.equal(absNoBase.removedFiles, 1);
  assert.deepEqual(Object.keys(absNoBase.metadata.diagnostics), ['/opt/proj/src/a.ts']);

  // `path` and `file_path` input aliases, and the write tool.
  assert.equal(pruneEditDiagnostics('edit', { path: 'src/target.ts' }, meta, dir).changed, true);
  assert.equal(pruneEditDiagnostics('write', { file_path: 'src/target.ts' }, meta, dir).changed, true);

  // Non-edit tool, missing metadata, or non-object diagnostics -> unchanged.
  assert.equal(pruneEditDiagnostics('read', { filePath: 'src/target.ts' }, meta, dir).changed, false);
  assert.equal(pruneEditDiagnostics('edit', { filePath: 'src/target.ts' }, null, dir).changed, false);
  assert.equal(pruneEditDiagnostics('edit', { filePath: 'src/target.ts' }, { diagnostics: [] }, dir).changed, false);
});

test('edit-diagnostics: apply_patch handles add/update/delete/move shapes and fails open on malformed entries', () => {
  const dir = '/opt/proj';
  const patchMeta = {
    files: [
      { type: 'add', filePath: 'new.ts' },
      { type: 'update', filePath: '/opt/proj/upd.ts' },
      { type: 'delete', filePath: 'del.ts' },
      { type: 'move', filePath: 'old.ts', movePath: 'moved.ts' },
    ],
    diagnostics: {
      '/opt/proj/new.ts': [1],
      '/opt/proj/upd.ts': [2],
      '/opt/proj/del.ts': [3],
      '/opt/proj/moved.ts': [4],
      '/opt/proj/unrelated.ts': [5],
    },
  };
  const applied = pruneEditDiagnostics('apply_patch', {}, patchMeta, dir);
  assert.equal(applied.changed, true);
  assert.equal(applied.removedFiles, 1);
  assert.deepEqual(
    Object.keys(applied.metadata.diagnostics).sort(),
    ['/opt/proj/del.ts', '/opt/proj/moved.ts', '/opt/proj/new.ts', '/opt/proj/upd.ts'],
  );

  // movePath present on a non-move entry is malformed -> fail open.
  const nonMoveWithDest = {
    files: [{ type: 'update', filePath: 'a.ts', movePath: 'b.ts' }],
    diagnostics: { '/opt/proj/a.ts': [1], '/opt/proj/b.ts': [2] },
  };
  assert.equal(pruneEditDiagnostics('apply_patch', {}, nonMoveWithDest, dir).changed, false);

  // Unknown entry type -> fail open.
  const badType = {
    files: [{ type: 'chmod', filePath: 'a.ts' }],
    diagnostics: { '/opt/proj/a.ts': [1] },
  };
  assert.equal(pruneEditDiagnostics('apply_patch', {}, badType, dir).changed, false);

  // move without a resolvable destination -> fail open.
  const badMove = {
    files: [{ type: 'move', filePath: 'a.ts' }],
    diagnostics: { '/opt/proj/a.ts': [1] },
  };
  assert.equal(pruneEditDiagnostics('apply_patch', {}, badMove, dir).changed, false);

  // Empty files list falls back to input path; absent input fails open.
  const emptyFiles = { files: [], diagnostics: { '/opt/proj/a.ts': [1], '/opt/proj/b.ts': [2] } };
  assert.equal(pruneEditDiagnostics('apply_patch', { filePath: 'a.ts' }, emptyFiles, dir).changed, true);
  assert.equal(pruneEditDiagnostics('apply_patch', {}, emptyFiles, dir).changed, false);
});

test('edit-diagnostics: windows paths resolve and cross-OS diagnostic keys are preserved', () => {
  const winMeta = {
    diagnostics: {
      'C:\\proj\\src\\a.ts': [1],
      'C:\\proj\\src\\b.ts': [2],
    },
  };
  // Absolute windows input against a windows base.
  const absWin = pruneEditDiagnostics('edit', { filePath: 'C:\\proj\\src\\a.ts' }, winMeta, 'C:\\proj');
  assert.equal(absWin.changed, true);
  assert.equal(absWin.removedFiles, 1);
  assert.deepEqual(Object.keys(absWin.metadata.diagnostics), ['C:\\proj\\src\\a.ts']);

  // Relative windows input resolves against the windows base.
  const relWin = pruneEditDiagnostics('edit', { filePath: 'src\\a.ts' }, winMeta, 'C:\\proj');
  assert.equal(relWin.changed, true);
  assert.equal(relWin.removedFiles, 1);

  // POSIX base with a windows diagnostic key: key is unresolvable and safely preserved.
  const crossOs = {
    diagnostics: {
      '/opt/proj/src/a.ts': [1],
      'C:\\Windows\\System32\\cmd.exe': [2],
    },
  };
  const cross = pruneEditDiagnostics('edit', { filePath: 'src/a.ts' }, crossOs, '/opt/proj');
  assert.equal(cross.changed, false);
  assert.equal(Object.keys(cross.metadata.diagnostics).length, 2);
});

// ---------------------------------------------------------------------------
// session-state: prune decisions, session stats, retention, invalid fields
// ---------------------------------------------------------------------------

test('session-state: prune_decisions round-trip, clamping, oversized ids, retention, and clear', () => {
  const store = memoryStore({ retentionDays: 1 });
  const t0 = 1_000_000;
  const project = '/proj/prune';

  assert.equal(store.savePruneDecisions(project, 's1', ['a'], t0), 1);
  assert.equal(store.savePruneDecisions(project, 's1', ['b'], t0 + 100), 1);
  assert.equal(store.savePruneDecisions(project, 's1', ['c'], t0 + 200), 1);
  assert.deepEqual(store.loadPruneDecisions(project, 's1', 10, t0 + 2000), ['a', 'b', 'c']);

  // Limit clamps into 1..4000: 0 -> 1, huge -> 4000; newest rows are returned.
  assert.deepEqual(store.loadPruneDecisions(project, 's1', 0, t0 + 2000), ['c']);
  assert.deepEqual(store.loadPruneDecisions(project, 's1', 2, t0 + 2000), ['b', 'c']);
  assert.deepEqual(store.loadPruneDecisions(project, 's1', 999_999, t0 + 2000), ['a', 'b', 'c']);

  // Missing/invalid identifiers and oversized ids are rejected without throwing.
  assert.deepEqual(store.loadPruneDecisions('', 's1', 10, t0), []);
  assert.deepEqual(store.loadPruneDecisions(project, '', 10, t0), []);
  assert.equal(store.savePruneDecisions('', 's1', ['a']), 0);
  assert.equal(store.savePruneDecisions(project, 's1', []), 0);
  assert.equal(store.savePruneDecisions(project, 's1', ['x'.repeat(600)]), 0);

  // Retention window excludes older rows at read time.
  assert.deepEqual(store.loadPruneDecisions(project, 's1', 10, t0 + 2 * DAY), []);

  store.clearPruneDecisions(project, 's1');
  assert.deepEqual(store.loadPruneDecisions(project, 's1', 10, t0 + 2000), []);
  store.clearPruneDecisions('', 's1'); // no-op, never throws
  store.close();
});

test('session-state: prune_decisions batch caps at 4000 rows and evicts the oldest beyond the cap', () => {
  const store = memoryStore();
  const project = '/proj/prune-cap';
  const t0 = 5_000_000;
  const ids = Array.from({ length: 4005 }, (_, i) => `d${i}`);

  assert.equal(store.savePruneDecisions(project, 's1', ids, t0), 4000);
  assert.equal(store.loadPruneDecisions(project, 's1', 4000, t0 + 10).length, 4000);

  // One extra row pushes the oldest survivor out while staying capped at 4000.
  store.savePruneDecisions(project, 's1', ['newest'], t0 + 1000);
  const kept = store.loadPruneDecisions(project, 's1', 4000, t0 + 2000);
  assert.equal(kept.length, 4000);
  assert.equal(kept.at(-1), 'newest');
  assert.equal(kept.includes('d0'), false, 'oldest row must be evicted past the 4000 cap');
  store.close();
});

test('session-state: session_stats round-trip, bank compaction, invalid inputs, and retention cutoff', () => {
  const store = memoryStore({ retentionDays: 1 });
  const project = '/proj/stats';
  const t0 = 2_000_000;

  store.addSessionToolSaved(project, 's1', 'shell', 100, t0);
  store.addSessionToolSaved(project, 's1', 'filtering', 50, t0);
  // Invalid variants are ignored.
  store.addSessionToolSaved(project, 's1', 'bogus', 50, t0);
  store.addSessionToolSaved('', 's1', 'shell', 50, t0);
  store.addSessionToolSaved(project, '', 'shell', 50, t0);
  store.addSessionToolSaved(project, 's1', 'shell', -5, t0);
  store.addSessionToolSaved(project, 's1', 'shell', Number.NaN, t0);

  store.updateSessionPruneActive(project, 's1', 200, 2, t0);
  store.updateSessionPruneActive(project, 's1', 0, 0, t0);
  store.updateSessionPruneActive(project, 's1', -1, 0, t0);
  store.updateSessionSystemChars(project, 's1', 1000, t0);
  store.updateSessionSystemChars(project, 's1', 0, t0);

  const before = store.sidebarStats(project, 's1', t0 + 10);
  assert.equal(before.sessionShellSavedChars, 100);
  assert.equal(before.sessionFilterSavedChars, 50);
  assert.equal(before.sessionPruneSavedChars, 200);
  assert.equal(before.sessionPruneDrops, 2);
  assert.equal(before.sessionSavedChars, 350);
  assert.equal(before.sessionLastSystemChars, 1000);

  // Banking moves active prune counters into archived counters without changing totals.
  store.bankSessionCompactionPrune(project, 's1', t0 + 20);
  const banked = store.sidebarStats(project, 's1', t0 + 30);
  assert.equal(banked.sessionPruneSavedChars, 200);
  assert.equal(banked.sessionPruneDrops, 2);
  assert.equal(banked.sessionSavedChars, 350);

  // Invalid project returns the all-null/default shape.
  const invalid = store.sidebarStats('', 's1', t0);
  assert.equal(invalid.sessionCompactions, null);
  assert.equal(invalid.sessionSavedChars, null);

  // Retention cutoff zeroes per-session aggregates while still reporting counts.
  const expired = store.sidebarStats(project, 's1', t0 + 2 * DAY);
  assert.equal(expired.sessionShellSavedChars, 0);
  assert.equal(expired.sessionSavedChars, 0);
  assert.equal(expired.sessionLastSystemChars, null);

  // Oversized session ids are consistently truncated to 256 chars.
  const longSid = 's'.repeat(300);
  store.addSessionToolSaved(project, longSid, 'shell', 7, t0);
  assert.equal(store.sidebarStats(project, longSid, t0 + 10).sessionShellSavedChars, 7);
  store.close();
});

test('session-state: compaction aggregates ignore invalid reasons and apply compaction deltas', () => {
  const store = memoryStore({ retentionDays: 30 });
  const project = '/proj/compact';
  const t0 = 3_000_000;
  const archive = (over: Record<string, unknown>) => store.archive({
    project,
    session_id: 's1',
    model: 'm',
    text: 'compaction archive entry',
    tokens_json: [1, 2],
    ...over,
  });

  archive({ event_id: 'e1', reason: 'auto', created_at: t0, context_before_tokens: 1000, context_after_tokens: 200 });
  archive({ event_id: 'e2', reason: 'manual', created_at: t0 + 10, context_before_tokens: 500, context_after_tokens: 400 });
  // Invalid reason is excluded from per-session compaction aggregates.
  archive({ event_id: 'e3', reason: 'other', created_at: t0 + 20, context_before_tokens: 900, context_after_tokens: 0 });

  const stats = store.sidebarStats(project, 's1', t0 + 100);
  assert.equal(stats.sessionCompactions, 2);
  assert.equal(stats.sessionAutoCompactions, 1);
  assert.equal(stats.sessionManualCompactions, 1);
  assert.equal(stats.sessionCompactionReducedTokens, 900);
  assert.equal(stats.sessionLastCompactionReason, 'manual');
  assert.equal(stats.sessionLastCompactionAt, t0 + 10);
  assert.equal(stats.summaries, 3);
  store.close();
});

test('session-state: corrupt and oversized history tokens JSON never break sidebar aggregation', () => {
  const store = memoryStore({ retentionDays: 30 });
  const db = store.getDatabase()!;
  const now = Date.now();
  const insert = db.prepare(`INSERT INTO history
    (event_id, project, session_id, model, reason, created_at, text, tokens_json, context_before_tokens, context_after_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run('corrupt-1', '/proj/json', 's1', 'm', 'auto', now, 'alpha text', '{not valid json', 500, 100);
  insert.run('oversized-1', '/proj/json', 's1', 'm', 'manual', now, 'beta text', `[${'9,'.repeat(100_000)}9]`, 300, 50);

  const stats = store.sidebarStats('/proj/json', 's1', now + 10);
  assert.equal(stats.summaries, 2);
  assert.equal(stats.sessionCompactions, 2);
  assert.equal(stats.sessionCompactionReducedTokens, 650);
  // Ties on created_at resolve deterministically by descending rowid.
  assert.equal(stats.sessionLastCompactionReason, 'manual');
  store.close();
});

// ---------------------------------------------------------------------------
// shell-observer: labels, duplicate detection, terminal states, bounded state
// ---------------------------------------------------------------------------

test('shell-observer: sanitizeCommandLabel strips env/secret/path material and bounds label length', () => {
  assert.equal(sanitizeCommandLabel(undefined), 'shell');
  assert.equal(sanitizeCommandLabel('   '), 'shell');
  assert.equal(sanitizeCommandLabel('PORT=3000'), 'shell');
  assert.equal(sanitizeCommandLabel('kubectl --token placeholder-value get pods'), 'kubectl');
  assert.equal(sanitizeCommandLabel('git --config /secret/file status'), 'git status');
  assert.equal(sanitizeCommandLabel('docker compose -f /secret/compose.yml up'), 'docker compose up');
  assert.equal(sanitizeCommandLabel('npm run test -- --grep foo'), 'npm run test');

  const long = sanitizeCommandLabel('thisisaverylongprogramname123 --flag');
  assert.ok(long.length <= 28, `label must be bounded, got ${long}`);
  assert.match(long, /~$/);
  assert.doesNotMatch(long, /flag|secret/i);
});

test('shell-observer: duplicate labels, terminal classification, active/session/completed eviction, forget and clear', () => {
  let now = 10_000;
  const obs = createShellObserver({
    now: () => now,
    maxActivePerSession: 2,
    maxSessions: 2,
    maxCompletedKeys: 16,
    staleAfterMs: 5_000,
  });

  // Invalid start events are rejected without creating state.
  assert.equal(obs.observeStart({ sessionID: 's1' }), false);
  assert.equal(obs.observeStart({ sessionID: '', callID: 'c1' }), false);
  assert.equal(obs.observeStart({ callID: 'c1' }), false);

  // Duplicate command labels and the 3-item snapshot cap.
  assert.equal(obs.observeStart({ sessionID: 's1', callID: 'c1', command: 'ENV_MARKER=1 npm test' }), true);
  assert.equal(obs.observeStart({ sessionID: 's1', callID: 'c2', command: 'npm test -- --watch=false' }), true);
  assert.equal(obs.observeStart({ sessionID: 's1', callID: 'c3', command: 'npm test' }), true);
  assert.equal(obs.observeStart({ sessionID: 's1', callID: 'c4', command: 'npm test' }), true);
  const snap = obs.snapshot('s1');
  assert.equal(snap.active, 2, 'maxActivePerSession evicts the oldest run');
  assert.equal(snap.duplicateRunning, 1);
  assert.equal(snap.items.length, 2);
  assert.equal(snap.items[0].label, 'npm test');
  assert.doesNotMatch(JSON.stringify(snap), /ENV_MARKER/);

  // Stale runs are marked lazily from the injected clock.
  now += 6_000;
  assert.equal(obs.snapshot('s1').items[0].state, 'stale');
  assert.equal(obs.snapshot('s1').stale, 2);

  // Terminal classification: timeout/cancel/interrupt by message, error/nonzero by status.
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'c3', errorMessage: 'request timed out' }), 'timed-out');
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'c3', status: 'completed' }), null, 'duplicate terminal is idempotent');
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'x1', errorMessage: 'cancelled by user' }), 'cancelled');
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'x2', errorMessage: 'interrupted' }), 'interrupted');
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'x3', status: 'error' }), 'failed');
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'x4', exitCode: 2 }), 'failed');
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'x5', exitCode: 0 }), 'completed');
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'c4', exitCode: 0 }), 'completed');
  assert.equal(obs.observeEnd({ sessionID: 's1' }), null);
  assert.equal(obs.observeEnd({ sessionID: '', callID: 'x6' }), null);
  assert.equal(obs.observeEnd({ sessionID: 's1', callID: 'x7', status: 'completed', exitCode: 0 }), 'completed');

  const terminal = obs.snapshot('s1');
  assert.equal(terminal.active, 0);
  assert.equal(terminal.failed, 5);
  assert.equal(terminal.completed, 3);

  // A late start for an already-terminal call never reopens it.
  assert.equal(obs.observeStart({ sessionID: 's1', callID: 'x7' }), false);

  // Session capacity evicts the least recently used bucket.
  const capped = createShellObserver({ maxSessions: 1, maxActivePerSession: 4 });
  capped.observeStart({ sessionID: 'a', callID: 'a1', command: 'git status' });
  capped.observeStart({ sessionID: 'b', callID: 'b1', command: 'git status' });
  assert.equal(capped.stats().sessions, 1);
  assert.equal(capped.snapshot('a').active, 0);
  assert.equal(capped.snapshot('b').active, 1);

  // Terminal-key capacity eviction allows an ancient key to start again while recent keys stay closed.
  const bounded = createShellObserver({ maxCompletedKeys: 16, maxActivePerSession: 4 });
  for (let i = 0; i < 17; i++) {
    bounded.observeEnd({ sessionID: 'k', callID: `k${i}`, status: 'completed' });
  }
  assert.equal(bounded.observeStart({ sessionID: 'k', callID: 'k0' }), true, 'oldest terminal key evicted');
  assert.equal(bounded.observeStart({ sessionID: 'k', callID: 'k16' }), false, 'recent terminal key retained');

  // forgetSession and clear remove tracked state.
  assert.equal(obs.forgetSession('s1'), true);
  assert.equal(obs.forgetSession('s1'), false);
  assert.equal(obs.forgetSession(undefined), false);
  obs.clear();
  assert.equal(obs.stats().sessions, 0);
  assert.equal(obs.snapshot(undefined).active, 0);
});

// ---------------------------------------------------------------------------
// vault: invalid refs, retention, pagination, clamping, eviction, completeness
// ---------------------------------------------------------------------------

function ref(n: number): string {
  return `trm_${String(n).padStart(32, '0')}`;
}

test('vault: invalid refs, missing refs, retention expiry, and range validation', () => {
  const store = memoryStore({ retentionDays: 1 });
  const project = '/proj/vault';
  const id = ref(1);

  const noProject = store.getVault({ ref_id: id });
  assert.equal(noProject.found, false);
  assert.equal(noProject.reason, 'invalid_ref_format');
  assert.match(noProject.text, /expected an opencode-trim vault ref/);

  const malformed = store.getVault({ project, ref_id: 'job-12345' });
  assert.equal(malformed.found, false);
  assert.equal(malformed.reason, 'invalid_ref_format');
  assert.match(malformed.text, /only accepts/);

  const missing = store.getVault({ project, ref_id: ref(2) });
  assert.equal(missing.found, false);
  assert.equal(missing.reason, 'missing_or_expired');

  store.saveVault({
    project,
    session_id: 's1',
    ref_id: id,
    tool: 'shell',
    target: 'npm test',
    text: 'line one\nline two\nline three\nline four\nline five',
  });

  // Retention expiry is evaluated against the caller-supplied clock.
  store.saveVault({
    project,
    session_id: 's1',
    ref_id: ref(3),
    tool: 'shell',
    text: 'expired payload',
    created_at: Date.now() - 3 * DAY,
  });
  const expired = store.getVault({ project, ref_id: ref(3) });
  assert.equal(expired.found, false);
  assert.equal(expired.reason, 'missing_or_expired');

  // Invalid ranges fail closed; out-of-range windows report zero matches.
  assert.throws(() => store.getVault({ project, ref_id: id, startLine: 3, endLine: 2 }), /endLine/);
  const outOfRange = store.getVault({ project, ref_id: id, startLine: 99, endLine: 100 });
  assert.equal(outOfRange.found, true);
  assert.equal(outOfRange.matchedLines, 0);
  assert.match(outOfRange.text, /Out of range/);
  store.close();
});

test('vault: startLine/endLine pagination, grep and regex filtering, and numbered-line detection', () => {
  const store = memoryStore();
  const project = '/proj/vault-page';
  const id = ref(10);
  store.saveVault({
    project,
    session_id: 's1',
    ref_id: id,
    tool: 'shell',
    text: 'alpha one\nbeta two\ngamma three\ndelta four\nepsilon five',
  });

  const page = store.getVault({ project, ref_id: id, startLine: 2, endLine: 3 });
  assert.equal(page.matchedLines, 2);
  assert.match(page.text, /lines=2-3\/5/);
  assert.match(page.text, /2: beta two/);
  assert.match(page.text, /3: gamma three/);
  assert.doesNotMatch(page.text, /delta four/);

  const grep = store.getVault({ project, ref_id: id, grep: 'gamma' });
  assert.equal(grep.matchedLines, 1);
  assert.match(grep.text, /3: gamma three/);

  const regex = store.getVault({ project, ref_id: id, grep: 'gam+a', regex: true });
  assert.equal(regex.matchedLines, 1);

  const caseSensitiveMiss = store.getVault({ project, ref_id: id, grep: 'GAMMA', caseSensitive: true });
  assert.equal(caseSensitiveMiss.matchedLines, 0);

  // Already-numbered text is returned verbatim rather than double-numbered.
  const numberedId = ref(11);
  store.saveVault({ project, session_id: 's1', ref_id: numberedId, tool: 'shell', text: '1: alpha\n2: beta\n3: gamma' });
  const numbered = store.getVault({ project, ref_id: numberedId });
  assert.equal(numbered.matchedLines, 3);
  assert.doesNotMatch(numbered.text, /1: 1: alpha/);
  assert.match(numbered.text, /1: alpha/);
  store.close();
});

test('vault: maxChars clamps to 200..50000 and reports truncation honestly', () => {
  const store = memoryStore();
  const project = '/proj/vault-chars';
  const id = ref(20);
  store.saveVault({ project, session_id: 's1', ref_id: id, tool: 'shell', text: 'x'.repeat(5000) });

  const lower = store.getVault({ project, ref_id: id, maxChars: 1 });
  assert.equal(lower.truncated, true);
  assert.match(lower.text, /TRUNCATED at 200/);

  const upper = store.getVault({ project, ref_id: id, maxChars: 10_000_000 });
  assert.equal(upper.truncated, false, 'a 5000-char body fits under the 50000 upper clamp');

  const largeId = ref(22);
  store.saveVault({ project, session_id: 's1', ref_id: largeId, tool: 'shell', text: 'y'.repeat(60_000) });
  const large = store.getVault({ project, ref_id: largeId, maxChars: 10_000_000 });
  assert.equal(large.truncated, true);
  assert.match(large.text, /TRUNCATED at 50000/);

  const smallId = ref(21);
  store.saveVault({ project, session_id: 's1', ref_id: smallId, tool: 'shell', text: 'small payload' });
  const small = store.getVault({ project, ref_id: smallId, maxChars: 0 });
  assert.equal(small.truncated, true, 'maxChars below minimum clamps to 200 even for short bodies');
  assert.match(small.text, /TRUNCATED at 200/);
  store.close();
});

test('vault: maxVaultRows evicts the oldest rows and completeness states stay honest', () => {
  const store = memoryStore({ maxVaultRows: 1 });
  const project = '/proj/vault-cap';
  store.saveVault({ project, session_id: 's1', ref_id: ref(30), tool: 'shell', text: 'oldest', created_at: 1_000_000 });
  store.saveVault({ project, session_id: 's1', ref_id: ref(31), tool: 'shell', text: 'newest', created_at: 2_000_000 });
  assert.equal(store.getVault({ project, ref_id: ref(30), now: 3_000_000 }).found, false, 'oldest row evicted');
  assert.equal(store.getVault({ project, ref_id: ref(31), now: 3_000_000 }).found, true);

  // Truly oversized raw text is retained only partially and declared as such.
  const bigId = ref(32);
  const saved = store.saveVault({ project, session_id: 's1', ref_id: bigId, tool: 'shell', text: 'x'.repeat(MAX_TEXT_CHARS + 1) });
  assert.equal(saved.truncated, true);
  assert.equal(saved.completeness, 'partial-retention');
  assert.equal(store.getVault({ project, ref_id: bigId }).completeness, 'partial-retention');

  // Unknown explicit completeness falls back honestly, while an explicit safe value is honored.
  const fallbackId = ref(33);
  store.saveVault({ project, session_id: 's1', ref_id: fallbackId, tool: 'shell', text: 'clean text', completeness: 'bogus' });
  assert.equal(store.getVault({ project, ref_id: fallbackId }).completeness, 'raw-observed');

  const explicitId = ref(34);
  store.saveVault({ project, session_id: 's1', ref_id: explicitId, tool: 'shell', text: 'clean text', completeness: 'redacted-original' });
  assert.equal(store.getVault({ project, ref_id: explicitId }).completeness, 'redacted-original');
  store.close();
});

// ---------------------------------------------------------------------------
// store-queries: filters, historical inclusion, access batch failure/rollback
// ---------------------------------------------------------------------------

const NS = 'proj:/repo';

function seedMemory(db: DatabaseSync, o: { id: string; text?: string; kind?: string; sessionID?: string; status?: string; createdAt: number }) {
  const row: Record<string, unknown> = {
    namespace: NS,
    id: o.id,
    project_id: '/repo',
    session_id: o.sessionID ?? 's1',
    scope_kind: 'project',
    scope_id: '/repo',
    kind: o.kind ?? 'CONSTRAINT',
    typed_key: null,
    cond_fp: '',
    safe_value: null,
    text: o.text ?? 'alpha marker',
    polarity: 'neutral',
    conditions_json: '[]',
    source_message_ids_json: '[]',
    source_role: 'user',
    authority: 'USER_EXPLICIT',
    evidence_level: 'DIRECT',
    status: o.status ?? 'ACTIVE',
    pinned: 0,
    score: 50,
    created_at: o.createdAt,
    updated_at: o.createdAt,
    observed_at: o.createdAt,
    valid_from: null,
    valid_until: null,
    source_revision: null,
    supersedes_id: null,
    content_hash: `hash_${o.id}`,
    policy_version: 'tame-v1',
    reason_codes_json: '[]',
    access_count: 0,
    last_accessed_at: null,
    source_unavailable: 0,
    has_conflict: 0,
    logical_bytes: 32,
  };
  const keys = Object.keys(row);
  const placeholders = keys.map(() => '?').join(', ');
  db.prepare(`INSERT INTO tame_memory (${keys.join(', ')}) VALUES (${placeholders})`).run(
    ...(Object.values(row) as any[]),
  );
}

test('store-queries: searchFts/listRecent honor kind, days, sessionID, and includeHistorical filters', () => {
  const base = memoryStore();
  const db = base.getDatabase()!;
  const tame = openTameStore(db, TAME_DEFAULTS);
  const now = 10_000_000_000;

  seedMemory(db, { id: 'mem_a', kind: 'CONSTRAINT', sessionID: 's1', createdAt: now });
  seedMemory(db, { id: 'mem_b', kind: 'DECISION', sessionID: 's2', createdAt: now - 10 * DAY });
  seedMemory(db, { id: 'mem_c', kind: 'CONSTRAINT', sessionID: 's1', status: 'SUPERSEDED', createdAt: now - 60_000 });

  // Default view excludes historical (non-ACTIVE) records.
  const active = tame.searchFts(NS, 'alpha', { now, limit: 10 });
  assert.deepEqual(active.map((m) => m.record.id).sort(), ['mem_a', 'mem_b']);
  assert.equal(tame.listRecent(NS, { now, limit: 10 }).length, 2);

  // includeHistorical surfaces superseded rows.
  const historical = tame.searchFts(NS, 'alpha', { now, limit: 10, includeHistorical: true });
  assert.deepEqual(historical.map((m) => m.record.id).sort(), ['mem_a', 'mem_b', 'mem_c']);
  assert.equal(tame.listRecent(NS, { now, limit: 10, includeHistorical: true }).length, 3);

  // kind filter.
  assert.deepEqual(
    tame.searchFts(NS, 'alpha', { now, limit: 10, kind: 'CONSTRAINT', includeHistorical: true }).map((m) => m.record.id).sort(),
    ['mem_a', 'mem_c'],
  );
  assert.deepEqual(
    tame.listRecent(NS, { now, limit: 10, kind: 'DECISION' }).map((r) => r.id),
    ['mem_b'],
  );

  // sessionID filter.
  assert.deepEqual(tame.listRecent(NS, { now, limit: 10, sessionID: 's2' }).map((r) => r.id), ['mem_b']);
  assert.deepEqual(
    tame.searchFts(NS, 'alpha', { now, limit: 10, sessionID: 's1', includeHistorical: true }).map((m) => m.record.id).sort(),
    ['mem_a', 'mem_c'],
  );

  // days filter excludes older records.
  assert.deepEqual(tame.listRecent(NS, { now, limit: 10, days: 5 }).map((r) => r.id), ['mem_a']);
  assert.equal(tame.searchFts(NS, 'alpha', { now, limit: 10, days: 5 }).length, 1);

  // Invalid days values are ignored rather than throwing.
  assert.equal(tame.listRecent(NS, { now, limit: 10, days: 0 }).length, 2);
  assert.equal(tame.searchFts(NS, 'alpha', { now, limit: 10, days: -3 }).length, 2);
  base.close();
});

test('store-queries: recordAccessBatch applies cooldown, rejects empty/begin failures, and rolls back on commit failure', () => {
  const base = memoryStore();
  const db = base.getDatabase()!;
  const tame = openTameStore(db, TAME_DEFAULTS);
  const now = 20_000_000_000;
  seedMemory(db, { id: 'mem_access', createdAt: now });

  assert.equal(tame.recordAccessBatch(NS, [], now), false, 'empty batch is a no-op failure');

  // Successful batch increments access_count.
  assert.equal(tame.recordAccessBatch(NS, ['mem_access'], now), true);
  const readCount = () => Number((db.prepare('SELECT access_count FROM tame_memory WHERE id = ?').get('mem_access') as any).access_count);
  assert.equal(readCount(), 1);

  // Cooldown window suppresses a second increment but still reports success.
  assert.equal(tame.recordAccessBatch(NS, ['mem_access'], now + 1_000), true);
  assert.equal(readCount(), 1);

  // After the cooldown the count advances again.
  assert.equal(tame.recordAccessBatch(NS, ['mem_access'], now + 61_000), true);
  assert.equal(readCount(), 2);

  // BEGIN failure: an already-open write transaction makes the batch fail cleanly.
  let beginErr: unknown = null;
  db.exec('BEGIN IMMEDIATE');
  try {
    assert.equal(
      tame.recordAccessBatch(NS, ['mem_access'], now + 200_000, (err) => { beginErr = err; }),
      false,
    );
  } finally {
    db.exec('ROLLBACK');
  }
  assert.ok(beginErr, 'onError must observe the begin failure');
  assert.equal(readCount(), 2, 'failed begin must not touch rows');

  // COMMIT failure: the loop applies updates, then rolls the transaction back.
  seedMemory(db, { id: 'mem_rollback', createdAt: now });
  let commitErr: unknown = null;
  let inTransaction = false;
  const faultyDb = {
    prepare: (sql: string) => db.prepare(sql),
    exec: (sql: string) => {
      if (sql === 'BEGIN IMMEDIATE') inTransaction = true;
      if (sql === 'COMMIT') throw new Error('injected commit failure');
      if (sql === 'ROLLBACK') inTransaction = false;
      return db.exec(sql);
    },
  } as unknown as DatabaseSync;
  const faultyQueries = createTameQueries(faultyDb, () => false);
  assert.equal(
    faultyQueries.recordAccessBatch(NS, ['mem_rollback'], now + 300_000, (err) => { commitErr = err; }),
    false,
  );
  assert.ok(commitErr, 'onError must observe the commit failure');
  const rolledBack = Number((db.prepare('SELECT access_count FROM tame_memory WHERE id = ?').get('mem_rollback') as any).access_count);
  assert.equal(rolledBack, 0, 'rollback must undo the batch updates');
  assert.equal(inTransaction, false);
  base.close();
});

// ---------------------------------------------------------------------------
// memory-tools: host abort propagation + tool schema text
// ---------------------------------------------------------------------------

function toolDeps(queried: string[]): any {
  const store = new Proxy({}, {
    get: (_target, key) => () => { queried.push(String(key)); return { text: '', found: false }; },
  });
  return {
    project: '/repo',
    localDir: '/repo',
    mem: {},
    store,
    isAgentAllowed: () => true,
    tameNamespace: NS,
    getTameStore: () => null,
    markTameDegraded: () => {},
  };
}

test('memory-tools: trim_history_search and trim_expand rethrow the host abort reason before touching SQLite', async () => {
  const queried: string[] = [];
  const deps = toolDeps(queried);
  const calls = [
    { spec: buildHistorySearchToolSpec(deps), input: { query: 'alpha' } },
    { spec: buildExpandToolSpec(deps), input: { id: ref(1) } },
  ];
  const abortedWith = (reason: unknown) => {
    const controller = new AbortController();
    controller.abort(reason);
    return { signal: controller.signal };
  };

  for (const { spec, input } of calls) {
    const reason = new Error('host-aborted');
    await assert.rejects(spec.execute(input, abortedWith(reason)), (err) => err === reason);
    await assert.rejects(spec.execute(input, abortedWith('session stopped')), { message: 'session stopped' });
    await assert.rejects(spec.execute(input, abortedWith('')), { message: 'Cancelled' });
  }
  assert.deepEqual(queried, []);
});

test('memory-tools: trim_expand tool filter description only names available host tools', () => {
  const { description } = buildExpandToolSpec(toolDeps([])).input.properties.tool;
  assert.match(description, /\(e\.g\. "shell", "grep"\)/);
});

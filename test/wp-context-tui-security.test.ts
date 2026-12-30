import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOptions } from '../src/config.ts';
import { setupMemory } from '../src/memory.ts';
import { openMemoryStore } from '../src/memory-store.ts';
import { pruneContext, PRUNED_RESOLVED_ERROR } from '../src/prune.ts';
import { buildSidebarModel, buildGainReport, normalizeSnapshot } from '../src/tui-model.ts';
import { setupTrim } from '../src/plugin.ts';
import { compressOutput, normalizeTerminalText } from '../src/compress.ts';

test('WP07: mypy/oxlint errors resolve only for matching command+cwd and never cross different cwds', () => {
  const opts = parseOptions({
    protectRecentMessages: 4,
    protectRecentTokens: 1024,
    keepRecentToolResults: 1,
    pruneAfterToolChars: 10000,
    pruneMinResultChars: 300,
    prunePreviewLines: 0,
  });
  const failBody = 'src/app.py:12: error: Incompatible types\n' + 'detail line\n'.repeat(40) + '[Process exited with code 1]';
  const passBody = 'Success: no issues found in 12 source files\n';
  const pad = 'recent context padding '.repeat(80);
  const messages: any[] = [
    // Package A fails then passes in same cwd -> resolved!
    { id: 'm1', role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'shell', input: { command: 'mypy src', cwd: '/repo/a' } }] },
    { id: 'm2', role: 'tool', content: [{ type: 'tool-result', id: 'c1', name: 'shell', result: { type: 'text', value: failBody } }] },
    // Package B fails in different cwd -> must NOT be resolved by Package A passing!
    { id: 'm3', role: 'assistant', content: [{ type: 'tool-call', id: 'c2', name: 'shell', input: { command: 'mypy src', cwd: '/repo/b' } }] },
    { id: 'm4', role: 'tool', content: [{ type: 'tool-result', id: 'c2', name: 'shell', result: { type: 'text', value: failBody } }] },
    // Package A passes
    { id: 'm5', role: 'assistant', content: [{ type: 'tool-call', id: 'c3', name: 'shell', input: { command: 'mypy src', cwd: '/repo/a' } }] },
    { id: 'm6', role: 'tool', content: [{ type: 'tool-result', id: 'c3', name: 'shell', result: { type: 'text', value: passBody } }] },
    { id: 'm7', role: 'user', content: [{ type: 'text', text: pad }] },
    { id: 'm8', role: 'assistant', content: [{ type: 'text', text: pad }] },
    { id: 'm9', role: 'user', content: [{ type: 'text', text: pad }] },
    { id: 'm10', role: 'assistant', content: [{ type: 'text', text: pad }] },
  ];

  pruneContext({ sessionID: 's-ctx', messages }, opts, {
    allowNewDrops: true,
    pressure: { ratio: 0.88, usableTokens: 20_000 },
  });
  assert.ok(messages[1].content[0].result.value.startsWith(PRUNED_RESOLVED_ERROR), 'same-cwd mypy error must be resolved');
  assert.equal(messages[3].content[0].result.value, failBody, 'different-cwd mypy error must remain untouched');
});

test('WP07/WP09: unattended automation sessions (ses_aut_*) never receive interactive <recent_work> injection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-wp07-aut-'));
  const dbPath = join(dir, 'm.db');
  const project = '/proj/aut';
  const store = openMemoryStore({ dbPath, project });
  store.archive({
    event_id: 'ev1',
    project,
    session_id: 'ses_human1',
    created_at: Date.now() - 1000,
    text: '## Goal\nInteractive user work summary with enough details ' + 'x'.repeat(200),
  });
  store.close();

  let ctxHook: any = null;
  const ctx = {
    options: { memory: { enabled: true, dbPath, recentWork: true } },
    location: { directory: project },
    tool: {
      hook: async () => ({ dispose: async () => {} }),
      transform: async () => ({ dispose: async () => {} }),
    },
    session: {
      hook: async (name: string, fn: any) => { if (name === 'context') ctxHook = fn; return { dispose: async () => {} }; },
      get: async () => ({ id: 'ses_aut_12345', parentID: undefined }),
      context: async () => ({ messages: [] }),
    },
    event: { subscribe: async () => (async function* () {})() },
  };
  const stop = await setupMemory(ctx, parseOptions(ctx.options));
  try {
    const autEvent: any = { sessionID: 'ses_aut_12345', location: { directory: project }, system: [] };
    await ctxHook(autEvent);
    assert.equal(autEvent.system.length, 0, 'ses_aut_* unattended automation session must NOT receive <recent_work>');

    const humanEvent: any = { sessionID: 'ses_human2', location: { directory: project }, system: [] };
    await ctxHook(humanEvent);
    assert.equal(humanEvent.system.length, 1, 'interactive human root session receives <recent_work>');
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WP08: TUI model stays quiet when 0 active shell runs and renders sanitized active shell & recall summary when present', () => {
  const T0 = 1_700_000_000_000;
  const baseSnap = {
    version: 1,
    now: T0,
    sessionID: 's1',
    since: T0 - 60_000,
    revision: 3,
    engine: { enabled: true, shell: true, toolFiltering: true, pruning: true, compactionInputPruning: false, autoCompact: true, thresholds: { start: 0.65, force: 0.85, critical: 0.94 } },
    context: { known: true, estimatedTokens: 100_000, estimatedChars: 300_000, usableTokens: 250_000, limitTokens: 1_000_000, ratio: 0.4, source: 'model-catalog', media: false, at: T0 },
    shell: { known: true, runs: 10, changed: 8, savedChars: 40_000, active: 0, stale: 0, duplicateRunning: 0, failed: 0, activeItems: [] },
    filtering: { known: true, runs: 2, changed: 1, savedChars: 2000 },
    pruning: { known: true, calls: 4, drops: 5, removedChars: 20_000, lastReason: 'pruned', lastAt: T0, allowNewDrops: false },
    cache: { policy: 'stable', allowNewDrops: false, at: T0 },
    compaction: { known: false, running: false },
    memory: { enabled: true, active: true, summaries: 2, vaultRefs: 5, recalls: 3, recallHits: 2, recallMisses: 1, recallChars: 6000 },
  };

  // Quiet when 0 active
  const idleModel = buildSidebarModel(baseSnap, T0);
  assert.equal(idleModel.detailRows.some((r) => r.key === 'shell'), false, 'no extra shell row when 0 active');

  // Active shell runs render sanitized single-line row and appear in /trim report
  const activeSnap = {
    ...baseSnap,
    shell: {
      ...baseSnap.shell,
      active: 2,
      activeItems: [
        { label: 'npm test', elapsedMs: 14_000, state: 'running', duplicate: false },
        { label: 'tsc', elapsedMs: 3_000, state: 'running', duplicate: false },
      ],
    },
  };
  const norm = normalizeSnapshot(activeSnap);
  assert.equal(norm.shell.active, 2);
  assert.equal(norm.memory.recalls, 3);

  const activeModel = buildSidebarModel(activeSnap, T0);
  const shRow = activeModel.detailRows.find((r) => r.key === 'shell');
  assert.ok(shRow, 'detailRows must show Shell row when active > 0');
  assert.match(shRow!.value, /2 active/);
  assert.match(shRow!.value, /npm test 14s/);

  const rep = buildGainReport(activeSnap, T0);
  assert.match(rep, /Active shell: 2 \(npm test 14s, tsc 3s\)/);
  assert.match(rep, /recalls: 3 \(2 hit, 1 miss\)/);
});

test('WP09: config-off isolation (shell: false / enabled: false) and adversarial control-sequence safety', async () => {
  // 1. shell: false must NOT register execute.before
  const registered: string[] = [];
  const ctx = {
    options: { shell: false, toolFiltering: false, pruning: false, tui: { enabled: false } },
    location: { directory: '/proj/off' },
    tool: { hook: async (name: string) => { registered.push(`tool:${name}`); return { dispose: async () => {} }; } },
    session: { hook: async (name: string) => { registered.push(`session:${name}`); return { dispose: async () => {} }; } },
    event: { subscribe: async () => (async function* () {})() },
  };
  const stop = await setupTrim(ctx);
  await stop();
  assert.equal(registered.includes('tool:execute.before'), false);
  assert.equal(registered.includes('tool:execute.after'), false);

  // 2. Adversarial binary NUL & unterminated ESC fail safely
  const opts = parseOptions({ minOutputChars: 200 });
  const bin = 'safe text\u0000binary payload ' + 'a'.repeat(500);
  const binRes = compressOutput({ command: 'echo x', text: bin, exitCode: 0, options: opts });
  assert.equal(binRes.changed, false);

  // Unterminated OSC/DCS does not hang or throw
  const evilEsc = '\x1b]0;' + 'A'.repeat(20_000) + '\nnormal line\n';
  const t0 = performance.now();
  const norm = normalizeTerminalText(evilEsc);
  assert.ok(performance.now() - t0 < 100, 'normalizeTerminalText must stay bounded and fast');
  assert.match(norm, /normal line/);
});

test('WP07: critical-band (94%-99%) warm cache defers micro-drops below cacheMinSavingsChars to prevent 28k cache-bust churn, but prunes >= floor or >= 100% emergency', () => {
  const opts = parseOptions({
    protectRecentMessages: 4,
    protectRecentTokens: 1024,
    keepRecentToolResults: 1,
    pruneAfterToolChars: 10000,
    pruneMinResultChars: 300,
    cacheMinSavingsChars: 6000,
    prunePreviewLines: 0,
  });
  const smallTool = 'grep hit line\n'.repeat(120); // ~1680 chars (< 6000 floor)
  const pad = 'tail context padding '.repeat(80);
  const makeMsgs = () => [
    { id: 'm1', role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'grep', input: { pattern: 'foo' } }] },
    { id: 'm2', role: 'tool', content: [{ type: 'tool-result', id: 'c1', name: 'grep', result: { type: 'text', value: smallTool } }] },
    { id: 'm3', role: 'assistant', content: [{ type: 'tool-call', id: 'c2', name: 'grep', input: { pattern: 'bar' } }] },
    { id: 'm4', role: 'tool', content: [{ type: 'tool-result', id: 'c2', name: 'grep', result: { type: 'text', value: pad } }] },
    { id: 'm5', role: 'user', content: [{ type: 'text', text: pad }] },
    { id: 'm6', role: 'assistant', content: [{ type: 'text', text: pad }] },
    { id: 'm7', role: 'user', content: [{ type: 'text', text: pad }] },
    { id: 'm8', role: 'assistant', content: [{ type: 'text', text: pad }] },
  ];

  // At 96% (critical but < 100%) with verified warm cache: tiny 1.6k drop MUST be deferred!
  const msgs96 = makeMsgs();
  const r96 = pruneContext({ sessionID: 's-crit-warm', messages: msgs96 }, opts, {
    allowNewDrops: true,
    warmCache: true,
    coldCache: false,
    pressure: { ratio: 0.96, usableTokens: 20_000, estimatedChars: 58_000 },
  });
  assert.equal(r96.pruned, 0, 'tiny micro-drop at 96% warm cache must be deferred to avoid 28k cache bust');
  assert.equal(r96.warmCacheDeferred, true);

  // At 100% (emergency cap): prune immediately even for small drops!
  const msgs100 = makeMsgs();
  const r100 = pruneContext({ sessionID: 's-crit-emerg', messages: msgs100 }, opts, {
    allowNewDrops: true,
    warmCache: true,
    coldCache: false,
    pressure: { ratio: 1.0, usableTokens: 20_000, estimatedChars: 60_000 },
  });
  assert.ok(r100.pruned >= 1, 'emergency >= 100% must prune immediately');
});

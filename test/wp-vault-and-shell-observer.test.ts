import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOptions } from '../src/config.ts';
import { openMemoryStore } from '../src/memory-store.ts';
import { setupMemory, EXPAND_TOOL_NAME } from '../src/memory.ts';
import { processToolEvent, setupTrim } from '../src/plugin.ts';
import { createTrimStats } from '../src/stats.ts';

test('WP06: saveVault redacts secrets in target metadata and tracks completeness states honestly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-wp06-vault-'));
  const dbPath = join(dir, 'm.db');
  const store = openMemoryStore({ dbPath, project: '/proj/wp06' });
  try {
    // 1. Raw clean text -> raw-observed
    store.saveVault({
      project: '/proj/wp06',
      session_id: 's1',
      ref_id: 'trm_11111111111111111111111111111111',
      tool: 'shell',
      target: 'curl -H "Authorization: Bearer sk_live_supersecret1234567890" https://api.example.com/status',
      text: 'HTTP/1.1 200 OK\nall systems nominal\n',
    });
    const clean = store.getVault({ project: '/proj/wp06', ref_id: 'trm_11111111111111111111111111111111' }) as any;
    assert.equal(clean.found, true);
    assert.equal(clean.completeness, 'raw-observed');
    assert.doesNotMatch(String(clean.target ?? ''), /sk_live_supersecret/, 'secret in vault target MUST be redacted');

    // 2. Text containing secret -> redacted-original
    store.saveVault({
      project: '/proj/wp06',
      session_id: 's1',
      ref_id: 'trm_22222222222222222222222222222222',
      tool: 'shell',
      target: 'env',
      text: 'API_KEY=ghp_1234567890abcdef1234567890abcdef1234\nok\n',
    });
    const red = store.getVault({ project: '/proj/wp06', ref_id: 'trm_22222222222222222222222222222222' }) as any;
    assert.equal(red.found, true);
    assert.equal(red.completeness, 'redacted-original');
    assert.doesNotMatch(red.text, /ghp_123456/);
    assert.match(red.text, /completeness="redacted-original"/);

    // 3. Explicit compressed completeness
    store.saveVault({
      project: '/proj/wp06',
      session_id: 's1',
      ref_id: 'trm_33333333333333333333333333333333',
      tool: 'shell',
      target: 'npm test',
      text: '[50 lines omitted]\nok\n',
      completeness: 'compressed',
    });
    const comp = store.getVault({ project: '/proj/wp06', ref_id: 'trm_33333333333333333333333333333333' }) as any;
    assert.equal(comp.completeness, 'compressed');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WP06: virtualizeOutputChars archives primaryRaw (pre-compression) and trim_expand declares output.completeness & records recall metrics', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-wp06-raw-'));
  const dbPath = join(dir, 'm.db');
  const project = '/proj/wp06-raw';
  const tools = new Map<string, any>();
  const stats = createTrimStats({ options: { shell: true, pruning: true, memory: { enabled: true } } });
  const mockCtx = {
    options: { memory: { enabled: true, dbPath } },
    location: { directory: project },
    tool: {
      hook: async () => ({ dispose: async () => {} }),
      transform: async (fn: any) => { fn({ add: (t: any) => tools.set(t.name, t) }); return { dispose: async () => {} }; },
    },
    session: { hook: async () => ({ dispose: async () => {} }), context: async () => ({ messages: [] }) },
    event: { subscribe: async () => (async function* () {})() },
  };
  let vaultAdapter: any = null;
  const stop = await setupMemory(mockCtx, parseOptions(mockCtx.options), {
    onReady: ({ vault }: any) => { vaultAdapter = vault; stats.setMemoryState({ active: true }); },
    onRecall: ({ sessionID, found, chars }: any) => { stats.recordVaultRecall?.({ sessionID, found, chars }); },
  });
  try {
    const expandTool = tools.get(EXPAND_TOOL_NAME);
    assert.ok(expandTool.output.properties.completeness, 'trim_expand output schema must declare completeness');

    // Construct an output where compression removes ANSI/repeated lines, AND result still crosses virtualizeOutputChars
    const rawLines = [
      '\x1b[32mUNIQUE_RAW_MARKER_LINE_0\x1b[0m',
      ...Array.from({ length: 12 }, () => 'identical repeated padding line for compression'),
      ...Array.from({ length: 300 }, (_, i) => `data-row-${i}: payload_${i}_${'z'.repeat(40)}`),
    ];
    const rawText = rawLines.join('\n');
    const event: any = {
      sessionID: 's-raw',
      tool: 'shell',
      status: 'completed',
      input: { command: 'echo build-log' },
      result: { content: [{ type: 'text', text: rawText }], output: { exitCode: 0, output: rawText } },
    };
    const opts = parseOptions({ minOutputChars: 200, virtualizeOutputChars: 4000 });
    const changed = processToolEvent(event, opts, undefined, undefined, vaultAdapter);
    assert.equal(changed, true);
    const stub = event.result.content[0].text;
    const refMatch = stub.match(/ref "(trm_[0-9a-f]{32})"/);
    assert.ok(refMatch, `expected virtualization stub with ref, got: ${stub.slice(0, 200)}`);

    const expanded = await expandTool.execute(
      { id: refMatch[1], startLine: 1, endLine: 20 },
      { signal: new AbortController().signal, sessionID: 's-raw' },
    );
    assert.equal(expanded.output.found, true);
    assert.equal(expanded.output.completeness, 'raw-observed');
    // Must recover the raw pre-compression repeated lines (NOT "[11 identical lines omitted]")
    assert.doesNotMatch(expanded.content, /identical lines omitted/, 'vault must preserve primaryRaw before compression');
    assert.match(expanded.content, /UNIQUE_RAW_MARKER_LINE_0/);

    const snap = stats.snapshot('s-raw');
    assert.equal(snap.memory.recalls, 1);
    assert.equal(snap.memory.recallHits, 1);
    assert.ok(snap.memory.recallChars > 0);
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WP05: ShellObserver tracks lifecycle monotonically, strips secrets, detects duplicates read-only, bounds state, and cleans up', async () => {
  const mod = await import('../src/shell-observer.ts').catch(() => null);
  assert.ok(mod, 'src/shell-observer.ts must exist');
  const { createShellObserver, sanitizeCommandLabel } = mod as any;

  // Secret sanitization in program label
  assert.equal(sanitizeCommandLabel('API_KEY=secret123 curl -H "Authorization: Bearer tok" https://x.io'), 'curl');
  assert.equal(sanitizeCommandLabel('NODE_ENV=test npm run test -- --grep foo'), 'npm run test');
  assert.equal(sanitizeCommandLabel('git -C /secret/path status --porcelain'), 'git status');
  assert.doesNotMatch(sanitizeCommandLabel('TOKEN=ghp_1234567890abcdef ./deploy.sh --key=abc'), /ghp_|abc|secret/i);

  let now = 1_000_000;
  const obs = createShellObserver({ now: () => now, maxActivePerSession: 8, maxSessions: 16, staleAfterMs: 60_000 });

  // Concurrent duplicate label detection (read-only)
  obs.observeStart({ location: '/proj', sessionID: 's1', messageID: 'm1', callID: 'c1', tool: 'shell', command: 'npm test' });
  obs.observeStart({ location: '/proj', sessionID: 's1', messageID: 'm1', callID: 'c2', tool: 'shell', command: 'npm test -- --watch=false' });
  now += 5000;
  const snap1 = obs.snapshot('s1');
  assert.equal(snap1.active, 2);
  assert.equal(snap1.duplicateRunning, 1);
  assert.equal(snap1.items[0].label, 'npm test');
  assert.equal(snap1.items[0].elapsedMs, 5000);

  // Monotonic terminal transition + late/duplicate event idempotency
  obs.observeEnd({ location: '/proj', sessionID: 's1', messageID: 'm1', callID: 'c1', status: 'completed', exitCode: 0 });
  obs.observeEnd({ location: '/proj', sessionID: 's1', messageID: 'm1', callID: 'c1', status: 'error', exitCode: 1 }); // duplicate ignored
  obs.observeStart({ location: '/proj', sessionID: 's1', messageID: 'm1', callID: 'c1', tool: 'shell', command: 'npm test' }); // late start ignored
  const snap2 = obs.snapshot('s1');
  assert.equal(snap2.active, 1);
  assert.equal(snap2.completed, 1);
  assert.equal(snap2.failed, 0);

  // Lazy stale marking (zero background timers)
  now += 70_000;
  const snap3 = obs.snapshot('s1');
  assert.equal(snap3.stale, 1);
  assert.equal(snap3.items[0].state, 'stale');

  // 100+ concurrent synthetic runs stay bounded without leaking
  for (let i = 0; i < 120; i++) {
    obs.observeStart({ location: '/proj', sessionID: `stress-${i % 25}`, messageID: 'm', callID: `c-${i}`, tool: 'shell', command: `cargo test ${i}` });
  }
  assert.ok(obs.stats().sessions <= 16);
  assert.ok(obs.stats().totalActive <= 16 * 8);

  // Cleanup on forgetSession & clear
  obs.forgetSession('s1');
  assert.equal(obs.snapshot('s1').active, 0);
  obs.clear();
  assert.equal(obs.stats().sessions, 0);
});

test('WP05: setupTrim wires read-only ShellObserver into execute.before/after and stats snapshot without mutating commands', async () => {
  const hooks = new Map<string, any>();
  let rpcHandlers: any = null;
  const ctx = {
    options: { shell: true, shellObserver: true, pruning: true, tui: { enabled: true } },
    location: { directory: '/proj/obs' },
    tool: {
      hook: async (name: string, fn: any) => { hooks.set(name, fn); return { dispose: async () => {} }; },
    },
    session: {
      hook: async () => ({ dispose: async () => {} }),
      context: async () => ({ messages: [] }),
    },
    rpc: {
      register: async (_def: any, handlers: any) => { rpcHandlers = handlers; return { dispose: async () => {} }; },
    },
    event: { subscribe: async () => (async function* () {})() },
  };
  const stop = await setupTrim(ctx);
  try {
    assert.ok(hooks.has('execute.before'), 'setupTrim registers read-only execute.before observer');
    const beforeEvt = {
      location: { directory: '/proj/obs' },
      sessionID: 's-obs',
      messageID: 'm1',
      id: 'call-1',
      tool: 'shell',
      input: { command: 'SECRET=xyz npm test' },
    };
    hooks.get('execute.before')(beforeEvt);
    // Input MUST NOT be mutated
    assert.equal(beforeEvt.input.command, 'SECRET=xyz npm test');

    const activeSnap = await rpcHandlers.snapshot({ sessionID: 's-obs' });
    assert.equal(activeSnap.shell.active, 1);
    assert.equal(activeSnap.shell.activeItems[0].label, 'npm test');
    assert.doesNotMatch(JSON.stringify(activeSnap), /SECRET|xyz/);

    // Error branch marks failed and clears active
    hooks.get('execute.after')({
      location: { directory: '/proj/obs' },
      sessionID: 's-obs',
      messageID: 'm1',
      id: 'call-1',
      tool: 'shell',
      status: 'error',
      error: new Error('timed out'),
      input: { command: 'SECRET=xyz npm test' },
    });
    const afterSnap = await rpcHandlers.snapshot({ sessionID: 's-obs' });
    assert.equal(afterSnap.shell.active, 0);
    assert.equal(afterSnap.shell.failed, 1);
  } finally {
    await stop();
  }
});

test('WP06-hotfix: upgrading a pre-0.13 composite memory.db without vault.completeness migrates cleanly without setup-failed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-vault-migrate-'));
  const dbPath = join(dir, 'memory.db');
  const legacy = new DatabaseSync(dbPath);
  try {
    // Exact pre-0.13.0 schema: composite UNIQUE(project, event_id), user_version=1, vault table WITHOUT completeness column
    legacy.exec(`
      CREATE TABLE history (
        id INTEGER PRIMARY KEY,
        event_id TEXT NOT NULL,
        project TEXT NOT NULL,
        session_id TEXT,
        model TEXT,
        reason TEXT,
        created_at INTEGER NOT NULL,
        text TEXT NOT NULL,
        tokens_json TEXT,
        context_before_tokens INTEGER,
        context_after_tokens INTEGER,
        UNIQUE(project, event_id)
      );
      CREATE TABLE vault (
        id INTEGER PRIMARY KEY,
        project TEXT NOT NULL,
        session_id TEXT,
        ref_id TEXT NOT NULL,
        tool TEXT,
        target TEXT,
        tokens INTEGER,
        line_count INTEGER,
        created_at INTEGER NOT NULL,
        text TEXT NOT NULL,
        UNIQUE(project, ref_id)
      );
      PRAGMA user_version = 1;
    `);
    legacy.prepare(`
      INSERT INTO vault (project, session_id, ref_id, tool, target, tokens, line_count, created_at, text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('/proj/upgrade', 's0', 'trm_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'shell', 'npm test', 10, 2, Date.now(), 'old row line 1\nold row line 2');
  } finally {
    legacy.close();
  }

  let store: any = null;
  try {
    store = openMemoryStore({ dbPath, project: '/proj/upgrade', retentionDays: 60 });
    const oldRow = store.getVault({ project: '/proj/upgrade', ref_id: 'trm_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    assert.equal(oldRow.found, true);
    assert.equal(oldRow.completeness, 'redacted-original');
    assert.match(oldRow.text, /old row line 1/);

    store.saveVault({
      project: '/proj/upgrade',
      session_id: 's1',
      ref_id: 'trm_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      tool: 'shell',
      target: 'npm run check',
      text: 'new row after migration\n',
    });
    const newRow = store.getVault({ project: '/proj/upgrade', ref_id: 'trm_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
    assert.equal(newRow.found, true);
    assert.equal(newRow.completeness, 'raw-observed');
  } finally {
    try { store?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

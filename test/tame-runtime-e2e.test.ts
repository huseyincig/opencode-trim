import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTrim } from '../src/plugin.ts';
import { TOOL_NAME } from '../src/memory.ts';
import { buildGainReport, buildSidebarModel } from '../src/tui-model.ts';
import { UNTRUSTED_MEMORY_NOTICE } from '../src/memory/retrieval.ts';

const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);

test('F08: full setupTrim E2E wires TAME active capture, RPC/TUI quiet counters, zero context auto-injection, and progressive recall without compaction', async () => {
  const tools = new Map<string, any>();
  const hooks = new Map<string, any[]>();
  let rpcHandlers: any = null;
  const streams: Array<{ queue: any[]; wake: (() => void) | null; closed: boolean }> = [];
  const broadcast = (ev: any) => {
    for (const s of streams) {
      s.queue.push(ev);
      const w = s.wake;
      s.wake = null;
      w?.();
    }
  };

  const ctx: any = {
    location: { directory: '/tmp/trim-f08-e2e' },
    options: {
      tui: { enabled: true },
      memory: {
        enabled: true,
        dbPath: ':memory:',
        tame: { enabled: true, mode: 'active' },
      },
    },
    model: { list: async () => [{ providerID: 'p', id: 'm', limit: { context: 200_000, output: 8192 } }] },
    tool: {
      hook: async (name: string, cb: any) => {
        const list = hooks.get(`tool:${name}`) ?? [];
        list.push(cb);
        hooks.set(`tool:${name}`, list);
        return { dispose() {} };
      },
      transform: async (cb: any) => {
        cb({ add: (def: any) => tools.set(def.name, def) });
        return { dispose() {} };
      },
    },
    session: {
      hook: async (name: string, cb: any) => {
        const list = hooks.get(`session:${name}`) ?? [];
        list.push(cb);
        hooks.set(`session:${name}`, list);
        return { dispose() {} };
      },
      get: async ({ sessionID }: any) => ({ id: sessionID, parentID: null }),
      context: async () => [],
    },
    rpc: {
      register: async (_def: any, handlers: any) => {
        rpcHandlers = handlers;
        return { events: { emit() {} }, dispose() {} };
      },
    },
    event: {
      subscribe: async () => {
        const st = { queue: [] as any[], wake: null as (() => void) | null, closed: false };
        streams.push(st);
        return {
          async *[Symbol.asyncIterator]() {
            while (!st.closed || st.queue.length > 0) {
              if (st.queue.length === 0) await new Promise<void>((r) => { st.wake = r; });
              while (st.queue.length > 0) yield st.queue.shift();
            }
          },
        };
      },
    },
  };

  const stop = await setupTrim(ctx);
  await new Promise((r) => setTimeout(r, 20));

  const promptHooks = hooks.get('session:prompt') ?? [];
  const contextHooks = hooks.get('session:context') ?? [];
  assert.ok(promptHooks.length >= 1, 'TAME must register prompt hook when enabled');

  // 1. User constraint + assistant proposal + short user approval (ZERO compaction events!)
  for (const h of promptHooks) {
    await h({
      sessionID: 'ses_e2e',
      messageID: 'm_u1',
      prompt: [{ type: 'text', text: 'Bundan sonra açık onay olmadan commit ve push yapılmayacak.' }],
      delivery: 'queue',
    });
  }
  broadcast({
    id: 'evt_e1',
    type: 'session.inbox.delivered',
    created: Date.now(),
    location: { directory: '/tmp/trim-f08-e2e' },
    durable: { aggregateID: 'ses_e2e', seq: 1, version: 1 },
    data: { sessionID: 'ses_e2e', inboxID: 'm_u1' },
  });
  broadcast({
    id: 'evt_e2',
    type: 'session.text.ended',
    created: Date.now() + 1000,
    location: { directory: '/tmp/trim-f08-e2e' },
    durable: { aggregateID: 'ses_e2e', seq: 2, version: 1 },
    data: { sessionID: 'ses_e2e', assistantMessageID: 'm_a1', ordinal: 0, text: 'Proposal: adopt strict additive SQLite schema migrations.' },
  });
  await new Promise((r) => setTimeout(r, 25));

  for (const h of promptHooks) {
    await h({
      sessionID: 'ses_e2e',
      messageID: 'm_u2',
      prompt: [{ type: 'text', text: 'evet uygula' }],
      delivery: 'queue',
    });
  }
  broadcast({
    id: 'evt_e3',
    type: 'session.inbox.delivered',
    created: Date.now() + 2000,
    location: { directory: '/tmp/trim-f08-e2e' },
    durable: { aggregateID: 'ses_e2e', seq: 3, version: 1 },
    data: { sessionID: 'ses_e2e', inboxID: 'm_u2' },
  });
  await new Promise((r) => setTimeout(r, 35));

  // 2. Verify session.context does NOT auto-inject TAME memory (prompt-cache prefix stays byte-identical!)
  const ctxEvent: any = {
    sessionID: 'ses_e2e',
    location: { directory: '/tmp/trim-f08-e2e' },
    model: { providerID: 'p', id: 'm' },
    system: [{ type: 'text', text: 'base system prompt' }],
    messages: [{ id: 'm_u1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    tools: {},
  };
  for (const h of contextHooks) await h(ctxEvent);
  assert.equal(ctxEvent.system.length, 1, 'TAME must NEVER auto-inject into session.context system prompt');

  // 3. Recall and progressive detail expansion via trim_history_search
  const historyTool = tools.get(TOOL_NAME);
  const rec = await historyTool.execute(
    { query: 'SQLite schema migrations', source: 'memory' },
    { location: { directory: '/tmp/trim-f08-e2e' }, sessionID: 'ses_e2e' },
  );
  assert.equal(rec.output.memory.length, 1);
  assert.equal(rec.output.memory[0].kind, 'DECISION');
  assert.equal(rec.output.memory[0].authority, 'USER_EXPLICIT');
  assert.equal(rec.output.untrustedDataNotice, UNTRUSTED_MEMORY_NOTICE);

  const expanded = await historyTool.execute(
    { id: rec.output.memory[0].id },
    { location: { directory: '/tmp/trim-f08-e2e' }, sessionID: 'ses_e2e' },
  );
  assert.equal(expanded.output.detail.id, rec.output.memory[0].id);

  // 4. Privacy-safe RPC snapshot & TUI model + /trim report
  const snap = await rpcHandlers.snapshot({ sessionID: 'ses_e2e' });
  const snapJson = JSON.stringify(snap);
  assert.equal(snap.memory.tame.enabled, true);
  assert.equal(snap.memory.tame.mode, 'active');
  assert.equal(snap.memory.tame.active, 2);
  assert.ok(!snapJson.includes('SQLite schema migrations'), 'RPC snapshot must NEVER leak memory text');
  assert.ok(!snapJson.includes('/tmp/trim-f08-e2e'), 'RPC snapshot must NEVER leak file paths');

  const model = buildSidebarModel(snap);
  const memRow = model.detailRows.find((r) => r.key === 'memory');
  assert.ok(memRow?.value.includes('2 mem'), `expected TAME active count in Memory row, got ${memRow?.value}`);

  const report = buildGainReport(snap);
  assert.ok(report.split('\n').every((l) => isAscii(l)), 'gain report must stay pure ASCII');
  assert.match(report, /TAME: active \(healthy\) \| 2 active/);

  for (const s of streams) {
    s.closed = true;
    const w = s.wake;
    s.wake = null;
    w?.();
  }
  await stop();
});

test('F08: TAME disabled (default) keeps RPC snapshot and sidebar identical to baseline with zero TAME overhead', async () => {
  let rpcHandlers: any = null;
  let promptHookRegistered = false;
  const ctx: any = {
    location: { directory: '/tmp/trim-f08-off' },
    options: { tui: { enabled: true }, memory: { enabled: true, dbPath: ':memory:' } },
    model: { list: async () => [] },
    tool: {
      hook: async () => ({ dispose() {} }),
      transform: async () => ({ dispose() {} }),
    },
    session: {
      hook: async (name: string) => {
        if (name === 'prompt') promptHookRegistered = true;
        return { dispose() {} };
      },
      context: async () => [],
    },
    rpc: {
      register: async (_def: any, handlers: any) => {
        rpcHandlers = handlers;
        return { events: { emit() {} }, dispose() {} };
      },
    },
    event: { subscribe: async () => ({ async *[Symbol.asyncIterator]() {} }) },
  };
  const stop = await setupTrim(ctx);
  const snap = await rpcHandlers.snapshot({ sessionID: 'ses_off' });
  await stop();

  assert.equal(promptHookRegistered, false, 'prompt hook must not be registered when TAME is off');
  assert.equal('tame' in snap.memory, false, 'tame key must be omitted from RPC snapshot when disabled');
});

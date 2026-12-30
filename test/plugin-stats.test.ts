import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTrim } from '../src/plugin.ts';
import { parseOptions } from '../src/config.ts';
import { TRIM_STATS_RPC } from '../src/stats-rpc.ts';
import { PRUNED } from '../src/prune.ts';
import { ContextCache } from '../src/cache.ts';

const BASE = { minOutputChars: 200, maxOutputLines: 25, maxOutputChars: 2500, minSavingsRatio: 0.05, protectRecentMessages: 4, pruneAfterToolChars: 10000 };
const EVENT_TYPES = ['session.compaction.started', 'session.compaction.ended', 'session.compaction.failed', 'session.step.ended', 'session.execution.interrupted', 'session.deleted', 'session.moved', 'session.revert.committed', 'model.updated', 'provider.updated'];

// Never read or write the developer's real settings.json.
const SETTINGS_DIR = mkdtempSync(join(tmpdir(), 'trim-plugin-stats-'));
const SETTINGS = join(SETTINGS_DIR, 'settings.json');
process.env.OPENCODE_TRIM_SETTINGS_PATH = SETTINGS;
after(() => rmSync(SETTINGS_DIR, { recursive: true, force: true }));

function harness(options = {}, { rpc = true, event = true, rpcRegister, events } = {}) {
  const log = { hooks: [], disposed: [], rpcRegistered: [], emitted: [], subscribed: [] };
  let toolCb; let contextCb; const hookFns = {};
  const queue = []; let wake; let done = false;
  const ctx = {
    options, location: { directory: '/proj/secret' },
    tool: { hook: async (name, fn) => { log.hooks.push(`tool:${name}`); toolCb = fn; return { dispose: async () => log.disposed.push(`tool:${name}`) }; } },
    session: { get: async ({ sessionID }) => ({ id: sessionID }), hook: async (name, fn) => { log.hooks.push(`session:${name}`); hookFns[name] = fn; if (name === 'context') contextCb = fn; return { dispose: async () => log.disposed.push(`session:${name}`) }; } },
  };
  let handlers;
  if (rpc) {
    ctx.rpc = { register: rpcRegister ?? (async (def, h) => {
      log.rpcRegistered.push(def); handlers = h;
      return { events: { emit: async (n, p) => { if (events?.emit) return events.emit(n, p); log.emitted.push([n, p]); } }, dispose: async () => log.disposed.push('rpc') };
    }) };
  }
  if (event) {
    ctx.event = { subscribe: async (args) => {
      log.subscribed.push(args);
      args.signal.addEventListener('abort', () => { done = true; wake?.(); });
      return (async function* () { while (!done) { if (queue.length) yield queue.shift(); else await new Promise((r) => { wake = r; }); } })();
    } };
  }
  return {
    ctx, log, get toolCb() { return toolCb; }, get contextCb() { return contextCb; }, hookFns,
    snapshot: (sessionID) => handlers.snapshot({ sessionID }),
    get handlers() { return handlers; },
    push: (e) => { queue.push(e); wake?.(); },
    isDone: () => done,
  };
}
const tick = () => new Promise((r) => setTimeout(r, 15));
const shellEvent = (content, sessionID = 's1') => ({ status: 'completed', sessionID, tool: 'shell', input: { command: 'npm test' }, result: { content, metadata: { exitCode: 0 } } });
const bigShell = () => [...Array.from({ length: 180 }, (_, i) => `status ${i}`), 'Tests: 180 passed'].join('\n');
function toolMessages(n = 20) {
  const messages = [];
  for (let i = 0; i < n; i++) {
    messages.push({ role: 'assistant', content: [{ type: 'tool-call', id: `id${i}`, name: 'shell', input: { command: 'npm test' } }] });
    messages.push({ role: 'tool', content: [{ type: 'tool-result', id: `id${i}`, name: 'shell', result: { value: 'x'.repeat(1100) } }] });
  }
  return messages;
}
const ctxEvent = (messages, sessionID = 's1') => ({ sessionID, model: { providerID: 'test', id: 'model', limit: { context: 100000, output: 4000 } }, messages, tools: {}, system: [], options: {} });

test('default options: tui is enabled and opencode-trim-stats RPC registers out of the box', async () => {
  assert.equal(parseOptions().tui.enabled, true);
  assert.equal(parseOptions({}).tui.enabled, true);
  for (const options of [{}, BASE, { ...BASE, tui: {} }]) {
    const h = harness(options);
    const stop = await setupTrim(h.ctx);
    assert.equal(h.log.rpcRegistered.length, 1);
    assert.equal(h.log.rpcRegistered[0], TRIM_STATS_RPC);
    assert.equal(h.log.rpcRegistered[0].id, 'opencode-trim-stats');
    await stop();
  }
});

test('tui disabled (explicit): no RPC, subscription or stats hooks; hook set unchanged', async () => {
  const h = harness({ ...BASE, tui: { enabled: false } });
  h.ctx.rpc.register = () => assert.fail('rpc.register called');
  h.ctx.event.subscribe = () => assert.fail('subscribed');
  const stop = await setupTrim(h.ctx);
  assert.deepEqual(h.log.hooks, ['tool:execute.after', 'session:context', 'session:fork']);
  await stop(); await stop();
  assert.deepEqual(h.log.disposed, ['session:fork', 'session:context', 'tool:execute.after']);
  const noPrune = harness({ ...BASE, pruning: false, tui: { enabled: false } });
  const stopNoPrune = await setupTrim(noPrune.ctx);
  assert.deepEqual(noPrune.log.hooks, ['tool:execute.after'], 'no stats-only context hook without tui');
  await stopNoPrune();
});

test('tui disabled vs enabled: identical tool and context results', async () => {
  const run = async (tui) => {
    const h = harness({ ...BASE, tui: { enabled: tui } });
    const stop = await setupTrim(h.ctx);
    const e = shellEvent(bigShell());
    await h.toolCb(e);
    const messages = toolMessages();
    await h.contextCb(ctxEvent(messages));
    await stop();
    return { e, messages };
  };
  const off = await run(false);
  const on = await run(true);
  const stripToken = (ev: any) => {
    const clone = structuredClone(ev);
    const env = clone?.result?.metadata?.['opencode-mesh'];
    if (env && typeof env.token === 'string') {
      assert.match(env.token, /^[0-9a-f-]{36}$/i);
      env.token = '<provenance-token>';
    }
    return clone;
  };
  assert.deepEqual(stripToken(on.e), stripToken(off.e));
  assert.deepEqual(on.messages, off.messages);
  assert.equal(on.messages[1].content[0].result.value, PRUNED);
});

test('tui enabled: registers the RPC contract and records shell, filtering, pruning, context', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  assert.equal(h.log.rpcRegistered.length, 1);
  assert.equal(h.log.rpcRegistered[0], TRIM_STATS_RPC);
  assert.equal(h.log.subscribed.length, 1);
  assert.deepEqual(h.log.subscribed[0].types, EVENT_TYPES);

  const e = shellEvent(bigShell());
  const before = e.result.content.length;
  await h.toolCb(e);
  assert.match(e.result.content, /lines omitted/);
  await h.toolCb(shellEvent('ok')); // eligible but below threshold: a run, no change
  await h.toolCb({ status: 'completed', sessionID: 's1', tool: 'custom-mcp-tool', input: {}, result: { content: 'x'.repeat(5000) } }); // not ours
  await h.toolCb(shellEvent(bigShell(), 's2'));
  const grep = { status: 'completed', sessionID: 's1', tool: 'grep', input: {}, result: { content: 'src/a.js:1:match line\n'.repeat(400) } };
  await h.toolCb(grep);

  const messages = toolMessages();
  await h.contextCb(ctxEvent(messages));

  const s = await h.snapshot('s1');
  assert.equal(s.shell.runs, 2);
  assert.equal(s.shell.changed, 1);
  assert.equal(s.shell.savedChars, before - e.result.content.length);
  assert.equal(s.filtering.runs, 1);
  assert.equal(s.filtering.changed, 1);
  assert.ok(s.filtering.savedChars > 0);
  assert.equal(s.pruning.calls, 1);
  assert.ok(s.pruning.drops > 0);
  assert.equal(s.pruning.lastReason, 'pruned');
  assert.ok(s.pruning.removedChars > 0);
  assert.equal(s.context.known, true);
  assert.equal(s.context.limitTokens, 100000);
  assert.equal(s.context.source, 'event-model');
  assert.equal(s.context.media, false);
  assert.ok(s.context.estimatedTokens > 0 && s.context.estimatedChars > 0 && s.context.ratio > 0);
  assert.ok(s.revision > 0);
  assert.ok(['stable', 'bust', 'deferred'].includes(s.cache.policy));
  const s2 = await h.snapshot('s2');
  assert.equal(s2.shell.runs, 1);
  assert.equal(s2.filtering.runs, 0);
  assert.equal(s2.pruning.calls, 0, 'isolation between sessions');
  assert.ok(!JSON.stringify(s).includes('/proj/secret'));
  await stop();
});

test('context estimate is taken after pruning (smaller than before)', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  const messages = toolMessages();
  const raw = structuredClone(messages);
  const { estimateRequest } = await import('../src/pressure.ts');
  const full = estimateRequest(ctxEvent(raw), new Map(), { outputReserveTokens: 8192 }).estimatedChars;
  await h.contextCb(ctxEvent(messages));
  const s = await h.snapshot('s1');
  assert.ok(s.context.estimatedChars < full, `${s.context.estimatedChars} < ${full}`);
  await stop();
});

test('compaction events from a foreign location are ignored; local/unknown locations count', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  h.push({ type: 'session.compaction.ended', location: { directory: '/proj/other' }, data: { sessionID: 'foreign', reason: 'auto' } });
  h.push({ type: 'session.compaction.ended', data: { sessionID: 'foreign2', reason: 'auto', location: { directory: '/proj/other/../other2' } } });
  h.push({ type: 'session.compaction.ended', location: { directory: '/proj/x/../secret' }, data: { sessionID: 'local', reason: 'auto' } });
  h.push({ type: 'session.compaction.ended', data: { sessionID: 'unknown', reason: 'auto' } });
  h.push({ type: 'session.compaction.ended', data: { sessionID: 'foreign3', reason: 'auto' }, properties: { location: { directory: '/proj/other' } } });
  h.push({ type: 'session.compaction.ended', data: { sessionID: 'local2', reason: 'auto' }, properties: { location: { directory: '/proj/secret' } } });
  await tick();
  assert.equal((await h.snapshot('local2')).compaction.autoEvents, 1);
  for (const id of ['foreign', 'foreign2', 'foreign3']) {
    const s = await h.snapshot(id);
    assert.equal(s.compaction.known, false);
    assert.equal(s.compaction.autoEvents, null);
    assert.equal(s.revision, 0);
  }
  assert.equal((await h.snapshot('local')).compaction.autoEvents, 1);
  assert.equal((await h.snapshot('unknown')).compaction.autoEvents, 1);
  assert.ok(h.log.emitted.every(([, p]) => ['local', 'local2', 'unknown'].includes(p.sessionID)));
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(h.log.emitted.every(([, p]) => ['local', 'local2', 'unknown'].includes(p.sessionID)));
  assert.ok(h.log.emitted.length >= 1);
  await stop();
});

test('compaction events: counts by reason, before from latest context, after from next context hook', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  await h.contextCb(ctxEvent(toolMessages(2)));
  const beforeSnap = await h.snapshot('s1');
  h.push({ type: 'session.compaction.started', data: { sessionID: 's1' } });
  h.push({ type: 'session.compaction.ended', data: { sessionID: 's1', reason: 'auto', text: 'summary SECRETTEXT' } });
  h.push({ type: 'session.compaction.ended', properties: { sessionID: 's1', reason: 'manual' } });
  h.push({ type: 'session.compaction.failed', data: { sessionID: 's1' } });
  h.push({ type: 'session.compaction.ended', data: { sessionID: 's2', reason: 'auto' } });
  h.push({ type: 'session.other', data: { sessionID: 's1' } });
  await tick();
  let k = (await h.snapshot('s1')).compaction;
  assert.deepEqual([k.autoEvents, k.manualEvents, k.failedEvents, k.running], [1, 1, 1, false]);
  assert.equal(k.beforeTokens, beforeSnap.context.estimatedTokens);
  assert.equal(k.afterTokens, null);
  assert.equal((await h.snapshot('s2')).compaction.autoEvents, 1);
  h.push({ type: 'session.compaction.started', data: { sessionID: 's1' } });
  h.push({ type: 'session.compaction.ended', data: { sessionID: 's1', reason: 'auto' } });
  await tick();
  await h.contextCb(ctxEvent([{ role: 'user', content: 'short summary' }]));
  k = (await h.snapshot('s1')).compaction;
  assert.equal(k.autoEvents, 2);
  assert.ok(k.afterTokens !== null && k.afterTokens < k.beforeTokens);
  assert.equal(k.reducedTokens, k.beforeTokens - k.afterTokens);
  assert.ok(k.reducedRatio > 0 && k.reducedRatio < 1);
  assert.ok(!JSON.stringify(await h.snapshot('s1')).includes('SECRETTEXT'));
  await stop();
});

test('auxiliary context kinds (title, generate, compaction) never overwrite live context or pruning stats', async () => {
  const h = harness({ ...BASE, tui: { enabled: true }, maxTokens: '400k' });
  const stop = await setupTrim(h.ctx);
  const bigEvent = {
    ...ctxEvent(toolMessages(12)),
    kind: 'primary',
    model: { id: 'hy4-flash', providerID: 'opencode-go', limit: { context: 1_000_000, output: 65_536 } },
    system: [{ type: 'text', text: 'line1\nline2\n'.repeat(200) }],
  };
  await h.contextCb(bigEvent);
  const before = await h.snapshot('s1');
  assert.equal(before.context.usableTokens, 400_000);
  assert.equal(before.context.limitTokens, 1_000_000, 'limitTokens must preserve uncapped model window alongside usableTokens cap');
  assert.equal(before.context.breakdown.systemChars, 'line1\nline2\n'.repeat(200).length, 'systemChars must measure raw part.text without JSON escape inflation');

  // Now fire auxiliary title, generate, and compaction requests on the session.context hook
  for (const auxKind of ['title', 'generate', 'compaction']) {
    await h.contextCb({
      sessionID: 's1',
      kind: auxKind,
      model: { id: 'small', providerID: 'p', limit: { context: 32_000, output: 2048 } },
      system: [{ type: 'text', text: 'summarize title' }],
      messages: [{ role: 'user', content: 'hi' }],
      tools: {},
    });
  }
  const after = await h.snapshot('s1');
  assert.equal(after.context.estimatedTokens, before.context.estimatedTokens, 'auxiliary requests must not overwrite live estimatedTokens');
  assert.equal(after.context.usableTokens, 400_000, 'auxiliary requests must not overwrite live usableTokens');
  assert.equal(after.context.limitTokens, 1_000_000, 'auxiliary requests must not overwrite live limitTokens');
  assert.deepEqual(after.context.breakdown, before.context.breakdown, 'auxiliary requests must not overwrite live breakdown');
  assert.equal(after.pruning.calls, before.pruning.calls, 'auxiliary requests must not overwrite pruning stats');
  await stop();
});

test('changed event is emitted (throttled) with {sessionID, revision}', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  for (let i = 0; i < 5; i++) await h.toolCb(shellEvent(bigShell()));
  assert.deepEqual(h.log.emitted, []);
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(h.log.emitted.length, 1);
  assert.deepEqual(h.log.emitted[0][0], 'changed');
  assert.deepEqual(Object.keys(h.log.emitted[0][1]).sort(), ['revision', 'sessionID']);
  assert.equal(h.log.emitted[0][1].sessionID, 's1');
  assert.equal(h.log.emitted[0][1].revision, (await h.snapshot('s1')).revision);
  await stop();
});

test('cleanup: aborts subscription, disposes RPC and timers, idempotent, no emits afterwards', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  await h.toolCb(shellEvent(bigShell()));
  await stop(); await stop();
  assert.equal(h.isDone(), true);
  assert.equal(h.log.disposed.filter((x) => x === 'rpc').length, 1);
  assert.equal(h.log.subscribed[0].signal.aborted, true);
  await new Promise((r) => setTimeout(r, 350));
  assert.deepEqual(h.log.emitted, []);
  await h.toolCb(shellEvent(bigShell())); // still harmless after cleanup
});

test('tui enabled without RPC or event APIs: engine unaffected; no reader', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } }, { rpc: false, event: false });
  const stop = await setupTrim(h.ctx);
  const e = shellEvent(bigShell());
  await h.toolCb(e);
  assert.match(e.result.content, /lines omitted/);
  await stop();
});

test('failing RPC registration/emit/subscription never breaks the engine', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } }, { rpcRegister: async () => { throw new Error('rpc unavailable'); } });
  h.ctx.event.subscribe = async () => { throw new Error('no events'); };
  const stop = await setupTrim(h.ctx);
  const e = shellEvent(bigShell());
  await h.toolCb(e);
  assert.match(e.result.content, /lines omitted/);
  await stop();
  const h2 = harness({ ...BASE, tui: { enabled: true } }, { events: { emit: async () => { throw new Error('emit failed'); } } });
  const stop2 = await setupTrim(h2.ctx);
  await h2.toolCb(shellEvent(bigShell()));
  await new Promise((r) => setTimeout(r, 300));
  await stop2();
});

test('tui enabled with pruning disabled: stats-only context hook records context, nothing is pruned', async () => {
  const h = harness({ ...BASE, pruning: false, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  assert.deepEqual(h.log.hooks, ['tool:execute.after', 'session:context']);
  const messages = toolMessages();
  const raw = structuredClone(messages);
  await h.contextCb(ctxEvent(messages));
  assert.deepEqual(messages, raw);
  const s = await h.snapshot('s1');
  assert.equal(s.context.known, true);
  assert.equal(s.pruning.known, false);
  assert.equal(s.cache.policy, 'off');
  await stop();
});

test('RPC contract: snapshot accepts refresh and update requires confirmation', () => {
  assert.deepEqual(TRIM_STATS_RPC.methods.snapshot.input.properties.refresh, { type: 'boolean' });
  assert.deepEqual(TRIM_STATS_RPC.methods.snapshot.input.required, ['sessionID']);
  assert.equal(TRIM_STATS_RPC.methods.snapshot.input.additionalProperties, false);
  assert.deepEqual(TRIM_STATS_RPC.methods.update.input.required, ['sessionID', 'confirm']);
  assert.equal(TRIM_STATS_RPC.methods.update.input.additionalProperties, false);
  assert.deepEqual(TRIM_STATS_RPC.methods.update.output.required, ['ok', 'status', 'message']);
});

// The repository root is a git checkout, so these never reach the registry or start a process.
test('snapshot carries pluginUpdate and update is wired, validated and cancelled on dispose', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  const s = await h.handlers.snapshot({ sessionID: 's1', refresh: true });
  assert.equal(s.sessionID, 's1');
  assert.equal(s.pluginUpdate.installKind, 'source');
  assert.equal(s.pluginUpdate.updateAvailable, false);
  assert.match(s.pluginUpdate.current, /^\d+\.\d+\.\d+$/);
  assert.equal((await h.handlers.update({ sessionID: 's1', confirm: true })).status, 'unsupported');
  for (const bad of [undefined, {}, { sessionID: 's1' }, { sessionID: 's1', confirm: false }, { sessionID: '', confirm: true }, { sessionID: 'x'.repeat(513), confirm: true }]) {
    const out = await h.handlers.update(bad);
    assert.equal(out.ok, false);
    assert.equal(out.status, 'failed');
  }
  await stop();
  assert.match((await h.handlers.update({ sessionID: 's1', confirm: true })).message, /cancelled/);
});

test('snapshot.engine.pruneSubagents reflects the default and configured mode', async () => {
  for (const [configured, expected] of [[undefined, 'emergency'], ['emergency', 'emergency'], ['never', 'never'], ['always', 'always']]) {
    const h = harness({ ...BASE, tui: { enabled: true }, ...(configured ? { pruneSubagents: configured } : {}) });
    const stop = await setupTrim(h.ctx);
    assert.equal((await h.snapshot('s1')).engine.pruneSubagents, expected);
    await stop();
  }
});

test('flush RPC refuses child sessions unless pruneSubagents is always', async (t) => {
  const requestFlush = t.mock.method(ContextCache.prototype, 'requestFlush');
  for (const mode of ['emergency', 'never', 'always']) {
    const h = harness({ ...BASE, tui: { enabled: true }, pruneSubagents: mode });
    h.ctx.session.get = async ({ sessionID }) => {
      if (sessionID === 'unknown') throw new Error('lookup failed');
      return sessionID === 'child' ? { id: sessionID, parentID: 'root' } : { id: sessionID };
    };
    const stop = await setupTrim(h.ctx);
    for (const sessionID of ['child', 'ses_aut_1', 'unknown']) {
      requestFlush.mock.resetCalls();
      const queued = mode === 'always';
      assert.deepEqual(await h.handlers.flush({ sessionID }), { queued, sessionID }, `${mode} ${sessionID}`);
      assert.equal(requestFlush.mock.callCount(), queued ? 1 : 0, `${mode} ${sessionID}`);
    }
    assert.deepEqual(await h.handlers.flush({ sessionID: 'root' }), { queued: true, sessionID: 'root' }, mode);
    await stop();
  }
});

async function live(t, options = {}) {
  rmSync(SETTINGS, { force: true });
  const h = harness({ ...BASE, tui: { enabled: true }, ...options });
  const stop = await setupTrim(h.ctx);
  t.after(async () => { await stop(); rmSync(SETTINGS, { force: true }); });
  const configure = (patch) => h.handlers.configure({ sessionID: 's1', ...patch });
  return { h, stop, configure };
}
const compresses = async (h, sessionID) => {
  const e = shellEvent(bigShell(), sessionID);
  await h.toolCb(e);
  return /lines omitted/.test(e.result.content);
};
const filters = async (h, sessionID) => {
  const content = 'src/a.js:1:match line\n'.repeat(400);
  const e = { status: 'completed', sessionID, tool: 'grep', input: {}, result: { content } };
  await h.toolCb(e);
  return e.result.content !== content;
};
const prunes = async (h, sessionID) => {
  const messages = toolMessages();
  await h.contextCb(ctxEvent(messages, sessionID));
  return messages[1].content[0].result.value === PRUNED;
};

test('configure toggles shell and toolFiltering in both directions on the next call', async (t) => {
  const { h, configure } = await live(t, { shell: false, toolFiltering: false });
  assert.equal(await compresses(h, 'a'), false);
  assert.equal(await filters(h, 'a'), false);
  const on = await configure({ shell: true, toolFiltering: true });
  assert.equal(on.ok, true);
  assert.equal(on.persisted, true);
  assert.equal(on.hasOverrides, true);
  assert.equal(on.settings.shell, true);
  assert.equal(await compresses(h, 'b'), true);
  assert.equal(await filters(h, 'b'), true);
  const s = await h.snapshot('b');
  assert.equal(s.engine.shell, true);
  assert.equal(s.engine.hasOverrides, true);
  await configure({ shell: false, toolFiltering: false });
  assert.equal(await compresses(h, 'c'), false);
  assert.equal(await filters(h, 'c'), false);
});

test('configure toggles pruning in both directions, registering the fork hook once', async (t) => {
  const { h, configure } = await live(t, { pruning: false });
  assert.equal(await prunes(h, 'a'), false);
  await configure({ pruning: true });
  assert.equal(await prunes(h, 'b'), true);
  assert.equal((await h.snapshot('b')).engine.pruning, true);
  await configure({ pruning: false });
  assert.equal(await prunes(h, 'c'), false);
  await configure({ pruning: true });
  assert.equal(h.log.hooks.filter((x) => x === 'session:fork').length, 1);
  assert.equal(h.log.hooks.filter((x) => x === 'session:context').length, 1);
});

test('configure toggles autoCompact and pruneSubagents live', async (t) => {
  const { h, configure } = await live(t, { autoCompact: false });
  const compacted = [];
  h.ctx.session.compact = async ({ sessionID }) => { compacted.push(sessionID); };
  h.ctx.session.get = async ({ sessionID }) => (sessionID.startsWith('child') ? { id: sessionID, parentID: 'root' } : { id: sessionID });
  const huge = () => Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'word '.repeat(20_000) }));
  await h.contextCb(ctxEvent(huge(), 'a'));
  await tick();
  assert.deepEqual(compacted, []);
  await configure({ autoCompact: true });
  await h.contextCb(ctxEvent(huge(), 'b'));
  await tick();
  assert.deepEqual(compacted, ['b']);
  await configure({ autoCompact: false });
  await h.contextCb(ctxEvent(huge(), 'c'));
  await tick();
  assert.deepEqual(compacted, ['b']);

  assert.equal(await prunes(h, 'child-1'), false);
  await configure({ pruneSubagents: 'always' });
  assert.equal(await prunes(h, 'child-2'), true);
  assert.deepEqual(await h.handlers.flush({ sessionID: 'child-2' }), { queued: true, sessionID: 'child-2' });
  await configure({ pruneSubagents: 'never' });
  assert.deepEqual(await h.handlers.flush({ sessionID: 'child-2' }), { queued: false, sessionID: 'child-2' });
});

test('configure switches between fixed cap, percentage cap and uncapped; persists and resets', async (t) => {
  const { h, stop, configure } = await live(t, { pruneAt: '80%' });
  const usable = async (target, sessionID) => {
    await target.contextCb(ctxEvent([{ role: 'user', content: 'hi' }], sessionID));
    return (await target.snapshot(sessionID)).context.usableTokens;
  };
  const caps = async (target) => {
    const { contextWindowCap, contextWindowRatioCap, hasOverrides } = (await target.snapshot('s1')).engine;
    return [contextWindowCap, contextWindowRatioCap, hasOverrides];
  };
  assert.deepEqual(await caps(h), [250000, 0.8, false]);
  assert.equal(existsSync(SETTINGS), false, 'boot never creates the file');

  let out = await configure({ contextWindowCap: 50000 });
  assert.deepEqual([out.settings.contextWindowCap, out.settings.contextWindowRatioCap], [50000, null]);
  assert.equal(await usable(h, 'fixed'), 50000);
  out = await configure({ contextWindowRatioCap: 0.4 });
  assert.deepEqual([out.settings.contextWindowCap, out.settings.contextWindowRatioCap], [50000, 0.4]);
  assert.equal(await usable(h, 'ratio'), 40000);
  await configure({ contextWindowCap: 0 });
  assert.equal(await usable(h, 'uncapped'), 100000 - 8192);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS, 'utf8')), { contextWindowCap: 0, contextWindowRatioCap: null });
  await stop();

  const again = harness({ ...BASE, tui: { enabled: true }, pruneAt: '80%' });
  const stopAgain = await setupTrim(again.ctx);
  t.after(stopAgain);
  assert.deepEqual(await caps(again), [0, null, true]);
  assert.equal(await usable(again, 'restart'), 100000 - 8192);
  const reset = await again.handlers.configure({ sessionID: 's1', reset: true });
  assert.deepEqual(reset, {
    ok: true, persisted: true, hasOverrides: false, reloadRequired: false,
    settings: { shell: true, toolFiltering: true, pruning: true, autoCompact: true, pruneSubagents: 'emergency', contextWindowCap: 250000, contextWindowRatioCap: 0.8, memoryEnabled: false, tameMode: 'off' },
  });
  assert.equal(existsSync(SETTINGS), false);
  assert.deepEqual(await caps(again), [250000, 0.8, false]);
});

const MEMORY_TOOLS = ['trim_expand', 'trim_history_search'];

// Adds the host tool registry to a harness: live tool names, live registrations and reload calls.
function withToolHost(h) {
  const host = { live: new Set<{ names: string[] }>(), hooks: 0, reloads: 0, transforms: 0, gate: null as Promise<void> | null, fail: false };
  h.ctx.tool.transform = async (register) => {
    host.transforms += 1;
    if (host.gate) await host.gate;
    if (host.fail) throw new Error('transform failed');
    const entry = { names: [] as string[] };
    register({ add: (spec) => entry.names.push(spec.name) });
    host.live.add(entry);
    return { dispose: async () => { host.live.delete(entry); } };
  };
  h.ctx.tool.reload = async () => { host.reloads += 1; };
  for (const domain of [h.ctx.tool, h.ctx.session]) {
    const register = domain.hook;
    domain.hook = async (name, fn) => {
      const reg = await register(name, fn);
      host.hooks += 1;
      return { dispose: async () => { host.hooks -= 1; await reg.dispose(); } };
    };
  }
  return Object.assign(host, { tools: () => [...host.live].flatMap((e) => e.names).sort() });
}

async function liveMemory(t, options = {}) {
  rmSync(SETTINGS, { force: true });
  const h = harness({ ...BASE, tui: { enabled: true }, memory: { enabled: false, dbPath: ':memory:' }, ...options });
  const host = withToolHost(h);
  const stop = await setupTrim(h.ctx);
  t.after(async () => { await stop(); rmSync(SETTINGS, { force: true }); });
  const configure = (patch) => h.handlers.configure({ sessionID: 's1', ...patch });
  return { h, host, stop, configure };
}

const memoryState = async (target) => {
  const s = await target.snapshot('s1');
  return [s.engine.memoryEnabled, s.engine.tameMode, s.engine.reloadRequired, s.memory.enabled, s.memory.active, s.memory.tame?.mode ?? null];
};

test('configure hot-starts, hot-swaps and hot-stops memory and TAME without a restart', async (t) => {
  const { h, host, stop, configure } = await liveMemory(t);
  assert.deepEqual(await memoryState(h), [false, 'off', false, false, false, null]);
  assert.deepEqual([host.tools(), host.reloads], [[], 0]);
  const baseHooks = host.hooks;

  let out = await configure({ memoryEnabled: true });
  assert.deepEqual([out.ok, out.reloadRequired, out.settings.memoryEnabled, out.settings.tameMode], [true, false, true, 'off']);
  assert.deepEqual(await memoryState(h), [true, 'off', false, true, true, null]);
  assert.deepEqual([host.tools(), host.reloads], [MEMORY_TOOLS, 1]);

  out = await configure({ tameMode: 'active' });
  assert.deepEqual([out.reloadRequired, out.settings.tameMode], [false, 'active']);
  assert.deepEqual(await memoryState(h), [true, 'active', false, true, true, 'active']);
  assert.equal((await h.snapshot('s1')).memory.tame.enabled, true);
  assert.deepEqual([host.tools(), host.reloads], [MEMORY_TOOLS, 2]);

  const transforms = host.transforms;
  await configure({ shell: false, pruning: false, contextWindowCap: 50000 });
  assert.deepEqual([host.transforms, host.reloads], [transforms, 2], 'unrelated settings never restart memory');

  out = await configure({ memoryEnabled: false });
  assert.deepEqual([out.reloadRequired, out.settings.memoryEnabled], [false, false]);
  assert.deepEqual(await memoryState(h), [false, 'off', false, false, false, null]);
  assert.deepEqual([host.tools(), host.reloads, host.hooks], [[], 3, baseHooks]);

  await configure({ tameMode: 'active' });
  out = await configure({ reset: true });
  assert.deepEqual([out.reloadRequired, out.settings.memoryEnabled], [false, false]);
  assert.deepEqual(await memoryState(h), [false, 'off', false, false, false, null]);
  assert.deepEqual([host.tools(), host.reloads], [[], 5]);

  await configure({ memoryEnabled: true });
  await stop();
  assert.deepEqual([host.tools(), host.hooks], [[], 0]);
});

test('a persisted memory override is live on the next boot', async (t) => {
  rmSync(SETTINGS, { force: true });
  writeFileSync(SETTINGS, JSON.stringify({ memoryEnabled: true }));
  t.after(() => rmSync(SETTINGS, { force: true }));
  const h = harness({ ...BASE, tui: { enabled: true }, memory: { enabled: false, dbPath: ':memory:' } });
  const host = withToolHost(h);
  const stop = await setupTrim(h.ctx);
  t.after(stop);
  assert.deepEqual(await memoryState(h), [true, 'off', false, true, true, null]);
  assert.deepEqual(host.tools(), MEMORY_TOOLS);
});

test('a sibling instance hot-applies memory changes', async (t) => {
  const { configure } = await liveMemory(t);
  const sibling = harness({ ...BASE, tui: { enabled: true }, memory: { enabled: false, dbPath: ':memory:' } });
  const host = withToolHost(sibling);
  const stopSibling = await setupTrim(sibling.ctx);
  t.after(stopSibling);
  await configure({ memoryEnabled: true });
  await tick();
  assert.deepEqual(await memoryState(sibling), [true, 'off', false, true, true, null]);
  assert.deepEqual([host.tools(), host.reloads], [MEMORY_TOOLS, 1]);
  await configure({ memoryEnabled: false });
  await tick();
  assert.deepEqual(await memoryState(sibling), [false, 'off', false, false, false, null]);
  assert.deepEqual([host.tools(), host.reloads], [[], 2]);
});

const memoryBadge = async (target) => {
  const { memory } = await target.snapshot('s1');
  return [memory.enabled, memory.active, memory.error];
};

test('a failed hot start is attempted once and retried only by an explicit memory change', async (t) => {
  const { h, host, configure } = await liveMemory(t);
  const baseHooks = host.hooks;
  host.fail = true;
  await configure({ memoryEnabled: true });
  assert.equal(host.transforms, 1, 'one attempt per configure');
  assert.deepEqual(await memoryBadge(h), [true, false, 'setup-failed']);
  assert.equal(host.hooks, baseHooks);

  await configure({ shell: false });
  await configure({ pruning: false, contextWindowCap: 50000 });
  assert.equal(host.transforms, 1, 'unrelated settings never retry');
  assert.deepEqual(await memoryBadge(h), [true, false, 'setup-failed']);

  await configure({ memoryEnabled: true });
  assert.equal(host.transforms, 2, 'asking again retries once');

  await configure({ memoryEnabled: false });
  assert.deepEqual(await memoryBadge(h), [false, false, null]);
  host.fail = false;
  await configure({ memoryEnabled: true });
  assert.equal(host.transforms, 3);
  assert.deepEqual(await memoryBadge(h), [true, true, null]);
});

test('an explicit retry made while a failing start is in flight still runs', async (t) => {
  const { h, host, configure } = await liveMemory(t);
  let release = () => {};
  host.gate = new Promise<void>((resolve) => { release = resolve; });
  host.fail = true;
  const first = configure({ memoryEnabled: true });
  await tick();
  const retry = configure({ memoryEnabled: true });
  host.gate = null;
  release();
  await first;
  host.fail = false;
  await retry;
  assert.equal(host.transforms, 2);
  assert.deepEqual(await memoryBadge(h), [true, true, null]);
});

test('toggles made while memory is starting settle on the last one with no leaked handles', async (t) => {
  const { h, host, stop, configure } = await liveMemory(t);
  const baseHooks = host.hooks;
  await configure({ memoryEnabled: true });
  const hooksWithMemory = host.hooks;
  await configure({ memoryEnabled: false });

  let release = () => {};
  host.gate = new Promise<void>((resolve) => { release = resolve; });
  const first = configure({ tameMode: 'active' });
  await tick();
  const second = configure({ memoryEnabled: false });
  const third = configure({ memoryEnabled: true });
  host.gate = null;
  release();
  await Promise.all([first, second, third]);
  assert.deepEqual(await memoryState(h), [true, 'off', false, true, true, null]);
  assert.deepEqual([host.tools(), host.live.size], [MEMORY_TOOLS, 1]);
  assert.equal(host.hooks, hooksWithMemory);
  assert.ok(hooksWithMemory > baseHooks);
  await stop();
  assert.deepEqual([host.tools(), host.hooks], [[], 0]);
});

test('disposal during an in-flight memory start disposes everything', async (t) => {
  const { host, stop, configure } = await liveMemory(t);
  let release = () => {};
  host.gate = new Promise<void>((resolve) => { release = resolve; });
  const pending = configure({ memoryEnabled: true });
  await tick();
  let stopped = false;
  const stopping = stop().then(() => { stopped = true; });
  await tick();
  assert.equal(stopped, false, 'stop waits for the in-flight start');
  release();
  await Promise.all([pending, stopping]);
  assert.deepEqual([host.tools(), host.hooks, host.reloads], [[], 0, 0]);
});

test('configure emits changed and rejects invalid input without applying or persisting', async (t) => {
  const { h, stop, configure } = await live(t);
  await configure({ shell: false });
  await tick();
  assert.ok(h.log.emitted.some(([name, p]) => name === 'changed' && p.sessionID === 's1'));
  const saved = readFileSync(SETTINGS, 'utf8');
  for (const bad of [undefined, null, {}, { sessionID: '' }, { sessionID: 'x'.repeat(513) }, { sessionID: 's1', nope: true }, { sessionID: 's1', shell: 'on' }, { sessionID: 's1', reset: 'yes' }, { sessionID: 's1', contextWindowCap: 5 }]) {
    const out = await h.handlers.configure(bad);
    assert.deepEqual([out.ok, out.persisted, out.hasOverrides, out.settings.shell], [false, false, true, false], JSON.stringify(bad));
  }
  assert.equal(readFileSync(SETTINGS, 'utf8'), saved);
  await stop();
  assert.equal((await configure({ shell: true })).ok, false);
  assert.equal(readFileSync(SETTINGS, 'utf8'), saved);
});

test('configure keeps the previous settings when persistence fails', async (t) => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  h.ctx.settingsPath = SETTINGS_DIR; // a directory can never be replaced by the settings file
  const stop = await setupTrim(h.ctx);
  t.after(stop);
  const out = await h.handlers.configure({ sessionID: 's1', shell: false });
  assert.deepEqual([out.ok, out.persisted, out.hasOverrides, out.settings.shell], [false, false, false, true]);
  assert.equal(await compresses(h, 'a'), true);
});

test('persisted overrides are ignored when tui is disabled', async (t) => {
  writeFileSync(SETTINGS, JSON.stringify({ shell: false, toolFiltering: false, pruning: false }));
  t.after(() => rmSync(SETTINGS, { force: true }));
  const h = harness({ ...BASE, tui: { enabled: false } });
  const stop = await setupTrim(h.ctx);
  t.after(stop);
  assert.equal(await compresses(h, 'a'), true);
  assert.equal(await prunes(h, 'a'), true);
});

test('instances sharing one settings file merge changes and apply them live', async (t) => {
  const { h: a, configure: configureA } = await live(t);
  const b = harness({ ...BASE, tui: { enabled: true } });
  const stopB = await setupTrim(b.ctx);
  t.after(stopB);
  const onDisk = () => JSON.parse(readFileSync(SETTINGS, 'utf8'));
  const engines = async () => Promise.all([a, b].map(async (h) => {
    const { shell, toolFiltering, pruning, hasOverrides } = (await h.snapshot('s1')).engine;
    return { shell, toolFiltering, pruning, hasOverrides };
  }));

  await configureA({ shell: false });
  await b.handlers.configure({ sessionID: 's1', pruning: false });
  assert.deepEqual(onDisk(), { shell: false, pruning: false });
  const both = { shell: false, toolFiltering: true, pruning: false, hasOverrides: true };
  assert.deepEqual(await engines(), [both, both]);
  for (const h of [a, b]) {
    assert.equal(await compresses(h, 'off'), false);
    assert.equal(await prunes(h, 'off'), false);
  }

  await configureA({ reset: true });
  await b.handlers.configure({ sessionID: 's1', toolFiltering: false });
  assert.deepEqual(onDisk(), { toolFiltering: false });
  const after = { shell: true, toolFiltering: false, pruning: true, hasOverrides: true };
  assert.deepEqual(await engines(), [after, after]);
  for (const h of [a, b]) {
    assert.equal(await compresses(h, 'on'), true);
    assert.equal(await prunes(h, 'on'), true);
  }
});

test('an instance that gets pruning turned on by a sibling registers its own fork hook', async (t) => {
  const { configure } = await live(t);
  const b = harness({ ...BASE, tui: { enabled: true }, pruning: false });
  const stopB = await setupTrim(b.ctx);
  t.after(stopB);
  assert.equal(b.log.hooks.includes('session:fork'), false);
  await configure({ pruning: true });
  await tick();
  assert.equal(b.log.hooks.filter((x) => x === 'session:fork').length, 1);
});

test('a shell command finishing while compression is off leaves no phantom running entry', async (t) => {
  rmSync(SETTINGS, { force: true });
  const h = harness({ ...BASE, tui: { enabled: true }, shell: true, shellObserver: true });
  const toolHooks: Record<string, any> = {};
  const register = h.ctx.tool.hook;
  h.ctx.tool.hook = async (name, fn) => { toolHooks[name] = fn; return register(name, fn); };
  const stop = await setupTrim(h.ctx);
  t.after(async () => { await stop(); rmSync(SETTINGS, { force: true }); });
  const call = { ...shellEvent('ok'), id: 'call-1' };
  toolHooks['execute.before'](call);
  assert.equal((await h.snapshot('s1')).shell.active, 1);
  await h.handlers.configure({ sessionID: 's1', shell: false, toolFiltering: false });
  toolHooks['execute.after'](call);
  await h.handlers.configure({ sessionID: 's1', shell: true });
  assert.equal((await h.snapshot('s1')).shell.active ?? 0, 0);
});

test('a fork hook that resolves after disposal is disposed and inert', async (t) => {
  const { h, stop, configure } = await live(t, { pruning: false });
  const register = h.ctx.session.hook;
  let forkCallback: any;
  let release: (value: unknown) => void = () => {};
  let lateDisposals = 0;
  h.ctx.session.hook = (name, fn) => {
    if (name !== 'fork') return register(name, fn);
    forkCallback = fn;
    return new Promise((resolve) => { release = resolve; });
  };
  const pending = configure({ pruning: true });
  await tick();
  await stop();
  release({ dispose: async () => { lateDisposals += 1; } });
  await pending;
  assert.equal(lateDisposals, 1);
  let read = false;
  forkCallback({ get sessionID() { read = true; return 's1'; } });
  assert.equal(read, false, 'a disposed instance ignores fork events');
});

test('child sessions are measured against the uncapped model window unless pruneSubagents is always', async (t) => {
  rmSync(SETTINGS, { force: true });
  for (const [pruning, pruneSubagents, usable] of [[true, 'emergency', 991808], [true, 'never', 991808], [false, 'emergency', 991808], [true, 'always', 250000]]) {
    const h = harness({ ...BASE, tui: { enabled: true }, pruning, pruneSubagents, maxTokens: '250k' });
    h.ctx.session.get = async ({ sessionID }) => ({ id: sessionID, parentID: 'root' });
    const stop = await setupTrim(h.ctx);
    t.after(stop);
    const event = ctxEvent([{ role: 'user', content: 'hi' }], 'child');
    event.model.limit = { context: 1_000_000, output: 4000 };
    await h.contextCb(event);
    const { context } = await h.snapshot('child');
    assert.deepEqual([context.limitTokens, context.usableTokens], [1_000_000, usable], `${pruning} ${pruneSubagents}`);
  }
});

test('RPC snapshot handler tolerates bad input', async () => {
  const h = harness({ ...BASE, tui: { enabled: true } });
  const stop = await setupTrim(h.ctx);
  for (const bad of [undefined, null, {}, { sessionID: 5 }]) {
    const out = await h.handlers.snapshot(bad);
    assert.equal(out.sessionID, null);
    assert.equal(out.revision, 0);
  }
  await stop();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverModelLimits, estimateRequest, estimateTokens, recordPrunedMsgChars, resolveModelCacheEconomics } from '../src/pressure.ts';
import { ContextCache, evaluateCacheBreakEven } from '../src/cache.ts';
import { pruneContext } from '../src/prune.ts';
import { parseOptions } from '../src/config.ts';
import { setupTrim } from '../src/plugin.ts';

function makeTail(count: number, startId: number = 100): any[] {
  const out: any[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      id: `tail-${startId + i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `recent turn ${i}` }],
    });
  }
  return out;
}

test('P1/P2: estimateTokens and estimateRequest use calibrated charsPerToken for both byte estimate and reclaimedTokens', () => {
  const opts = parseOptions({ contextWindowCap: 0, outputReserveTokens: 1024 });
  const limits = new Map([['p/m', { context: 101_024, output: 1024 }]]);
  const text = 'a'.repeat(30_000);

  // Uncalibrated default remains bytes/3 + 4
  assert.equal(estimateTokens(text), 10_004);
  // Calibrated dense tokenizer (2.0 chars/tok) -> 15_004 tokens
  assert.equal(estimateTokens(text, 2.0), 15_004);
  // Calibrated prose tokenizer (4.5 chars/tok) -> 6_671 tokens
  assert.equal(estimateTokens(text, 4.5), Math.ceil(30_000 / 4.5) + 4);

  // Post-prune reclaimedTokens must use calibrated charsPerToken instead of hardcoded / 3
  const msg0: any = { id: 'm0', role: 'tool', content: [{ type: 'text', text: '[pruned]' }] };
  const msg1: any = { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'done' }] };
  recordPrunedMsgChars(msg0, 60_000); // 60k chars newly pruned before a1

  const ev = { sessionID: 's1', model: { providerID: 'p', id: 'm' }, system: [], messages: [msg0, msg1], tools: {} };
  const uncal = estimateRequest(ev, limits, opts, { tokens: new Map([['a1', 105_000]]), baselineChars: 0 });
  // Hardcoded / 3 reclaims 20_000 -> 85_000
  assert.equal(uncal.effectiveTokens, 85_000);

  const calDense = estimateRequest(ev, limits, opts, { tokens: new Map([['a1', 105_000]]), baselineChars: 0, charsPerToken: 2.0 });
  // Calibrated 2.0 chars/tok reclaims 30_000 -> 75_000 (not 85_000!)
  assert.equal(calDense.effectiveTokens, 75_000);
  assert.equal(calDense.ratio, 0.75);

  // Embedded reported tokens on prose session (4.5 chars/tok) must not be overridden by inflated uncalibrated bytes/3
  const proseMsg: any = {
    id: 'a-prose',
    role: 'assistant',
    tokens: { input: 24_000, output: 1_000, cache: { read: 0, write: 0 } },
    content: [{ type: 'text', text: 'word '.repeat(22_000) }], // 110_000 chars: bytes/3 = 36.7k, calibrated 4.5 = 24.4k
  };
  const proseEv = { sessionID: 's2', model: { providerID: 'p', id: 'm' }, system: [], messages: [proseMsg], tools: {} };
  const proseCal = estimateRequest(proseEv, limits, opts, { tokens: new Map(), charsPerToken: 4.5 });
  assert.ok(proseCal.effectiveTokens <= 26_000, `expected calibrated prose tokens <= 26k, got ${proseCal.effectiveTokens}`);
});

test('P1/P2: session EWMA calibration prevents unnecessary autoCompact after dense-code pruning (works even with tui.enabled=false)', async () => {
  let contextHook: any;
  const compactCalls: any[] = [];
  const queue: any[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  const emit = (ev: any) => { queue.push(ev); const w = wake; wake = null; w?.(); };

  const ctx: any = {
    location: { directory: '/tmp/trim-p1-ewma' },
    options: {
      tui: { enabled: false }, // Must calibrate even without TUI stats!
      autoCompact: true,
      maxTokens: '100k',
      contextWindowCap: 0,
      protectRecentMessages: 4,
      protectRecentTokens: 1024,
      keepRecentToolResults: 1,
      pruneMinResultChars: 500,
    },
    model: { list: async () => [{ providerID: 'p', id: 'dense', limit: { context: 1_000_000, output: 8192 } }] },
    tool: { hook: async () => ({ dispose() {} }) },
    session: {
      hook: async (name: string, cb: any) => { if (name === 'context') contextHook = cb; return { dispose() {} }; },
      get: async ({ sessionID }: any) => ({ id: sessionID, parentID: null }),
      compact: async (arg: any) => { compactCalls.push(arg); },
    },
    event: {
      subscribe: async () => ({
        async *[Symbol.asyncIterator]() {
          while (!closed || queue.length > 0) {
            if (queue.length === 0) await new Promise<void>((r) => { wake = r; });
            while (queue.length > 0) yield queue.shift();
          }
        },
      }),
    },
  };

  const stop = await setupTrim(ctx);
  await new Promise((r) => setTimeout(r, 15));

  // Turn 1 (calibration turn): 60_000 chars reported as 30_000 tokens -> exact 2.0 chars/tok density
  emit({
    type: 'session.step.ended',
    data: { sessionID: 's-dense', assistantMessageID: 'a1', tokens: { input: 30_000, cache: { read: 0, write: 0 } } },
  });
  await new Promise((r) => setTimeout(r, 15));
  await contextHook({
    sessionID: 's-dense',
    model: { providerID: 'p', id: 'dense' },
    system: [],
    messages: [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'x'.repeat(60_000) }] },
      { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
      ...makeTail(4, 1),
    ],
    tools: {},
  });

  // Turn 2: Real context grows to 118_000 tokens (118% of 100k cap), including a 60_000-char old tool result.
  // At calibrated 2.0 chars/tok, pruning ~60k chars reclaims ~30_000 tokens -> post-prune ~88k (< 100k) -> MUST NOT autoCompact!
  // With old hardcoded / 3, pruning 60k chars only credited ~20_000 tokens -> post-prune ~98k..101k -> triggered false autoCompact!
  // Make reported = 123_000:
  //   - Hardcoded / 3: 123_000 - floor(59_900 / 3) = 103_034 >= 100_000 -> FALSE autoCompact!
  //   - Calibrated 2.0: 123_000 - floor(59_900 / 2.0) = 93_050 < 100_000 -> NO autoCompact!
  emit({
    type: 'session.step.ended',
    data: { sessionID: 's-dense', assistantMessageID: 'a2', tokens: { input: 123_000, cache: { read: 0, write: 0 } } },
  });
  await new Promise((r) => setTimeout(r, 15));

  const bigToolOut = 'dense_json_token_payload_line\n'.repeat(2_000); // 60_000 chars
  const turn2Msgs: any[] = [
    { id: 'u1', role: 'user', content: [{ type: 'text', text: 'analyze logs' }] },
    { id: 'tc1', role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'shell', input: { command: 'ls -la' } }] },
    { id: 'tr1', role: 'tool', content: [{ type: 'tool-result', id: 'c1', name: 'shell', result: { type: 'text', value: bigToolOut } }] },
    { id: 'tc2', role: 'assistant', content: [{ type: 'tool-call', id: 'c2', name: 'shell', input: { command: 'ls -la' } }] },
    { id: 'tr2', role: 'tool', content: [{ type: 'tool-result', id: 'c2', name: 'shell', result: { type: 'text', value: 'recent_file_entry.ts\n'.repeat(50) } }] },
    { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'analysis summary '.repeat(1200) }] }, // ~20.4k chars > 6% usableTokens tail guard
    ...makeTail(4, 10),
  ];
  await contextHook({
    sessionID: 's-dense',
    model: { providerID: 'p', id: 'dense' },
    system: [],
    messages: turn2Msgs,
    tools: {},
  });
  await new Promise((r) => setTimeout(r, 20));

  closed = true;
  const w = wake; wake = null; w?.();
  await stop();

  assert.notEqual(turn2Msgs[2].content[0].result.value, bigToolOut, 'old oversized tool result tr1 must be pruned');
  assert.equal(compactCalls.length, 0, 'calibrated dense-code post-prune tokens (~93k < 100k) must NOT trigger unnecessary autoCompact');

  // Control session (no prior calibration -> fallback / 3) with identical Turn 2 triggers autoCompact (123k - 20k = 103k >= 100k)
  closed = false;
  const stop2 = await setupTrim(ctx);
  await new Promise((r) => setTimeout(r, 15));
  emit({
    type: 'session.step.ended',
    data: { sessionID: 's-uncal', assistantMessageID: 'a2', tokens: { input: 123_000, cache: { read: 0, write: 0 } } },
  });
  await new Promise((r) => setTimeout(r, 15));
  const uncalMsgs: any[] = [
    { id: 'u1', role: 'user', content: [{ type: 'text', text: 'analyze logs' }] },
    { id: 'tc1', role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'shell', input: { command: 'ls -la' } }] },
    { id: 'tr1', role: 'tool', content: [{ type: 'tool-result', id: 'c1', name: 'shell', result: { type: 'text', value: bigToolOut } }] },
    { id: 'tc2', role: 'assistant', content: [{ type: 'tool-call', id: 'c2', name: 'shell', input: { command: 'ls -la' } }] },
    { id: 'tr2', role: 'tool', content: [{ type: 'tool-result', id: 'c2', name: 'shell', result: { type: 'text', value: 'recent_file_entry.ts\n'.repeat(50) } }] },
    { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'analysis summary '.repeat(1200) }] },
    ...makeTail(4, 20),
  ];
  await contextHook({
    sessionID: 's-uncal',
    model: { providerID: 'p', id: 'dense' },
    system: [],
    messages: uncalMsgs,
    tools: {},
  });
  await new Promise((r) => setTimeout(r, 20));
  closed = true;
  const w2 = wake; wake = null; w2?.();
  await stop2();
  assert.notEqual(uncalMsgs[2].content[0].result.value, bigToolOut, 'control session also prunes tr1');
  assert.equal(compactCalls.length, 1, 'uncalibrated fallback (/ 3) leaves 103k >= 100k and compacts, proving EWMA calibration prevented the false compaction');
});

test('P2b: discoverModelLimits + resolveModelCacheEconomics derive break-even writeOverheadRatio from OpenCode V2 Model.Info.cost tiers', async () => {
  const ctx = {
    model: {
      list: async () => [
        {
          providerID: 'prov-a',
          id: 'flat',
          limit: { context: 200_000, output: 8192 },
          cost: [{ input: 2.0, output: 8.0, cache: { read: 2.0, write: 0 } }],
        },
        {
          providerID: 'prov-b',
          id: 'half-off',
          limit: { context: 200_000, output: 8192 },
          cost: [{ input: 2.5, output: 10.0, cache: { read: 1.25, write: 0 } }],
        },
        {
          providerID: 'prov-c',
          id: 'tiered',
          limit: { context: 1_000_000, output: 16384 },
          cost: [
            { input: 3.0, output: 15.0, cache: { read: 0.3, write: 3.75 } },
            { tier: { type: 'context', size: 200_000 }, input: 6.0, output: 22.5, cache: { read: 0.6, write: 12.0 } },
          ],
        },
      ],
    },
  };

  const limits = await discoverModelLimits(ctx);

  const flat = resolveModelCacheEconomics({ model: { providerID: 'prov-a', id: 'flat' } }, limits, 50_000);
  assert.equal(flat.source, 'model-catalog');
  assert.equal(flat.writeOverheadRatio, 0, 'no-discount flat model has zero warm-cache bust penalty');

  const halfOff = resolveModelCacheEconomics({ model: { providerID: 'prov-b', id: 'half-off' } }, limits, 50_000);
  assert.equal(halfOff.source, 'model-catalog');
  assert.ok(halfOff.writeOverheadRatio > 0.08 && halfOff.writeOverheadRatio < 0.14, `50%-discount/0-write-surcharge should be ~0.11, got ${halfOff.writeOverheadRatio}`);

  const baseTier = resolveModelCacheEconomics({ model: { providerID: 'prov-c', id: 'tiered' } }, limits, 100_000);
  assert.equal(baseTier.source, 'model-catalog');
  assert.ok(Math.abs(baseTier.writeOverheadRatio - 0.25) < 0.01, `1.25x-write/0.1x-read base tier should anchor at 0.25, got ${baseTier.writeOverheadRatio}`);

  const highTier = resolveModelCacheEconomics({ model: { providerID: 'prov-c', id: 'tiered' } }, limits, 250_000);
  assert.ok(highTier.writeOverheadRatio > 0.35 && highTier.writeOverheadRatio < 0.48, `2.0x-write extended tier should raise penalty to ~0.41, got ${highTier.writeOverheadRatio}`);

  const missing = resolveModelCacheEconomics({ model: { providerID: 'unknown', id: 'x' } }, limits, 50_000);
  assert.equal(missing.source, 'default');
  assert.equal(missing.writeOverheadRatio, 0.25);

  // Break-even outcome differs genuinely between half-off (~0.11) and 2x-write (~0.41)
  const saved = 25_000;
  const remaining = 600_000;
  assert.equal(evaluateCacheBreakEven({ savedChars: saved, remainingChars: remaining, isColdCache: false, isCritical: false, writeOverheadRatio: halfOff.writeOverheadRatio }).allow, true);
  assert.equal(evaluateCacheBreakEven({ savedChars: saved, remainingChars: remaining, isColdCache: false, isCritical: false, writeOverheadRatio: highTier.writeOverheadRatio }).allow, false);

  // estimateRequest propagates cacheWriteOverheadRatio and pruneContext honors it on warm caches
  const opts = parseOptions({ contextWindowCap: 0, protectRecentMessages: 4, protectRecentTokens: 1024, keepRecentToolResults: 1, pruneMinResultChars: 500, cacheMinSavingsChars: 6000 });
  const makeWarmEv = (providerID: string, id: string) => ({
    sessionID: `s-${providerID}`,
    model: { providerID, id },
    system: [{ type: 'text', text: 's'.repeat(600_000) }],
    messages: [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'check' }] },
      { id: 'tc1', role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'shell', input: { command: 'ls -la' } }] },
      { id: 'tr1', role: 'tool', content: [{ type: 'tool-result', id: 'c1', name: 'shell', result: { type: 'text', value: 'entry_line_payload\n'.repeat(1400) } }] }, // ~26.6k chars
      { id: 'tc2', role: 'assistant', content: [{ type: 'tool-call', id: 'c2', name: 'shell', input: { command: 'ls -la' } }] },
      { id: 'tr2', role: 'tool', content: [{ type: 'tool-result', id: 'c2', name: 'shell', result: { type: 'text', value: 'recent_entry\n'.repeat(80) } }] },
      { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'recent '.repeat(6000) }] },
      ...makeTail(4, 30),
    ],
    tools: {},
  });

  const evCheap = makeWarmEv('prov-b', 'half-off');
  const pCheap = estimateRequest(evCheap, limits, opts);
  assert.equal(pCheap.cacheWriteOverheadRatio, halfOff.writeOverheadRatio);
  const resCheap = pruneContext(evCheap, opts, { pressure: { ...pCheap, ratio: 0.88, usableTokens: 200_000 }, allowNewDrops: true, coldCache: false, warmCache: true, plannedDrops: new Set() });
  assert.equal(resCheap.pruned, 1, 'lower-penalty model allows 26.6k warm-cache prune on 600k context');

  const evExpensive = makeWarmEv('prov-c', 'tiered');
  const pExpensive = estimateRequest(evExpensive, limits, opts);
  assert.ok(typeof pExpensive.cacheWriteOverheadRatio === 'number' && pExpensive.cacheWriteOverheadRatio >= 0.25);
  const resExpensive = pruneContext(evExpensive, opts, { pressure: { ...pExpensive, ratio: 0.88, usableTokens: 200_000 }, allowNewDrops: true, coldCache: false, warmCache: true, plannedDrops: new Set() });
  assert.equal(resExpensive.warmCacheDeferred, true, 'higher-penalty model defers 26.6k warm-cache prune on 600k context');
});

test('P2b: ContextCache adapts effective TTL downward on verified shorter cache expiry and upward on verified longer warm hits', () => {
  const opts = parseOptions({ cacheTtlMs: 300_000 });
  const cache = new ContextCache();
  const baseEv = (sid: string) => ({
    sessionID: sid,
    model: { providerID: 'p', id: 'm' },
    messages: [{ id: 'm1', role: 'user', content: 'hi' }],
    tools: {},
    system: [],
  });

  // 1. Shorter provider TTL (~2 min): Turn 1 at t0, Turn 2 at t0+120s without bust -> provider reports cacheRead=0 -> learns ~120s TTL
  const t0 = 1_700_000_000_000;
  const g1 = cache.begin(baseEv('s-short'), opts, { ratio: 0.5 }, 'context', t0);
  g1.finish([]);
  cache.observeCacheRead('s-short', 40_000); // Turn 1 hit

  // Turn 2 after 120s idle (below 300s default): no new drops / no bust
  const g2 = cache.begin(baseEv('s-short'), opts, { ratio: 0.5 }, 'context', t0 + 120_000);
  assert.equal(g2.coldCache, false);
  g2.finish([]);
  // Provider reports cacheRead=0 for Turn 2 -> cache actually expired within 120s!
  cache.observeCacheRead('s-short', 0);

  // Turn 3 quick turn (10s later): missCold fires because previous read was 0
  const g3 = cache.begin(baseEv('s-short'), opts, { ratio: 0.5 }, 'context', t0 + 130_000);
  assert.equal(g3.coldCache, true);
  g3.finish([]);
  cache.observeCacheRead('s-short', 45_000); // warm again

  // Turn 4 after 125s idle (still well below 300s default, but >= learned 120s TTL!): must proactively open coldCache!
  const g4 = cache.begin(baseEv('s-short'), opts, { ratio: 0.5 }, 'context', t0 + 255_000);
  assert.equal(g4.coldCache, true, 'must adapt effective TTL downward to ~120s after verified shorter expiry');
  g4.finish([]);

  // 2. Longer provider TTL (~1h): Turn 1 at t0, Turn 2 after 400s (> 300s default) with no bust -> provider reports cacheRead=50k -> learns >= 400s TTL
  const l1 = cache.begin(baseEv('s-long'), opts, { ratio: 0.5 }, 'context', t0);
  l1.finish([]);
  cache.observeCacheRead('s-long', 50_000);

  const l2 = cache.begin(baseEv('s-long'), opts, { ratio: 0.5 }, 'context', t0 + 400_000);
  l2.finish([]); // no new drops (did not bust)
  cache.observeCacheRead('s-long', 50_000); // provider actually kept cache warm at 400s!

  // Turn 3 after 350s idle (> 300s default, < learned 400s+ TTL): must treat as warm instead of falsely assuming cold!
  const l3 = cache.begin(baseEv('s-long'), opts, { ratio: 0.5 }, 'context', t0 + 750_000);
  assert.equal(l3.coldCache, false, 'must adapt effective TTL upward after verified warm hit past default 5m');
  assert.equal(l3.warmCache, true);
  l3.finish([]);

  // 3. Explicit cacheTtlMs: 0 stays disabled
  const disabledOpts = parseOptions({ cacheTtlMs: 0 });
  const d1 = cache.begin(baseEv('s-off'), disabledOpts, { ratio: 0.5 }, 'context', t0);
  d1.finish([]);
  cache.observeCacheRead('s-off', 40_000);
  const d2 = cache.begin(baseEv('s-off'), disabledOpts, { ratio: 0.5 }, 'context', t0 + 120_000);
  d2.finish([]);
  cache.observeCacheRead('s-off', 0);
  const d3 = cache.begin(baseEv('s-off'), disabledOpts, { ratio: 0.5 }, 'context', t0 + 130_000);
  d3.finish([]);
  cache.observeCacheRead('s-off', 40_000);
  const d4 = cache.begin(baseEv('s-off'), disabledOpts, { ratio: 0.5 }, 'context', t0 + 500_000);
  assert.equal(d4.coldCache, false, 'cacheTtlMs: 0 must stay disabled');
});

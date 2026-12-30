import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOptions } from '../src/config.ts';
import { ContextCache } from '../src/cache.ts';
import { pruneContext, effectiveToolCharBudget, scorePruningRelevance } from '../src/prune.ts';
import { setupTrim } from '../src/plugin.ts';

function readPair(i: number, filePath: string, text: string, startLine = 1, endLine = 100) {
  return [
    {
      id: `mc-${i}`,
      role: 'assistant',
      content: [{ type: 'tool-call', id: `c-${i}`, name: 'read', input: { filePath, startLine, endLine } }],
    },
    {
      id: `mr-${i}`,
      role: 'tool',
      content: [{ type: 'tool-result', id: `c-${i}`, name: 'read', result: { type: 'text', value: text } }],
    },
  ];
}

function grepPair(i: number, pattern: string, text: string) {
  return [
    {
      id: `mc-g-${i}`,
      role: 'assistant',
      content: [{ type: 'tool-call', id: `cg-${i}`, name: 'grep', input: { pattern } }],
    },
    {
      id: `mr-g-${i}`,
      role: 'tool',
      content: [{ type: 'tool-result', id: `cg-${i}`, name: 'grep', result: { type: 'text', value: text } }],
    },
  ];
}

function tailMsgs(n = 6, text = 'continue working on current step') {
  const out: any[] = [];
  for (let i = 0; i < n; i++) {
    out.push({ id: `tail-${i}`, role: i % 2 === 0 ? 'user' : 'assistant', content: [{ type: 'text', text: `${text} ${i}` }] });
  }
  return out;
}

test('live tool-char accounting: already-pruned drops do not re-trigger dueToSize warm cache busts on small additions', () => {
  // Pressure unavailable -> pruneAfterToolChars fallback applies (budget = 20_000, trigger > 25_000, target = 16_000)
  const opts = parseOptions({
    protectRecentMessages: 4,
    protectRecentTokens: 1024,
    keepRecentToolResults: 2,
    pruneAfterToolChars: 20_000,
    pruneMinResultChars: 500,
    prunePreviewLines: 0,
    cacheMinSavingsChars: 2_000,
  });
  const cache = new ContextCache();
  const baseMsgs: any[] = [];
  for (let i = 0; i < 6; i++) {
    baseMsgs.push(...readPair(i, `src/mod${i}.ts`, `// mod${i}\n` + 'a'.repeat(5_000)));
  }
  baseMsgs.push(...tailMsgs(4));

  // Turn 1 (first request): 30,000 live chars > 25,000 -> prunes down to <= 16,000 live chars
  const ev1 = { sessionID: 's-live', model: { providerID: 'p', id: 'm' }, tools: {}, system: [], messages: structuredClone(baseMsgs) };
  const g1 = cache.begin(ev1, opts, undefined, 'context', 1_000);
  const r1 = pruneContext(ev1, opts, { ...g1 });
  g1.finish(r1.plannedIds, { deferred: r1.warmCacheDeferred, removedChars: r1.removedChars });
  assert.ok(r1.pruned >= 2, `Turn 1 should prune over-budget history, got ${r1.pruned}`);

  // Turn 2 (warm cache): append ONE small 4,000-char read -> live chars are still well below 25,000!
  // Before fix: raw toolChars was 34,000 >= sizeMark(30,000) + 5,000 (or on Turn 3 38,000 >= 35,000) -> spurious warm bust!
  cache.observeCacheRead('s-live', 12_000);
  const msgs2 = [...baseMsgs.slice(0, -4), ...readPair(6, 'src/small1.ts', 'b'.repeat(4_000)), ...readPair(7, 'src/small2.ts', 'c'.repeat(4_000)), ...tailMsgs(4)];
  const ev2 = { sessionID: 's-live', model: { providerID: 'p', id: 'm' }, tools: {}, system: [], messages: structuredClone(msgs2) };
  const g2 = cache.begin(ev2, opts, undefined, 'context', 6_000);
  const r2 = pruneContext(ev2, opts, { ...g2 });
  g2.finish(r2.plannedIds, { deferred: r2.warmCacheDeferred, removedChars: r2.removedChars });

  // Already-pruned drops replay, but NO new warm-cache bust should happen because live tool chars <= 25,000
  const newDropsOnTurn2 = r2.plannedIds.filter((id) => !r1.plannedIds.includes(id));
  assert.equal(g2.allowNewDrops, false, 'live tool chars after subtracting pruned drops must not re-admit dueToSize');
  assert.equal(newDropsOnTurn2.length, 0, `must not bust warm cache with new drops when live tool chars are within budget, got ${newDropsOnTurn2.length}`);
});

test('pressure-aware dueToSize: known low-pressure 400k session does not early-prune reads at 15%-40% usage', () => {
  const opts = parseOptions({
    maxTokens: '400k',
    protectRecentMessages: 4,
    protectRecentTokens: 1024,
    keepRecentToolResults: 4,
    pruneAfterToolChars: 75_000,
    pruneMinResultChars: 500,
    prunePreviewLines: 0,
  });
  const pressure = {
    ratio: 0.20, // 80k / 400k = 20% (well below 65% pressureStartRatio)
    usableTokens: 400_000,
    reportedTokens: 80_000,
    estimatedChars: 240_000,
  };
  assert.ok(
    effectiveToolCharBudget(opts, pressure) > 300_000,
    `effectiveToolCharBudget should scale with known 400k window, got ${effectiveToolCharBudget(opts, pressure)}`,
  );
  assert.equal(
    effectiveToolCharBudget(opts, undefined),
    75_000,
    'without model pressure, effectiveToolCharBudget must fall back to pruneAfterToolChars',
  );

  // Build 120,000 chars of unique reads (exceeds raw 75k*1.25=93.75k, but only 20% of 400k window)
  const msgs: any[] = [];
  for (let i = 0; i < 12; i++) {
    msgs.push(...readPair(i, `src/file${i}.ts`, `// file ${i}\n` + 'x'.repeat(10_000)));
  }
  msgs.push(...tailMsgs(4));
  const ev = { sessionID: 's-lowp', model: { providerID: 'p', id: 'm' }, tools: {}, system: [], messages: msgs };
  const cache = new ContextCache();
  const gate = cache.begin(ev, opts, pressure, 'context', 1_000);
  const res = pruneContext(ev, opts, { pressure, ...gate });
  assert.equal(res.pruned, 0, `must not early-prune reads at 20% of 400k window, pruned=${res.pruned}`);
  assert.equal(res.reason, 'below-pressure');
});

test('subagent/worker isolation: pruneSubagents defaults to emergency, skips normal pruning, keeps shell compression, and respects never', async () => {
  assert.equal(parseOptions().pruneSubagents, 'emergency');
  assert.equal(parseOptions({ pruneSubagents: 'never' }).pruneSubagents, 'never');
  assert.equal(parseOptions({ pruneSubagents: 'always' }).pruneSubagents, 'always');
  assert.throws(() => parseOptions({ pruneSubagents: 'invalid' as any }), /pruneSubagents/);

  const runWorkerScenario = async (mode: 'emergency' | 'never', workerTokens: number) => {
    let contextCb: any;
    let afterCb: any;
    const ctx = {
      options: {
        maxTokens: '250k',
        pruneSubagents: mode,
        protectRecentMessages: 4,
        protectRecentTokens: 1024,
        keepRecentToolResults: 1,
        pruneAfterToolChars: 10_000,
        pruneMinResultChars: 200,
        prunePreviewLines: 0,
        minOutputChars: 200,
        tui: { enabled: false },
        memory: { enabled: false },
      },
      model: { list: async () => ({ data: [{ providerID: 'p', id: 'm', limit: { context: 1_000_000, output: 16_000 } }] }) },
      tool: { hook: async (name: string, fn: any) => { if (name === 'execute.after') afterCb = fn; return { dispose: async () => {} }; } },
      session: {
        hook: async (name: string, fn: any) => { if (name === 'context') contextCb = fn; return { dispose: async () => {} }; },
        get: async ({ sessionID }: any) => ({ id: sessionID, parentID: 'ses_root_parent' }),
        context: async () => [{ id: 'm-end', type: 'assistant', tokens: { input: 2_000, output: 100, reasoning: 0, cache: { read: workerTokens - 2_000, write: 0 } } }],
      },
    };
    const stop = await setupTrim(ctx);

    // 1. Shell compression in tool.execute.after MUST still work on worker sessions!
    const noisy = Array.from({ length: 80 }, (_, i) => `npm notice package-${i} downloading`).join('\n') + '\nadded 80 packages in 3s\n';
    const toolEv: any = {
      status: 'completed',
      sessionID: 'ses_worker_1',
      tool: 'shell',
      input: { command: 'npm install' },
      result: { content: noisy, metadata: { exitCode: 0 } },
    };
    await afterCb(toolEv);
    const compressedLen = toolEv.result.content.length;

    // 2. Context pruning in session.context
    const msgs: any[] = [];
    // Enough history to reach past the 48k-token recent tail that a 1M window protects.
    for (let i = 0; i < 20; i++) {
      msgs.push(...readPair(i, `src/w${i}.ts`, `// worker file ${i}\n` + 'z'.repeat(12_000)));
    }
    msgs.push(...tailMsgs(4));
    msgs.push({ id: 'm-end', role: 'assistant', content: [{ type: 'text', text: 'done' }] });
    await contextCb({ sessionID: 'ses_worker_1', model: { providerID: 'p', id: 'm' }, tools: {}, system: [], messages: msgs });
    await stop();
    const prunedCount = msgs
      .filter((m) => m.role === 'tool')
      .filter((m) => String(m.content[0]?.result?.value ?? '').includes('[opencode-trim:')).length;
    return { compressedLen, rawLen: noisy.length, prunedCount };
  };

  // Worker at 96% of the main-session cap (240k / 250k) is only 24% of its real 1M window
  const rNormal = await runWorkerScenario('emergency', 240_000);
  assert.ok(rNormal.compressedLen < rNormal.rawLen, 'shell compression must remain active for worker sessions');
  assert.equal(rNormal.prunedCount, 0, 'the main-session cap must not trigger the worker safety valve');

  // Worker at >= 94% of the real usable window: emergency mode activates the safety valve
  const rCritical = await runWorkerScenario('emergency', 950_000);
  assert.ok(rCritical.prunedCount > 0, 'emergency mode must activate safety valve when worker hits >= 94% critical ratio');

  const rNever = await runWorkerScenario('never', 950_000);
  assert.equal(rNever.prunedCount, 0, 'never mode must never prune worker context');
});

test('working-set hotspot priority: under real pressure, single-use grep/files prune before repeatedly-read small core files', () => {
  const opts = parseOptions({
    maxTokens: '250k',
    protectRecentMessages: 4,
    protectRecentTokens: 1024,
    keepRecentToolResults: 1,
    pruneAfterToolChars: 75_000,
    pruneMinResultChars: 500,
    prunePreviewLines: 0,
  });

  // Core contract file read 3 times (non-overlapping ranges so none supersedes another) -> working-set hotspot!
  // Followed by an unrelated one-off large grep output, plus enough trailing tokens so both are outside tokenTail.
  // Pressure target only needs ~14,400 chars reclaimed -> should prune the 15.4k one-off grep FIRST and preserve types.ts!
  const msgs: any[] = [
    ...readPair(0, 'src/model/types.ts', '// types part 1\n' + 't'.repeat(2_000), 1, 80),
    ...readPair(1, 'src/model/types.ts', '// types part 2\n' + 't'.repeat(2_000), 90, 170),
    ...readPair(2, 'src/model/types.ts', '// types part 3\n' + 't'.repeat(2_000), 180, 260),
    ...grepPair(3, 'obsolete_symbol_xyz', 'match line\n'.repeat(1_400)), // ~15,400 chars one-off grep (newer than types.ts!)
    ...readPair(4, 'src/recent/active.ts', '// recent\n' + 'r'.repeat(18_000), 1, 400), // kept by keepRecentToolResults=1 + fills tokenTail
    ...tailMsgs(4, 'implementing unrelated feature module'),
  ];

  // Confirm scorePruningRelevance boosts repeated readPath hotspot directly
  const hotspotFreq = new Map([['src/model/types.ts', 3]]);
  const sHot = scorePruningRelevance({ name: 'read', readPath: 'src/model/types.ts', length: 2_000, original: 'x', input: { filePath: 'src/model/types.ts' } }, new Set(), { readPathFreq: hotspotFreq });
  const sCold = scorePruningRelevance({ name: 'grep', readPath: '', length: 15_000, original: 'x', input: { pattern: 'obsolete_symbol_xyz' } }, new Set(), { readPathFreq: hotspotFreq });
  assert.ok(sHot > sCold, `hotspot read score (${sHot}) must exceed one-off grep score (${sCold})`);

  // Pressure = 0.66 -> pressureGoal = 0.60 -> needChars = ceil(0.06 * 80000 * 3) = 14,400 chars
  // One-off grep alone (~15,400 chars) satisfies needChars, so types.ts slices should stay intact!
  const ev = { sessionID: 's-hot', model: { providerID: 'p', id: 'm' }, tools: {}, system: [], messages: msgs };
  const res = pruneContext(ev, opts, {
    pressure: { ratio: 0.66, usableTokens: 80_000, reportedTokens: 52_800 },
    allowNewDrops: true,
    plannedDrops: new Set(),
  });
  assert.ok(res.pruned >= 1, 'should prune under pressure');
  const grepText = String(msgs.find((m) => m.id === 'mr-g-3')?.content?.[0]?.result?.value ?? '');
  const typesText1 = String(msgs.find((m) => m.id === 'mr-1')?.content?.[0]?.result?.value ?? '');
  const typesText2 = String(msgs.find((m) => m.id === 'mr-2')?.content?.[0]?.result?.value ?? '');
  assert.ok(grepText.includes('[opencode-trim:'), 'one-off large grep output must be pruned first');
  assert.ok(!typesText1.includes('[opencode-trim:'), 'hotspot types.ts slice 1 must be preserved over one-off grep');
  assert.ok(!typesText2.includes('[opencode-trim:'), 'hotspot types.ts slice 2 must be preserved over one-off grep');
});

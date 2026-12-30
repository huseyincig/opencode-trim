import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TRIM_STATS_RPC, TRIM_STATS_RPC_ID, SNAPSHOT_VERSION } from '../src/stats-rpc.ts';
import { createTrimStats } from '../src/stats.ts';
import { parseOptions } from '../src/config.ts';
import { parseRuntimeSettingsPatch } from '../src/runtime-settings.ts';

test('RPC definition: id, snapshot method, changed event', () => {
  assert.equal(TRIM_STATS_RPC.id, 'opencode-trim-stats');
  assert.equal(TRIM_STATS_RPC_ID, 'opencode-trim-stats');
  assert.equal(SNAPSHOT_VERSION, 1);
  assert.deepEqual(TRIM_STATS_RPC.methods.snapshot.input, {
    type: 'object', properties: { sessionID: { type: 'string', minLength: 1, maxLength: 512 }, refresh: { type: 'boolean' } }, required: ['sessionID'], additionalProperties: false,
  });
  assert.equal(TRIM_STATS_RPC.methods.snapshot.output.type, 'object');
  assert.deepEqual(TRIM_STATS_RPC.methods.update.input, {
    type: 'object',
    properties: { sessionID: { type: 'string', minLength: 1, maxLength: 512 }, confirm: { type: 'boolean' } },
    required: ['sessionID', 'confirm'],
    additionalProperties: false,
  });
  assert.equal(TRIM_STATS_RPC.methods.update.output.additionalProperties, false);
  assert.deepEqual(TRIM_STATS_RPC.events.changed.schema, {
    type: 'object', properties: { sessionID: { type: 'string' }, revision: { type: 'number' } }, required: ['sessionID', 'revision'], additionalProperties: false,
  });
  assert.deepEqual(TRIM_STATS_RPC.methods.configure.input, {
    type: 'object',
    properties: {
      sessionID: { type: 'string', minLength: 1, maxLength: 512 },
      reset: { type: 'boolean' },
      shell: { type: 'boolean' },
      toolFiltering: { type: 'boolean' },
      pruning: { type: 'boolean' },
      autoCompact: { type: 'boolean' },
      pruneSubagents: { type: 'string', enum: ['never', 'emergency', 'always'] },
      contextWindowCap: { type: 'integer', minimum: 0, maximum: 10000000 },
      contextWindowRatioCap: { type: ['number', 'null'], minimum: 0.05, maximum: 1 },
      memoryEnabled: { type: 'boolean' },
      tameMode: { type: 'string', enum: ['off', 'observe', 'active'] },
    },
    required: ['sessionID'],
    additionalProperties: false,
  });
  assert.deepEqual(TRIM_STATS_RPC.methods.configure.output, {
    type: 'object',
    properties: { ok: { type: 'boolean' }, persisted: { type: 'boolean' }, hasOverrides: { type: 'boolean' }, settings: { type: 'object' }, reloadRequired: { type: 'boolean' } },
    required: ['ok', 'persisted', 'hasOverrides', 'settings', 'reloadRequired'],
    additionalProperties: false,
  });
  assert.deepEqual(Object.keys(TRIM_STATS_RPC.methods), ['snapshot', 'update', 'flush', 'configure']);
  assert.deepEqual(Object.keys(TRIM_STATS_RPC.events), ['changed']);
});

test('configure ratio boundary matches the config and server validators', () => {
  const { minimum } = TRIM_STATS_RPC.methods.configure.input.properties.contextWindowRatioCap;
  assert.ok(0.05 >= minimum && 0.04 < minimum);
  assert.equal(parseRuntimeSettingsPatch({ contextWindowRatioCap: 0.05 }).contextWindowRatioCap, 0.05);
  assert.throws(() => parseRuntimeSettingsPatch({ contextWindowRatioCap: 0.04 }), /contextWindowRatioCap/);
});

test('setOptions is reflected in the engine snapshot', () => {
  const stats = createTrimStats({ options: parseOptions(), emit: () => {} });
  const before = stats.snapshot('s').engine;
  assert.deepEqual([before.contextWindowCap, before.contextWindowRatioCap, before.hasOverrides], [250000, null, false]);
  stats.recordTool({ sessionID: 's', kind: 'shell', changed: false });
  const revision = stats.snapshot('s').revision;
  stats.setOptions(parseOptions({ shell: false, pruneAt: '50%' }), true);
  const after = stats.snapshot('s');
  assert.deepEqual([after.engine.shell, after.engine.contextWindowRatioCap, after.engine.hasOverrides], [false, 0.5, true]);
  assert.equal(after.shell.known, false);
  assert.ok(after.revision > revision);
  stats.dispose();
});

test('memory badges follow the live settings and never ask for a reload', () => {
  const stats = createTrimStats({ options: parseOptions(), emit: () => {} });
  const before = stats.snapshot('s');
  assert.deepEqual([before.engine.memoryEnabled, before.engine.tameMode, before.engine.reloadRequired], [false, 'off', false]);
  stats.setMemoryState({ active: false, error: 'setup-failed' });
  stats.setOptions(parseOptions({ memory: { enabled: true, tame: { enabled: true, mode: 'active' } } }), true);
  const after = stats.snapshot('s');
  assert.deepEqual([after.engine.memoryEnabled, after.engine.tameMode, after.engine.reloadRequired], [true, 'active', false]);
  assert.deepEqual([after.memory.enabled, after.memory.error], [true, 'setup-failed']);
  stats.setMemoryState({ active: true });
  assert.equal(stats.snapshot('s').memory.error, null);
  stats.dispose();
});

test('definition is plain JSON (round-trips) and imports nothing from @opencode', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(TRIM_STATS_RPC)), TRIM_STATS_RPC);
  const src = readFileSync(new URL('../src/stats-rpc.ts', import.meta.url), 'utf8');
  assert.ok(!/^\s*import\b/m.test(src), 'no imports at all');
  assert.ok(!/@opencode/.test(src.replace(/\/\/.*$/gm, '')));
});

test('snapshot output is a JSON-safe object round-tripping through the RPC boundary', () => {
  const stats = createTrimStats({ options: parseOptions(), emit: () => {} });
  stats.recordTool({ sessionID: 's', kind: 'shell', changed: true, savedChars: 12 });
  const out = stats.snapshot('s');
  assert.equal(typeof out, 'object');
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
  assert.deepEqual(Object.keys(out), ['version', 'now', 'sessionID', 'since', 'revision', 'engine', 'context', 'shell', 'filtering', 'pruning', 'cache', 'compaction', 'memory']);
  assert.deepEqual(Object.keys(out.compaction), ['known', 'running', 'autoEvents', 'manualEvents', 'failedEvents', 'lastAt', 'lastReason', 'beforeTokens', 'afterTokens', 'reducedTokens', 'beforeChars', 'afterChars', 'reducedChars', 'reducedRatio']);
  assert.deepEqual(Object.keys(out.memory), ['enabled', 'active', 'error', 'summaries', 'searches', 'searchResults', 'lastSummaryAt', 'dbBytes']);
  stats.dispose();
});

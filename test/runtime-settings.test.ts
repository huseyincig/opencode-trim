import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyRuntimeSettingsPatch,
  clearRuntimeSettings,
  effectiveTameMode,
  loadRuntimeSettings,
  mergeRuntimeOptions,
  notifyRuntimeSettings,
  parseRuntimeSettingsPatch,
  resolveSettingsPath,
  saveRuntimeSettings,
  subscribeRuntimeSettings,
} from '../src/runtime-settings.ts';
import { DEFAULTS, parseOptions } from '../src/config.ts';

function tempDir(t: any): string {
  const dir = mkdtempSync(join(tmpdir(), 'trim-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withEnv(t: any, values: Record<string, string | undefined>): void {
  const previous = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  const apply = (next: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(next)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  apply(values);
  t.after(() => apply(previous));
}

test('settings path: XDG/home convention, absolute env override, explicit override', (t) => {
  withEnv(t, { OPENCODE_TRIM_SETTINGS_PATH: undefined, XDG_DATA_HOME: '/xdg/data' });
  assert.equal(resolveSettingsPath(), join('/xdg/data', 'opencode-trim', 'settings.json'));
  delete process.env.XDG_DATA_HOME;
  assert.equal(resolveSettingsPath(), join(homedir(), '.local', 'share', 'opencode-trim', 'settings.json'));
  process.env.OPENCODE_TRIM_SETTINGS_PATH = 'relative/settings.json';
  assert.equal(resolveSettingsPath(), join(homedir(), '.local', 'share', 'opencode-trim', 'settings.json'));
  process.env.OPENCODE_TRIM_SETTINGS_PATH = '/env/settings.json';
  assert.equal(resolveSettingsPath(), '/env/settings.json');
  assert.equal(resolveSettingsPath('/explicit/settings.json'), '/explicit/settings.json');
  assert.equal(resolveSettingsPath('relative.json'), '/env/settings.json');
});

test('parseRuntimeSettingsPatch accepts every known field and bound', () => {
  const full = { shell: false, toolFiltering: false, pruning: true, autoCompact: false, pruneSubagents: 'never', contextWindowCap: 8192, contextWindowRatioCap: 0.1 };
  assert.deepEqual(parseRuntimeSettingsPatch(full), full);
  assert.deepEqual(parseRuntimeSettingsPatch({}), {});
  assert.deepEqual(parseRuntimeSettingsPatch({ shell: undefined }), {});
  assert.deepEqual(parseRuntimeSettingsPatch({ contextWindowCap: 0 }), { contextWindowCap: 0 });
  assert.deepEqual(parseRuntimeSettingsPatch({ contextWindowCap: 10_000_000 }), { contextWindowCap: 10_000_000 });
  assert.deepEqual(parseRuntimeSettingsPatch({ contextWindowRatioCap: null }), { contextWindowRatioCap: null });
  assert.deepEqual(parseRuntimeSettingsPatch({ contextWindowRatioCap: 1 }), { contextWindowRatioCap: 1 });
  assert.deepEqual(parseRuntimeSettingsPatch({ contextWindowRatioCap: 0.05 }), { contextWindowRatioCap: 0.05 });
  for (const mode of ['never', 'emergency', 'always']) assert.deepEqual(parseRuntimeSettingsPatch({ pruneSubagents: mode }), { pruneSubagents: mode });
});

test('parseRuntimeSettingsPatch rejects non-objects, unknown keys and out-of-range values', () => {
  const bad: unknown[] = [
    undefined, null, 1, 'x', true, [], [{ shell: true }],
    { unknown: true }, { shell: true, memory: {} }, { enabled: false }, JSON.parse('{"__proto__": {"shell": true}}'),
    { shell: 'yes' }, { toolFiltering: 1 }, { pruning: null }, { autoCompact: 'false' },
    { pruneSubagents: 'sometimes' }, { pruneSubagents: true },
    { contextWindowCap: -1 }, { contextWindowCap: 1 }, { contextWindowCap: 8191 }, { contextWindowCap: 10_000_001 }, { contextWindowCap: 8192.5 }, { contextWindowCap: '9000' }, { contextWindowCap: null },
    { contextWindowRatioCap: 0 }, { contextWindowRatioCap: 0.04 }, { contextWindowRatioCap: 1.01 }, { contextWindowRatioCap: Number.NaN }, { contextWindowRatioCap: '0.5' },
  ];
  for (const raw of bad) assert.throws(() => parseRuntimeSettingsPatch(raw), Error, JSON.stringify(raw));
});

test('mergeRuntimeOptions returns a fresh frozen object and never mutates base or DEFAULTS', () => {
  const base = parseOptions({ pruneAt: '80%' });
  const baseCopy = JSON.stringify(base);
  const defaultsCopy = JSON.stringify(DEFAULTS);
  const merged = mergeRuntimeOptions(base, { shell: false, contextWindowRatioCap: 0.5, contextWindowCap: 0 });
  assert.notEqual(merged, base);
  assert.ok(Object.isFrozen(merged));
  assert.equal(merged.shell, false);
  assert.equal(merged.contextWindowRatioCap, 0.5);
  assert.equal(merged.contextWindowCap, 0);
  assert.equal(merged.memory, base.memory);
  const cleared = mergeRuntimeOptions(base, { contextWindowRatioCap: null });
  assert.equal(Object.hasOwn(cleared, 'contextWindowRatioCap'), false);
  assert.equal(mergeRuntimeOptions(base, {}).contextWindowRatioCap, 0.8);
  assert.equal(JSON.stringify(base), baseCopy);
  assert.equal(JSON.stringify(DEFAULTS), defaultsCopy);
});

test('applyRuntimeSettingsPatch: fixed-token patch leaves percentage mode; percentage keeps the cap', () => {
  const percent = applyRuntimeSettingsPatch({ contextWindowCap: 100_000, shell: false }, { contextWindowRatioCap: 0.5 });
  assert.deepEqual(percent, { contextWindowCap: 100_000, shell: false, contextWindowRatioCap: 0.5 });
  const fixed = applyRuntimeSettingsPatch(percent, { contextWindowCap: 0 });
  assert.deepEqual(fixed, { contextWindowCap: 0, shell: false, contextWindowRatioCap: null });
  assert.deepEqual(applyRuntimeSettingsPatch(fixed, { contextWindowCap: 9000, contextWindowRatioCap: 0.3 }), { contextWindowCap: 9000, shell: false, contextWindowRatioCap: 0.3 });
  assert.equal(percent.contextWindowRatioCap, 0.5, 'input is not mutated');
});

test('parseRuntimeSettingsPatch validates memoryEnabled/tameMode and rejects contradictions', () => {
  for (const tameMode of ['off', 'observe', 'active']) assert.deepEqual(parseRuntimeSettingsPatch({ tameMode }), { tameMode });
  assert.deepEqual(parseRuntimeSettingsPatch({ memoryEnabled: false, tameMode: 'off' }), { memoryEnabled: false, tameMode: 'off' });
  assert.deepEqual(parseRuntimeSettingsPatch({ memoryEnabled: true, tameMode: 'active' }), { memoryEnabled: true, tameMode: 'active' });
  for (const bad of [{ memoryEnabled: 'on' }, { memoryEnabled: null }, { tameMode: true }, { tameMode: 'on' }, { tameMode: null }]) {
    assert.throws(() => parseRuntimeSettingsPatch(bad), /invalid setting/, JSON.stringify(bad));
  }
  for (const tameMode of ['observe', 'active']) {
    assert.throws(() => parseRuntimeSettingsPatch({ memoryEnabled: false, tameMode }), { name: 'TypeError', message: 'opencode-trim: tameMode requires memoryEnabled' });
  }
});

test('applyRuntimeSettingsPatch couples tameMode and memoryEnabled', () => {
  for (const tameMode of ['observe', 'active'] as const) {
    assert.deepEqual(applyRuntimeSettingsPatch({ memoryEnabled: false, tameMode: 'off' }, { tameMode }), { memoryEnabled: true, tameMode });
  }
  assert.deepEqual(applyRuntimeSettingsPatch({ memoryEnabled: true, tameMode: 'active' }, { memoryEnabled: false }), { memoryEnabled: false, tameMode: 'off' });
  assert.deepEqual(applyRuntimeSettingsPatch({ memoryEnabled: true, tameMode: 'active' }, { tameMode: 'off' }), { memoryEnabled: true, tameMode: 'off' });
  assert.deepEqual(applyRuntimeSettingsPatch({ tameMode: 'observe' }, { memoryEnabled: true }), { tameMode: 'observe', memoryEnabled: true });
});

test('mergeRuntimeOptions applies memory overrides and keeps the other memory fields', () => {
  const base = parseOptions({
    memory: {
      enabled: false, dbPath: ':memory:', retentionDays: 7, agentAllowlist: ['a'], agentDenylist: ['b'], recentWork: false, allowCrossProjectSearch: true,
      tame: { enabled: false, recallLimit: 3 },
    },
  });
  const baseCopy = JSON.stringify(base);
  const rest = (memory: any) => {
    const { enabled: _, tame: __, ...other } = memory;
    return other;
  };
  assert.equal(effectiveTameMode(base), 'off');

  const on = mergeRuntimeOptions(base, { memoryEnabled: true });
  assert.equal(on.memory.enabled, true);
  assert.equal(on.memory.tame, base.memory.tame);
  assert.deepEqual(rest(on.memory), rest(base.memory));

  for (const tameMode of ['observe', 'active'] as const) {
    const tame = mergeRuntimeOptions(base, { tameMode });
    assert.equal(tame.memory.enabled, true);
    assert.deepEqual(tame.memory.tame, { ...base.memory.tame, enabled: true, mode: tameMode, autoInject: false });
    assert.deepEqual(rest(tame.memory), rest(base.memory));
    assert.equal(effectiveTameMode(tame), tameMode);
    assert.ok(Object.isFrozen(tame) && Object.isFrozen(tame.memory) && Object.isFrozen(tame.memory.tame));
    for (const key of ['memoryEnabled', 'tameMode']) assert.equal(Object.hasOwn(tame, key), false);
  }

  const enabled = parseOptions({ memory: { enabled: true, tame: { enabled: true, mode: 'active', recallLimit: 3 } } });
  assert.equal(effectiveTameMode(enabled), 'active');
  for (const [overrides, memoryEnabled] of [[{ tameMode: 'off' }, true], [{ memoryEnabled: false }, false]] as const) {
    const off = mergeRuntimeOptions(enabled, overrides);
    assert.equal(off.memory.enabled, memoryEnabled);
    assert.deepEqual(off.memory.tame, { ...enabled.memory.tame, enabled: false });
    assert.equal(effectiveTameMode(off), 'off');
    assert.ok(Object.isFrozen(off.memory) && Object.isFrozen(off.memory.tame));
  }

  const bare = mergeRuntimeOptions(parseOptions(), { tameMode: 'observe' });
  assert.equal(bare.memory.enabled, true);
  assert.equal(effectiveTameMode(bare), 'observe');
  assert.equal(mergeRuntimeOptions(parseOptions(), { tameMode: 'off' }).memory.tame, undefined);
  assert.equal(JSON.stringify(base), baseCopy);
});

test('save is atomic with private modes and leaves no temp or backup files', (t) => {
  const dir = join(tempDir(t), 'nested', 'opencode-trim');
  const file = join(dir, 'settings.json');
  saveRuntimeSettings(file, { shell: false });
  saveRuntimeSettings(file, { shell: true, contextWindowRatioCap: null });
  assert.deepEqual(readdirSync(dir), ['settings.json']);
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  }
  assert.deepEqual(loadRuntimeSettings(file), { shell: true, contextWindowRatioCap: null });
});

test('save cleans up its temp file when the rename fails, and rejects invalid overrides', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'settings.json');
  mkdirSync(file);
  assert.throws(() => saveRuntimeSettings(file, { shell: false }));
  assert.deepEqual(readdirSync(dir), ['settings.json']);
  assert.throws(() => saveRuntimeSettings(join(dir, 'other.json'), { nope: 1 } as any));
  assert.equal(existsSync(join(dir, 'other.json')), false);
});

test('load is read-only and fail-closed', (t) => {
  const dir = tempDir(t);
  const missing = join(dir, 'absent', 'settings.json');
  assert.deepEqual(loadRuntimeSettings(missing), {});
  assert.equal(existsSync(join(dir, 'absent')), false);
  const file = join(dir, 'settings.json');
  for (const content of ['', '{', 'null', '[]', '{"unknown":1}', '{"shell":"no"}', `{"shell":false}${' '.repeat(70_000)}`]) {
    writeFileSync(file, content);
    assert.deepEqual(loadRuntimeSettings(file), {}, content.slice(0, 40));
  }
  assert.deepEqual(loadRuntimeSettings(dir), {});
});

test('symlinked settings are never read, written through or removed', { skip: process.platform === 'win32' }, (t) => {
  const dir = tempDir(t);
  const target = join(dir, 'target.json');
  const link = join(dir, 'settings.json');
  writeFileSync(target, '{"shell":false}');
  symlinkSync(target, link);
  assert.deepEqual(loadRuntimeSettings(link), {});
  assert.throws(() => saveRuntimeSettings(link, { shell: true }), /symlink/);
  assert.throws(() => clearRuntimeSettings(link), /symlink/);
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(readFileSync(target, 'utf8'), '{"shell":false}');
});

test('listeners are scoped to the resolved settings path, isolated from each other and removable', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'settings.json');
  const seen: unknown[] = [];
  t.after(subscribeRuntimeSettings(file, () => { throw new Error('broken listener'); }));
  const unsubscribe = subscribeRuntimeSettings(file, (next) => seen.push(next));
  notifyRuntimeSettings(join(dir, 'other.json'), { shell: true });
  notifyRuntimeSettings(`${dir}/./settings.json`, { shell: false });
  unsubscribe();
  notifyRuntimeSettings(file, { pruning: false });
  assert.deepEqual(seen, [{ shell: false }]);
});

test('clear removes the file and ignores a missing one', (t) => {
  const file = join(tempDir(t), 'settings.json');
  saveRuntimeSettings(file, { pruning: false });
  clearRuntimeSettings(file);
  assert.equal(existsSync(file), false);
  clearRuntimeSettings(file);
});

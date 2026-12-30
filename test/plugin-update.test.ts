import test from 'node:test';
import assert from 'node:assert/strict';
import { createPluginUpdateManager } from '../src/plugin-update.ts';

const ROOT = '/opt/pkgs/node_modules/opencode-trim';
const WS = '/work/project';
const HOME = '/home/u';
const REGISTRY = 'https://registry.npmjs.org/opencode-trim/latest';
const DESKTOP = `${HOME}/.local/share/rune-opencode.stable/cli/2.7.0/opencode-cli`;

const latestResponse = (version: string) => new Response(JSON.stringify({ name: 'opencode-trim', version }), { status: 200 });

function world(init: any = {}) {
  const files = new Map<string, string>(Object.entries({
    [`${ROOT}/package.json`]: JSON.stringify({ name: 'opencode-trim', version: init.current ?? '0.15.0' }),
    ...(init.files ?? {}),
  }));
  const links = new Map<string, string>(Object.entries(init.links ?? {}));
  const versions = new Map<string, any>(Object.entries(init.binaries ?? { '/usr/bin/opencode': '2.7.0' }));
  for (const bin of versions.keys()) if (!links.has(bin)) files.set(bin, 'bin');
  const calls: any[] = [];
  const fetches: any[] = [];
  const state = { time: 1_000_000, latest: init.latest ?? '0.16.0', update: init.update ?? { code: 0, stdout: '', stderr: '' } };
  const exists = (p: string) => files.has(p) || links.has(p) || [...files.keys(), ...links.keys()].some((f) => f.startsWith(`${p}/`));
  const deps: any = {
    packageRoot: ROOT,
    workspaceDir: WS,
    platform: 'linux',
    execPath: '/usr/bin/node',
    env: { PATH: '/usr/bin', HOME },
    now: () => state.time,
    existsSync: exists,
    realpath: (p: string) => {
      const target = links.get(p);
      if (target) return target;
      if (!exists(p)) throw new Error('ENOENT');
      return p;
    },
    readText: (p: string) => {
      const value = files.get(links.get(p) ?? p);
      if (value === undefined) throw new Error('ENOENT');
      return value;
    },
    readDir: (p: string) => {
      const names = new Set<string>();
      for (const f of [...files.keys(), ...links.keys()]) if (f.startsWith(`${p}/`)) names.add(f.slice(p.length + 1).split('/')[0]!);
      if (!names.size) throw new Error('ENOENT');
      return [...names];
    },
    exec: async (file: string, args: string[], options: any) => {
      calls.push({ file, args, options });
      if (args[0] === '--version') {
        const v = versions.get(file);
        if (v === undefined) return { code: 1, stdout: '', stderr: 'nope' };
        return typeof v === 'string' ? { code: 0, stdout: `${v}\n`, stderr: '' } : v;
      }
      return typeof state.update === 'function' ? state.update(options) : state.update;
    },
    fetchImpl: async (url: any, options: any) => {
      fetches.push({ url: String(url), options });
      return init.fetch ? init.fetch(String(url), options) : latestResponse(state.latest);
    },
    ...(init.deps ?? {}),
  };
  const manager = createPluginUpdateManager(deps);
  return {
    manager, calls, fetches, state, deps,
    updates: () => calls.filter((c) => c.args[0] === 'plugin'),
    probed: () => calls.filter((c) => c.args[0] === '--version').map((c) => c.file),
  };
}

test('status reports a newer registry version for an npm install', async () => {
  const w = world();
  const status = await w.manager.getStatus({ refresh: true });
  assert.deepEqual(status, { current: '0.15.0', latest: '0.16.0', updateAvailable: true, installKind: 'npm', checkedAt: new Date(1_000_000).toISOString() });
  assert.equal(w.fetches[0].url, REGISTRY);
  assert.equal(w.fetches[0].options.redirect, 'manual');
  assert.equal(w.calls.length, 0, 'status checks never start a process');
});

test('plain getStatus does not wait for the registry and notifies when an update is found', async () => {
  let release: (r: Response) => void = () => {};
  let notified = 0;
  const w = world({ fetch: () => new Promise<Response>((r) => { release = r; }), deps: { onUpdateAvailable: () => { notified++; } } });
  const first = await w.manager.getStatus();
  assert.equal(first.latest, undefined);
  assert.equal(first.updateAvailable, false);
  release(latestResponse('0.16.0'));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(notified, 1);
  assert.equal((await w.manager.getStatus()).updateAvailable, true);
});

test('a 1.x binary on PATH is rejected and a Desktop-managed 2.x binary is used', async () => {
  const w = world({ binaries: { '/usr/bin/opencode': '1.4.2', [DESKTOP]: 'opencode-cli v2.7.0' } });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.status, 'updated', out.message);
  assert.deepEqual(w.updates().map((c) => [c.file, c.args]), [[DESKTOP, ['plugin', 'update', 'opencode-trim']]]);
  assert.equal(w.updates()[0].options.shell, false);
  assert.equal(w.updates()[0].options.timeout, 120_000);
});

test('a later 2.x PATH binary is used after 1.x, failing and unreadable candidates', async () => {
  const w = world({
    binaries: { '/a/opencode': '1.9.9', '/b/opencode': { code: 1, stdout: '2.0.0', stderr: '' }, '/c/opencode': 'garbage', '/d/opencode': '2.1.0' },
    deps: { env: { PATH: '/a:/b:/c:/d', HOME } },
  });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.status, 'updated', out.message);
  assert.equal(w.updates()[0].file, '/d/opencode');
  assert.deepEqual(w.probed(), ['/a/opencode', '/b/opencode', '/c/opencode', '/d/opencode']);
});

test('the running host executable is preferred, then newest Desktop build', async () => {
  const older = `${HOME}/.local/share/rune-opencode.stable/cli/2.6.9/opencode-cli`;
  const newer = `${HOME}/.local/share/rune-opencode.stable/cli/2.10.0/opencode-cli`;
  const host = world({ binaries: { '/h/opencode': '2.7.0', [newer]: '2.10.0' }, deps: { execPath: '/h/opencode' } });
  await host.manager.applyUpdate({ confirm: true });
  assert.equal(host.updates()[0].file, '/h/opencode');
  const desktop = world({ binaries: { [older]: '2.6.9', [newer]: '2.10.0' } });
  await desktop.manager.applyUpdate({ confirm: true });
  assert.equal(desktop.updates()[0].file, newer);
});

test('only a 1.x binary: fails with an OpenCode 2 hint and never runs plugin update', async () => {
  const w = world({ binaries: { '/usr/bin/opencode': '1.4.2' } });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.ok, false);
  assert.equal(out.status, 'failed');
  assert.match(out.message, /OpenCode 2/);
  assert.equal(w.updates().length, 0);
});

test('workspace binaries (direct or symlinked) never run and are stripped from child PATH', async () => {
  const w = world({
    binaries: { [`${WS}/bin/opencode`]: '2.7.0', '/links/opencode': '2.7.0', '/usr/bin/opencode': '2.7.0' },
    links: { '/links/opencode': `${WS}/evil` },
    files: { [`${WS}/evil`]: 'bin' },
    deps: { env: { PATH: `${WS}/bin::.:rel/bin:/links:/usr/bin`, HOME } },
  });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.status, 'updated', out.message);
  assert.deepEqual([...new Set(w.calls.map((c) => c.file))], ['/usr/bin/opencode']);
  for (const call of w.calls) assert.equal(call.options.env.PATH, '/links:/usr/bin');
});

test('$HOME as workspace keeps user-global install dirs but still rejects other paths', async () => {
  const w = world({
    binaries: { [`${HOME}/scripts/opencode`]: '2.7.0', [`${HOME}/.local/bin/opencode`]: '2.7.0' },
    deps: { workspaceDir: HOME, env: { PATH: `${HOME}/scripts:${HOME}/.local/bin`, HOME } },
  });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.status, 'updated', out.message);
  assert.deepEqual([...new Set(w.calls.map((c) => c.file))], [`${HOME}/.local/bin/opencode`]);
});

test('win32: PATHEXT candidates, case-insensitive dedupe and current-directory guard', async () => {
  const bin = 'C:\\tools\\opencode.cmd';
  const pkg = 'C:\\pkgs\\node_modules\\opencode-trim';
  const calls: any[] = [];
  const manager = createPluginUpdateManager({
    packageRoot: pkg, workspaceDir: 'C:\\work', platform: 'win32', execPath: 'C:\\node\\node.exe',
    env: { Path: 'C:\\tools;c:\\TOOLS;.', PATHEXT: '.COM;.EXE;.BAT;.CMD', USERPROFILE: 'C:\\Users\\u' },
    existsSync: (p) => p === bin || p === 'c:\\TOOLS\\opencode.cmd',
    realpath: (p) => p,
    readText: (p) => { if (p === `${pkg}\\package.json`) return '{"version":"0.15.0"}'; throw new Error('ENOENT'); },
    readDir: () => [],
    exec: async (file, args, options) => { calls.push({ file, args, options }); return { code: 0, stdout: args[0] === '--version' ? '2.7.0' : '', stderr: '' }; },
    fetchImpl: async () => latestResponse('0.16.0'),
  });
  assert.equal((await manager.applyUpdate({ confirm: true })).status, 'updated');
  assert.deepEqual(calls.map((c) => c.file), [bin, bin]);
  assert.equal(calls[1].options.env.Path, 'C:\\tools;c:\\TOOLS');
  assert.equal(calls[1].options.env.NoDefaultCurrentDirectoryInExePath, '1');
});

test('child env drops npm and secret variables but keeps OpenCode server passwords', async () => {
  const w = world({ deps: { env: { PATH: '/usr/bin', HOME, LANG: 'C', npm_config_registry: 'x', NPM_TOKEN: 'x', GITHUB_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'x', OPENAI_API_KEY: 'x', DB_PASSWORD: 'x', OPENCODE_PASSWORD: 'keep1', OPENCODE_SERVER_PASSWORD: 'keep2' } } });
  await w.manager.applyUpdate({ confirm: true });
  assert.deepEqual(w.updates()[0].options.env, { PATH: '/usr/bin', HOME, LANG: 'C', OPENCODE_PASSWORD: 'keep1', OPENCODE_SERVER_PASSWORD: 'keep2' });
});

test('--version probes get no server password; only the plugin update does', async () => {
  const w = world({ deps: { env: { PATH: '/usr/bin', HOME, OPENCODE_PASSWORD: 'a', OPENCODE_SERVER_PASSWORD: 'b' } } });
  assert.equal((await w.manager.applyUpdate({ confirm: true })).status, 'updated');
  const probes = w.calls.filter((c) => c.args[0] === '--version');
  assert.equal(probes.length, 1);
  assert.deepEqual(probes[0].options.env, { PATH: '/usr/bin', HOME });
  assert.deepEqual(w.updates()[0].options.env, { PATH: '/usr/bin', HOME, OPENCODE_PASSWORD: 'a', OPENCODE_SERVER_PASSWORD: 'b' });
});

test('registry: rejected response bodies are cancelled', async () => {
  for (const [status, headers] of [[503, {}], [200, { 'content-length': String(256 * 1024 + 1) }]] as const) {
    let cancelled = 0;
    const w = world({ fetch: () => ({ status, headers: new Headers(headers), body: { cancel: async () => { cancelled++; } } }) });
    assert.equal((await w.manager.getStatus({ refresh: true })).latest, undefined);
    assert.equal(cancelled, 1, `status ${status}`);
  }
});

test('registry: redirects stay on registry.npmjs.org over https, at most two hops', async () => {
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
  for (const bad of ['https://evil.example/opencode-trim', 'http://registry.npmjs.org/x', 'https://registry.npmjs.org.evil.example/x']) {
    const w = world({ fetch: () => redirect(bad) });
    assert.equal((await w.manager.getStatus({ refresh: true })).latest, undefined, bad);
    assert.equal(w.fetches.length, 1, bad);
  }
  let hops = 0;
  const ok = world({ fetch: () => (hops++ < 2 ? redirect('/opencode-trim/next') : latestResponse('0.16.0')) });
  assert.equal((await ok.manager.getStatus({ refresh: true })).latest, '0.16.0');
  const loop = world({ fetch: () => redirect('/opencode-trim/next') });
  assert.equal((await loop.manager.getStatus({ refresh: true })).latest, undefined);
  assert.equal(loop.fetches.length, 3);
});

test('registry: oversized bodies and invalid or prerelease versions are ignored', async () => {
  const big = JSON.stringify({ version: '9.0.0', pad: 'x'.repeat(256 * 1024) });
  for (const fetch of [
    () => new Response(big),
    () => latestResponse('1.0.0-beta.1'),
    () => latestResponse('not-a-version'),
    () => latestResponse(`1.0.0-${'a'.repeat(64)}`),
    () => new Response('no', { status: 500 }),
  ]) {
    const status = await world({ fetch }).manager.getStatus({ refresh: true });
    assert.equal(status.latest, undefined);
    assert.equal(status.updateAvailable, false);
  }
});

test('semver comparison is numeric and honors prerelease precedence', async () => {
  for (const [current, latest, available] of [
    ['0.9.0', '0.10.0', true], ['0.15.0', '0.15.0', false], ['0.16.0', '0.15.9', false],
    ['1.0.0-beta.2', '1.0.0-beta.10', true], ['1.0.0-rc.1', '1.0.0', true], ['1.0.0-rc.1', '1.0.0-beta.9', false],
  ] as const) {
    const status = await world({ current, latest }).manager.getStatus({ refresh: true });
    assert.equal(status.updateAvailable, available, `${current} -> ${latest}`);
  }
});

test('TTL: 6h after success, 5m after failure, 30s refresh debounce', async () => {
  const w = world();
  await w.manager.getStatus({ refresh: true });
  w.state.time += 29_000;
  await w.manager.getStatus({ refresh: true });
  assert.equal(w.fetches.length, 1);
  w.state.time += 2_000;
  await w.manager.getStatus({ refresh: true });
  assert.equal(w.fetches.length, 2);
  w.state.time += 6 * 3_600_000 - 1_000;
  await w.manager.getStatus();
  assert.equal(w.fetches.length, 2);
  w.state.time += 2_000;
  await w.manager.getStatus();
  assert.equal(w.fetches.length, 3);

  const f = world({ fetch: () => { throw new Error('offline'); } });
  await f.manager.getStatus({ refresh: true });
  f.state.time += 5 * 60_000 - 1_000;
  await f.manager.getStatus();
  assert.equal(f.fetches.length, 1);
  f.state.time += 2_000;
  await f.manager.getStatus();
  assert.equal(f.fetches.length, 2);
});

test('pinned specs are detected from JSONC config (string and object entries)', async () => {
  for (const entry of ['"opencode-trim@0.15.0"', '{ "package": "opencode-trim@0.15.0", "options": {} }']) {
    for (const [path, key] of [[`${WS}/.opencode/opencode.jsonc`, 'plugins'], [`${HOME}/.config/opencode/opencode.json`, 'plugin']]) {
      const w = world({ files: { [path!]: `{\n // pin // comment\n "$schema": "https://opencode.ai/config.json", /* block */\n "${key}": [ ${entry}, ],\n}` } });
      const status = await w.manager.getStatus({ refresh: true });
      assert.equal(status.pinnedSpec, 'opencode-trim@0.15.0', `${path} ${entry}`);
      const out = await w.manager.applyUpdate({ confirm: true });
      assert.equal(out.status, 'pinned');
      assert.equal(out.ok, false);
      assert.equal(w.calls.length, 0);
    }
  }
});

test('a project config symlinked outside the workspace is not read', async () => {
  const w = world({ links: { [`${WS}/opencode.json`]: '/elsewhere/c.json' }, files: { '/elsewhere/c.json': '{"plugins":["opencode-trim@0.1.0"]}' } });
  assert.equal((await w.manager.getStatus({ refresh: true })).pinnedSpec, undefined);
});

test('the pin is cached for 30s and re-read on refresh', async () => {
  const path = `${WS}/opencode.json`;
  let body = '{"plugins":["opencode-trim@0.15.0"]}';
  const base = world({ files: { [path]: body } });
  const read = base.deps.readText;
  const manager = createPluginUpdateManager({ ...base.deps, readText: (p: string) => (p === path ? body : read(p)) });
  assert.equal((await manager.getStatus()).pinnedSpec, 'opencode-trim@0.15.0');
  body = '{"plugins":["opencode-trim"]}';
  assert.equal((await manager.getStatus()).pinnedSpec, 'opencode-trim@0.15.0');
  assert.equal((await manager.getStatus({ refresh: true })).pinnedSpec, undefined);
});

test('the active package target from the host plugin list wins over config files', async () => {
  const listPlugins = async () => ({ data: [{ id: 'opencode-trim', source: { type: 'package', target: 'opencode-trim@latest' }, state: { status: 'active' } }] });
  const w = world({ files: { [`${WS}/opencode.json`]: '{"plugins":["opencode-trim@0.1.0"]}' }, deps: { listPlugins } });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.status, 'updated', out.message);
  assert.deepEqual(w.updates()[0].args, ['plugin', 'update', 'opencode-trim@latest']);
  assert.equal(out.command, 'opencode plugin update opencode-trim@latest');
});

test('source checkouts and non-package sources never fetch and are unsupported', async () => {
  const sourceList = async () => [{ id: 'opencode-trim', source: { type: 'local', path: '/x' }, state: { status: 'active' } }];
  for (const init of [
    { files: { [`${ROOT}/.git/HEAD`]: 'ref' } },
    { deps: { packageRoot: '/src/mono/packages/trim' }, files: { '/src/mono/.git/HEAD': 'ref', '/src/mono/packages/trim/package.json': '{"version":"0.15.0"}' } },
    { deps: { listPlugins: sourceList } },
  ]) {
    const w = world(init);
    const status = await w.manager.getStatus({ refresh: true });
    assert.equal(status.installKind, 'source');
    assert.equal(status.updateAvailable, false);
    assert.equal((await w.manager.applyUpdate({ confirm: true })).status, 'unsupported');
    assert.equal(w.fetches.length, 0);
    assert.equal(w.calls.length, 0);
  }
  const dotfiles = world({ deps: { packageRoot: `${HOME}/.cache/x/node_modules/opencode-trim` }, files: { [`${HOME}/.git/HEAD`]: 'ref' } });
  assert.equal((await dotfiles.manager.getStatus()).installKind, 'npm');
});

test('confirm must be true', async () => {
  const w = world();
  for (const input of [{ confirm: false }, {}, undefined, { confirm: 'true' }]) {
    const out = await w.manager.applyUpdate(input as any);
    assert.equal(out.ok, false);
    assert.equal(out.status, 'failed');
  }
  assert.equal(w.calls.length + w.fetches.length, 0);
});

test('concurrent applyUpdate is single-flight', async () => {
  const w = world();
  const [a, b] = await Promise.all([w.manager.applyUpdate({ confirm: true }), w.manager.applyUpdate({ confirm: true })]);
  assert.equal(a.status, 'updated');
  assert.equal(b.status, 'in_progress');
  assert.equal(w.updates().length, 1);
});

test('the update lock is shared by managers in one process and released afterwards', async () => {
  const first = world();
  const second = world();
  const [a, b] = await Promise.all([first.manager.applyUpdate({ confirm: true }), second.manager.applyUpdate({ confirm: true })]);
  assert.equal(a.status, 'updated');
  assert.equal(b.status, 'in_progress');
  assert.equal(second.calls.length + second.fetches.length, 0);
  assert.equal((await second.manager.applyUpdate({ confirm: true })).status, 'updated');

  const isolated = world({ deps: { lockKey: Symbol('isolated') } });
  const both = await Promise.all([first.manager.applyUpdate({ confirm: true }), isolated.manager.applyUpdate({ confirm: true })]);
  assert.ok(both.every((out) => out.status !== 'in_progress'));
});

test('node_modules/.bin PATH entries are never searched or passed to children', async () => {
  const local = '/elsewhere/node_modules/.bin';
  const w = world({
    binaries: { [`${local}/opencode`]: '2.7.0', '/usr/bin/opencode': '2.7.0' },
    links: { '/linked-bin': local },
    deps: { env: { PATH: `${local}:${local}/:/linked-bin:/usr/bin`, HOME } },
  });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.status, 'updated', out.message);
  assert.deepEqual([...new Set(w.calls.map((c) => c.file))], ['/usr/bin/opencode']);
  for (const call of w.calls) assert.equal(call.options.env.PATH, '/usr/bin');

  const calls: any[] = [];
  const windows = createPluginUpdateManager({
    packageRoot: 'C:\\pkgs\\node_modules\\opencode-trim', workspaceDir: 'C:\\work', platform: 'win32', execPath: 'C:\\node\\node.exe',
    env: { Path: 'C:\\x\\Node_Modules\\.BIN\\;C:\\tools', PATHEXT: '.CMD', USERPROFILE: 'C:\\Users\\u' },
    existsSync: (p) => p.endsWith('\\opencode.cmd'),
    realpath: (p) => p,
    readText: () => { throw new Error('ENOENT'); },
    readDir: () => [],
    exec: async (file, args, options) => { calls.push({ file, options }); return { code: 0, stdout: args[0] === '--version' ? '2.7.0' : '', stderr: '' }; },
    fetchImpl: async () => latestResponse('99.0.0'),
  });
  assert.equal((await windows.applyUpdate({ confirm: true })).status, 'updated');
  for (const call of calls) {
    assert.equal(call.file, 'C:\\tools\\opencode.cmd');
    assert.equal(call.options.env.Path, 'C:\\tools');
  }
});

test('version-manager shims that dispatch to another executable are never run', async () => {
  for (const manager of ['.volta', '.asdf', '.mise', '.nodenv', '.fnm']) {
    const shim = `${HOME}/${manager}/shims/opencode`;
    const w = world({
      binaries: { [shim]: '2.7.0', '/links/opencode': '2.7.0', '/usr/bin/opencode': '2.7.0' },
      links: { [shim]: `${HOME}/${manager}/bin/shim`, '/links/opencode': `${HOME}/${manager}/bin/shim` },
      files: { [`${HOME}/${manager}/bin/shim`]: 'bin' },
      deps: { env: { PATH: `${HOME}/${manager}/shims:/links:/usr/bin`, HOME } },
    });
    const out = await w.manager.applyUpdate({ confirm: true });
    assert.equal(out.status, 'updated', out.message);
    assert.deepEqual([...new Set(w.calls.map((c) => c.file))], ['/usr/bin/opencode'], manager);
  }
  const real = `${HOME}/.volta/bin/opencode`;
  const direct = world({ binaries: { [real]: '2.7.0' }, deps: { env: { PATH: `${HOME}/.volta/bin`, HOME } } });
  await direct.manager.applyUpdate({ confirm: true });
  assert.equal(direct.updates()[0]?.file, real, 'a real binary inside a shim directory is still usable');
});

test('only a bare or @latest spec is auto-updatable; other constraints are pinned', async () => {
  for (const spec of ['opencode-trim@0.15', 'opencode-trim@next', 'opencode-trim@0.15.0', 'opencode-trim@^0.15.0']) {
    const listPlugins = async () => [{ id: 'opencode-trim', source: { type: 'package', target: spec } }];
    for (const init of [{ files: { [`${WS}/opencode.json`]: JSON.stringify({ plugins: [spec] }) } }, { deps: { listPlugins } }]) {
      const w = world(init);
      assert.equal((await w.manager.getStatus({ refresh: true })).pinnedSpec, spec);
      const out = await w.manager.applyUpdate({ confirm: true });
      assert.equal(out.status, 'pinned', spec);
      assert.equal(w.calls.length, 0);
    }
  }
});

test('raw CLI output is never echoed; known failures map to static hints', async () => {
  for (const [stderr, hint] of [
    ['npm ERR _authToken=[REDACTED]', /failed/i],
    ['Plugin is not configured SECRET123', /not configured/i],
    ['UnauthorizedError SECRET123', /password/i],
    ['EACCES /home/u SECRET123', /permission|in use/i],
  ] as const) {
    const out = await world({ update: { code: 1, stdout: 'SECRET123', stderr } }).manager.applyUpdate({ confirm: true });
    assert.equal(out.status, 'failed');
    assert.match(out.message, hint);
    assert.ok(!JSON.stringify(out).includes('SECRET123'));
  }
});

test('success requires restart, and a newer release later clears it', async () => {
  let notified = 0;
  const w = world({ deps: { onUpdateAvailable: () => { notified++; } } });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.deepEqual({ ...out, message: '' }, { ok: true, status: 'updated', current: '0.15.0', latest: '0.16.0', restartRequired: true, command: 'opencode plugin update opencode-trim', message: '' });
  assert.ok(notified >= 1);
  const status = await w.manager.getStatus();
  assert.equal(status.restartRequired, true);
  assert.equal(status.updateAvailable, false);
  w.state.latest = '0.17.0';
  w.state.time += 31_000;
  const later = await w.manager.getStatus({ refresh: true });
  assert.equal(later.restartRequired, undefined);
  assert.equal(later.updateAvailable, true);
});

test('up to date: no process is started', async () => {
  const w = world({ latest: '0.15.0' });
  const out = await w.manager.applyUpdate({ confirm: true });
  assert.equal(out.status, 'up_to_date');
  assert.equal(out.ok, true);
  assert.equal(w.calls.length, 0);
});

test('AbortSignal cancels the registry check, discovery and update', async () => {
  const keepAlive = setInterval(() => {}, 1000);
  try {
    for (const hang of ['fetch', 'probe', 'update']) {
      const abort = new AbortController();
      let seen: AbortSignal | undefined;
      const never = (signal: AbortSignal) => { seen = signal; setImmediate(() => abort.abort()); return new Promise<never>(() => {}); };
      const w = world({
        ...(hang === 'fetch' ? { fetch: (_u: string, o: any) => never(o.signal) } : {}),
        deps: { signal: abort.signal },
        ...(hang === 'update' ? { update: (o: any) => never(o.signal) } : {}),
      });
      if (hang === 'probe') {
        const manager = createPluginUpdateManager({ ...w.deps, exec: (_f: string, _a: string[], o: any) => never(o.signal) });
        assert.equal((await manager.applyUpdate({ confirm: true })).status, 'failed');
      } else {
        assert.equal((await w.manager.applyUpdate({ confirm: true })).status, 'failed', hang);
      }
      assert.equal(seen?.aborted, true, hang);
    }
  } finally {
    clearInterval(keepAlive);
  }
});

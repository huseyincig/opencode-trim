// Lazy npm update check and user-confirmed `opencode plugin update` runner. Node built-ins only; no timers
// outlive a call, and raw CLI/registry output is never returned to callers.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { TRIM_VERSION } from './tui-snapshot.ts';

export interface PluginUpdateStatus {
  current: string;
  latest?: string;
  updateAvailable: boolean;
  installKind: 'npm' | 'source';
  pinnedSpec?: string;
  restartRequired?: boolean;
  checkedAt?: string;
}

export interface UpdatePluginOutput {
  ok: boolean;
  status: 'updated' | 'up_to_date' | 'pinned' | 'unsupported' | 'in_progress' | 'failed';
  current?: string;
  latest?: string;
  restartRequired?: boolean;
  command?: string;
  message: string;
}

export interface ExecOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  timeout: number;
  shell: false;
  signal?: AbortSignal;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface PluginUpdateDeps {
  packageRoot: string;
  workspaceDir: string;
  signal?: AbortSignal;
  listPlugins?: () => unknown;
  onUpdateAvailable?: () => void;
  exec?: (file: string, args: string[], options: ExecOptions) => Promise<ExecResult>;
  fetchImpl?: typeof fetch;
  existsSync?: (file: string) => boolean;
  realpath?: (file: string) => string;
  readText?: (file: string) => string;
  readDir?: (dir: string) => string[];
  env?: Record<string, string | undefined>;
  platform?: string;
  execPath?: string;
  now?: () => number;
  lockKey?: symbol;
}

export interface PluginUpdateManager {
  getStatus(input?: { refresh?: boolean }): Promise<PluginUpdateStatus>;
  applyUpdate(input?: { confirm?: boolean }): Promise<UpdatePluginOutput>;
}

const PACKAGE = 'opencode-trim';
const REGISTRY_HOST = 'registry.npmjs.org';
const REGISTRY_URL = `https://${REGISTRY_HOST}/${PACKAGE}/latest`;
const MAX_BYTES = 256 * 1024;
const MAX_CONFIG_CHARS = 1024 * 1024;
const FETCH_TIMEOUT_MS = 4_000;
const REFRESH_WAIT_MS = 2_500;
const LIST_TIMEOUT_MS = 2_500;
const OK_TTL_MS = 6 * 3_600_000;
const FAIL_TTL_MS = 5 * 60_000;
const DEBOUNCE_MS = 30_000;
const INSTALL_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;
const DISCOVERY_BUDGET_MS = 15_000;
const UPDATE_TIMEOUT_MS = 120_000;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
// Registry versions, tags and ranges; no `:` or `/`, so URL and path specs are never read or echoed.
const TARGET = /^opencode-trim(?:@[0-9A-Za-z._+^~<>=*| -]+)?$/;
const AUTO_UPDATABLE = /^opencode-trim(?:@latest)?$/;
const CLI_NAME = /^opencode(?:-cli)?(?:\.exe)?$/;
const SHIM_DIRS = new Set(['.volta', '.asdf', '.mise', '.nodenv', '.fnm']);
const LOCAL_BIN = /(^|[\\/])node_modules[\\/]\.bin$/i;
const UPDATE_LOCK = Symbol.for('opencode-trim.plugin-update.lock');
const CLI_VERSION = /^\s*(?:opencode(?:-cli)?\s+)?v?(\d+)\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?\s*$/im;
const CHANNELS = ['rune-opencode.stable', 'rune-opencode.dev', 'rune-opencode'];
const SECRET_ENV = /^npm_|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|_AUTH|AUTHORIZATION|COOKIE/i;
const KEPT_ENV = new Set(['OPENCODE_PASSWORD', 'OPENCODE_SERVER_PASSWORD']);

const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
const validVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && SEMVER.test(v);

function comparePrerelease(a: string, b: string): number {
  const left = a.split('.');
  const right = b.split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Math.sign(Number(x) - Number(y));
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function compareVersions(a: string, b: string): number {
  const x = SEMVER.exec(a);
  const y = SEMVER.exec(b);
  if (!x || !y) return 0;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(x[i]) - Number(y[i]);
    if (diff) return Math.sign(diff);
  }
  if (x[4] === y[4]) return 0;
  if (x[4] === undefined) return 1;
  if (y[4] === undefined) return -1;
  return comparePrerelease(x[4], y[4]);
}

// Drops comments, then trailing commas, without ever touching string contents (URLs keep their `//`).
function parseJsonc(text: string): unknown {
  const strings = /"(?:\\[\s\S]|[^"\\])*"/.source;
  const uncommented = text.replace(new RegExp(`(${strings})|//[^\\n\\r]*|/\\*[\\s\\S]*?\\*/`, 'g'), (_m, str) => str ?? ' ');
  return JSON.parse(uncommented.replace(new RegExp(`(${strings})|,(?=\\s*[\\]}])`, 'g'), (_m, str) => str ?? '').replace(/^\uFEFF/, ''));
}

function defaultExec(platform: string, env: Record<string, string | undefined>) {
  return (file: string, args: string[], options: ExecOptions): Promise<ExecResult> => new Promise((resolve) => {
    let command = file;
    let argv = args;
    let verbatim = false;
    // Node refuses to spawn batch files without a shell; run them through the system cmd.exe with a fully quoted line.
    if (platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
      if (/[%!"]/.test(file)) { resolve({ code: 1, stdout: '', stderr: '' }); return; }
      command = path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'cmd.exe');
      argv = ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`];
      verbatim = true;
    }
    try {
      const child = execFile(command, argv, { ...options, env: options.env as NodeJS.ProcessEnv, maxBuffer: MAX_BYTES, windowsHide: true, windowsVerbatimArguments: verbatim }, (error: any, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      });
      child.stdin?.end();
    } catch {
      resolve({ code: 1, stdout: '', stderr: '' });
    }
  });
}

/** Settles with `fallback` on timeout or abort, so a promise that ignores its signal cannot hang the caller. */
async function bounded<T>(work: Promise<T>, fallback: T, ms?: number, signal?: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([work, new Promise<T>((resolve) => {
      if (signal?.aborted) { resolve(fallback); return; }
      if (signal) {
        onAbort = () => resolve(fallback);
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (ms !== undefined) {
        timer = setTimeout(() => resolve(fallback), ms);
        timer.unref?.();
      }
    })]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

async function readCapped(response: Response): Promise<string> {
  if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error('too large');
  }
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

interface InstallInfo {
  current: string;
  installKind: 'npm' | 'source';
  target: string;
  pinnedSpec?: string;
}

export function createPluginUpdateManager(deps: PluginUpdateDeps): PluginUpdateManager {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const foldCase = platform === 'win32' || platform === 'darwin';
  const now = deps.now ?? Date.now;
  const signal = deps.signal;
  const exists = deps.existsSync ?? existsSync;
  const realpath = deps.realpath ?? ((file: string) => realpathSync(file));
  const readText = deps.readText ?? ((file: string) => readFileSync(file, 'utf8'));
  const readDir = deps.readDir ?? ((dir: string) => readdirSync(dir));
  const exec = deps.exec ?? defaultExec(platform, env);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const home = (platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();

  let latest: string | undefined;
  let checkedAt: number | undefined;
  let lastOk = false;
  let inFlight: Promise<void> | undefined;
  let notified: string | undefined;
  let updatedTo: string | undefined;
  const locks = globalThis as Record<symbol, unknown>;
  const lockKey = deps.lockKey ?? UPDATE_LOCK;
  let install: { at: number; info: InstallInfo } | undefined;

  const notify = () => { try { deps.onUpdateAvailable?.(); } catch { /* observer only */ } };
  const real = (file: string): string | undefined => { try { return realpath(file); } catch { return undefined; } };
  const fold = (file: string) => (foldCase ? file.toLowerCase() : file);
  const within = (child: string, parent: string): boolean => {
    const rel = p.relative(fold(p.resolve(parent)), fold(p.resolve(child)));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
  };

  const xdgData = env.XDG_DATA_HOME && p.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : p.join(home, '.local', 'share');
  const appData = env.APPDATA || p.join(home, 'AppData', 'Roaming');
  const localAppData = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');

  const workspaces = [...new Set([p.resolve(deps.workspaceDir), real(deps.workspaceDir) ?? p.resolve(deps.workspaceDir)])];
  // A workspace that contains $HOME is not a project boundary for user-global or system install locations.
  const broad = workspaces.some((ws) => within(home, ws));
  const trusted = broad ? [
    ...['.opencode/bin', '.local/bin', '.local/share', '.bun/bin', '.npm-global/bin', '.volta/bin', '.nvm/versions', 'Applications', 'Library/Application Support'].map((dir) => p.join(home, ...dir.split('/'))),
    xdgData,
    ...(platform === 'win32'
      ? [appData, localAppData, env.ProgramFiles ?? 'C:\\Program Files']
      : ['/usr', '/bin', '/opt', '/snap', '/Applications']),
  ] : [];
  const unsafe = (file: string) => workspaces.some((ws) => within(file, ws)) && !trusted.some((dir) => within(file, dir));
  const safePath = (file: string): boolean => {
    const resolved = real(file);
    return resolved !== undefined && !unsafe(p.resolve(file)) && !unsafe(resolved);
  };

  function currentVersion(): string {
    try {
      const version = JSON.parse(readText(p.join(deps.packageRoot, 'package.json'))).version;
      if (validVersion(version)) return version;
    } catch { /* fall back to the built-in version */ }
    return TRIM_VERSION;
  }

  function isCheckout(): boolean {
    let dir = p.resolve(deps.packageRoot);
    if (exists(p.join(dir, '.git'))) return true;
    // Installed packages may sit below an unrelated repository (for example a versioned home directory).
    if (dir.split(p.sep).includes('node_modules')) return false;
    for (let parent = p.dirname(dir); parent !== dir; dir = parent, parent = p.dirname(dir)) {
      if (fold(parent) === fold(p.resolve(home))) return false;
      if (exists(p.join(parent, '.git'))) return true;
    }
    return false;
  }

  async function hostEntry(): Promise<Record<string, any> | undefined> {
    if (!deps.listPlugins) return undefined;
    try {
      const listed: any = await bounded<unknown>(Promise.resolve(deps.listPlugins()), undefined, LIST_TIMEOUT_MS, signal);
      const list = Array.isArray(listed) ? listed : listed?.data;
      return Array.isArray(list) ? list.find((entry) => isObj(entry) && entry.id === PACKAGE && isObj(entry.source)) : undefined;
    } catch {
      return undefined;
    }
  }

  function configuredSpec(): string | undefined {
    const ws = p.resolve(deps.workspaceDir);
    const names = ['opencode.json', 'opencode.jsonc'];
    const projectFiles = [p.join(ws, '.opencode'), ws].flatMap((dir) => names.map((name) => p.join(dir, name)));
    const globalDirs = [
      env.OPENCODE_CONFIG_DIR,
      env.XDG_CONFIG_HOME ? p.join(env.XDG_CONFIG_HOME, 'opencode') : undefined,
      p.join(home, '.config', 'opencode'),
    ].filter((dir): dir is string => !!dir && p.isAbsolute(dir));
    const wsReal = real(ws) ?? ws;
    const candidates = [
      ...projectFiles.filter((file) => { const target = real(file); return target !== undefined && within(target, wsReal); }),
      ...globalDirs.flatMap((dir) => names.map((name) => p.join(dir, name))),
    ];
    for (const file of candidates) {
      try {
        if (!exists(file)) continue;
        const text = readText(file);
        if (text.length > MAX_CONFIG_CHARS) continue;
        const config: any = parseJsonc(text);
        for (const key of ['plugins', 'plugin']) {
          if (!Array.isArray(config?.[key])) continue;
          for (const entry of config[key]) {
            const spec = typeof entry === 'string' ? entry : entry?.package;
            if (typeof spec === 'string' && spec.length <= 80 && TARGET.test(spec)) return spec;
          }
        }
      } catch { /* unreadable or malformed config */ }
    }
    return undefined;
  }

  async function installInfo(fresh: boolean): Promise<InstallInfo> {
    if (!fresh && install && now() - install.at < INSTALL_TTL_MS) return install.info;
    const current = currentVersion();
    let info: InstallInfo = { current, installKind: 'source', target: PACKAGE };
    if (!isCheckout()) {
      const entry = await hostEntry();
      if (!entry || entry.source.type === 'package') {
        const listed = entry && (entry.state?.status ?? 'active') === 'active' ? entry.source.target : undefined;
        const spec = typeof listed === 'string' && listed.length <= 80 && TARGET.test(listed) ? listed : configuredSpec();
        info = { current, installKind: 'npm', target: spec ?? PACKAGE, ...(spec && !AUTO_UPDATABLE.test(spec) ? { pinnedSpec: spec } : {}) };
      }
    }
    install = { at: now(), info };
    return info;
  }

  async function fetchLatest(abort: AbortSignal): Promise<string> {
    let url = new URL(REGISTRY_URL);
    for (let hop = 0; hop <= 2; hop++) {
      if (url.protocol !== 'https:' || url.host !== REGISTRY_HOST || url.username || url.password) throw new Error('untrusted registry URL');
      const response = await fetchImpl(url.href, { redirect: 'manual', signal: abort, headers: { accept: 'application/json' } });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location) break;
        url = new URL(location, url);
        continue;
      }
      if (response.status !== 200) {
        await response.body?.cancel?.().catch(() => {});
        break;
      }
      const version = JSON.parse(await readCapped(response))?.version;
      if (!validVersion(version)) break;
      return version;
    }
    throw new Error('registry check failed');
  }

  function check(current: string): Promise<void> {
    inFlight ??= (async () => {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), FETCH_TIMEOUT_MS);
      timer.unref?.();
      const abort = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
      let found: string | undefined;
      try {
        found = await bounded<string | undefined>(fetchLatest(abort), undefined, undefined, abort);
      } catch { /* reported as a failed check */ }
      finally { clearTimeout(timer); }
      if (signal?.aborted) return;
      checkedAt = now();
      lastOk = found !== undefined;
      if (found === undefined) return;
      latest = !current.includes('-') && found.includes('-') ? undefined : found;
      if (latest && latest !== notified && isNewer(latest, current)) {
        notified = latest;
        notify();
      }
    })().finally(() => { inFlight = undefined; });
    return inFlight;
  }

  const isNewer = (candidate: string, current: string) =>
    compareVersions(candidate, current) > 0 && !(updatedTo && compareVersions(candidate, updatedTo) <= 0);
  const restartPending = () => updatedTo !== undefined && !(latest && compareVersions(latest, updatedTo) > 0);

  function stale(refresh: boolean): boolean {
    if (checkedAt === undefined) return true;
    return now() - checkedAt >= (refresh ? DEBOUNCE_MS : lastOk ? OK_TTL_MS : FAIL_TTL_MS);
  }

  async function getStatus(input?: { refresh?: boolean }): Promise<PluginUpdateStatus> {
    const refresh = input?.refresh === true;
    try {
      const info = await installInfo(refresh);
      if (info.installKind === 'source') return { current: info.current, updateAvailable: false, installKind: 'source' };
      if (!signal?.aborted && (inFlight || stale(refresh))) {
        const pending = check(info.current);
        if (refresh) await bounded(pending, undefined, REFRESH_WAIT_MS, signal);
      }
      return {
        current: info.current,
        ...(latest ? { latest } : {}),
        updateAvailable: !!latest && isNewer(latest, info.current),
        installKind: 'npm',
        ...(info.pinnedSpec ? { pinnedSpec: info.pinnedSpec } : {}),
        ...(restartPending() ? { restartRequired: true } : {}),
        ...(checkedAt !== undefined ? { checkedAt: new Date(checkedAt).toISOString() } : {}),
      };
    } catch {
      return { current: TRIM_VERSION, updateAvailable: false, installKind: 'npm' };
    }
  }

  function candidates(): string[] {
    const found: string[] = [];
    const win = platform === 'win32';
    const host = deps.execPath ?? process.execPath;
    const cliName = win ? new RegExp(CLI_NAME, 'i') : CLI_NAME;
    if (cliName.test(p.basename(host))) found.push(host);

    const exe = win ? 'opencode-cli.exe' : 'opencode-cli';
    const dataDirs = win ? [appData, localAppData]
      : platform === 'darwin' ? [p.join(home, 'Library', 'Application Support'), xdgData]
      : [xdgData];
    const semver = (name: string) => /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(name)?.[0] ?? '0.0.0-0';
    for (const channel of CHANNELS) {
      for (const dataDir of dataDirs) {
        const cli = p.join(dataDir, channel, 'cli');
        try {
          const builds = readDir(cli).sort((a, b) => compareVersions(semver(b), semver(a)) || b.localeCompare(a, 'en', { numeric: true }));
          found.push(...builds.slice(0, 5).map((build) => p.join(cli, build, exe)));
        } catch { /* channel not installed */ }
      }
    }
    if (win) found.push(p.join(localAppData, 'Programs', 'ai.opencode.desktop', exe));
    else if (platform === 'darwin') {
      for (const apps of ['/Applications', p.join(home, 'Applications')]) found.push(p.join(apps, 'OpenCode.app', 'Contents', 'Resources', exe));
    }

    const extensions = win
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((ext) => ext.toLowerCase()).filter((ext) => ['.exe', '.cmd', '.bat'].includes(ext))
      : [''];
    for (const dir of safePathEntries()) {
      for (const name of ['opencode', 'opencode-cli']) {
        for (const ext of extensions) found.push(p.join(dir, name + ext));
      }
    }
    const seen = new Set<string>();
    return found.filter((file) => {
      if (!p.isAbsolute(file) || !exists(file) || !safePath(file)) return false;
      const target = real(file)!;
      // A shim picks its executable from the working directory, so a neutral-directory probe proves nothing.
      const shimmed = [p.resolve(file), target].some((entry) => entry.split(p.sep).some((part) => SHIM_DIRS.has(fold(part))));
      if (shimmed && !cliName.test(p.basename(target))) return false;
      const key = fold(target);
      return seen.has(key) ? false : (seen.add(key), true);
    });
  }

  function safePathEntries(): string[] {
    const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
    return (key ? env[key] ?? '' : '').split(p.delimiter).filter((dir) => {
      if (!dir || !p.isAbsolute(dir) || unsafe(p.resolve(dir)) || LOCAL_BIN.test(p.resolve(dir))) return false;
      const resolved = real(dir);
      return resolved === undefined || (!unsafe(resolved) && !LOCAL_BIN.test(resolved));
    });
  }

  function childEnv(serverAuth: boolean): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {};
    let pathKey = 'PATH';
    for (const [name, value] of Object.entries(env)) {
      if (name.toUpperCase() === 'PATH') pathKey = name;
      else if ((serverAuth && KEPT_ENV.has(name)) || !SECRET_ENV.test(name)) out[name] = value;
    }
    out[pathKey] = safePathEntries().join(p.delimiter);
    if (platform === 'win32') out.NoDefaultCurrentDirectoryInExePath = '1';
    return out;
  }

  async function run(file: string, args: string[], cwd: string, timeout: number, serverAuth = false): Promise<ExecResult> {
    const failed = { code: 1, stdout: '', stderr: '' };
    if (signal?.aborted) return failed;
    try {
      return await bounded(exec(file, args, { shell: false, timeout, cwd, env: childEnv(serverAuth), ...(signal ? { signal } : {}) }), failed, undefined, signal);
    } catch {
      return failed;
    }
  }

  async function discover(): Promise<string | undefined> {
    const deadline = now() + DISCOVERY_BUDGET_MS;
    for (const file of candidates()) {
      const remaining = deadline - now();
      if (remaining <= 0 || signal?.aborted) break;
      const result = await run(file, ['--version'], tmpdir(), Math.min(PROBE_TIMEOUT_MS, remaining));
      const match = result.code === 0 ? CLI_VERSION.exec(result.stdout) ?? CLI_VERSION.exec(result.stderr) : null;
      if (match && Number(match[1]) >= 2) return file;
    }
    return undefined;
  }

  function failureHint(stderr: string): string {
    if (/Plugin is not configured/i.test(stderr)) return 'The plugin is not configured in this OpenCode installation.';
    if (/requires a password|UnauthorizedError/i.test(stderr)) return 'The OpenCode server requires a password; set OPENCODE_SERVER_PASSWORD or run the command in a terminal.';
    if (/EACCES|EPERM|EBUSY/.test(stderr)) return 'A file permission error occurred or files are in use.';
    return 'The update command failed. Run it in a terminal for details.';
  }

  async function performUpdate(): Promise<UpdatePluginOutput> {
    const info = await installInfo(true);
    const current = info.current;
    if (info.installKind === 'source') {
      return { ok: false, status: 'unsupported', current, message: 'This is a source or local install; update it from its checkout.' };
    }
    if (info.pinnedSpec) {
      return { ok: false, status: 'pinned', current, message: `The config pins ${info.pinnedSpec}; change the pin to update.` };
    }
    if (inFlight || stale(true)) await check(current);
    if (signal?.aborted) return { ok: false, status: 'failed', current, message: 'The update was cancelled.' };
    const target = latest;
    if (!target) {
      return lastOk
        ? { ok: true, status: 'up_to_date', current, message: 'No newer stable release is available.' }
        : { ok: false, status: 'failed', current, message: 'Could not check the npm registry. Try again later.' };
    }
    if (!isNewer(target, current)) {
      return { ok: true, status: 'up_to_date', current, latest: target, ...(restartPending() ? { restartRequired: true } : {}), message: restartPending() ? 'The update is installed; restart OpenCode to load it.' : 'Already up to date.' };
    }
    const command = `opencode plugin update ${info.target}`;
    const binary = await discover();
    if (!binary) {
      return { ok: false, status: 'failed', current, latest: target, command, message: signal?.aborted ? 'The update was cancelled.' : `No OpenCode 2 CLI was found (OpenCode 1.x cannot update plugins). Run \`${command}\` with OpenCode 2.` };
    }
    const cwd = exists(deps.workspaceDir) ? deps.workspaceDir : tmpdir();
    const result = await run(binary, ['plugin', 'update', info.target], cwd, UPDATE_TIMEOUT_MS, true);
    if (signal?.aborted) return { ok: false, status: 'failed', current, latest: target, command, message: 'The update was cancelled.' };
    if (result.code !== 0) {
      return { ok: false, status: 'failed', current, latest: target, command, message: failureHint(`${result.stderr}\n${result.stdout}`) };
    }
    updatedTo = target;
    notify();
    return { ok: true, status: 'updated', current, latest: target, restartRequired: true, command, message: `Updated to ${target}; restart OpenCode to load it.` };
  }

  async function applyUpdate(input?: { confirm?: boolean }): Promise<UpdatePluginOutput> {
    if (input?.confirm !== true) return { ok: false, status: 'failed', message: 'Confirmation is required: pass confirm: true.' };
    if (locks[lockKey]) return { ok: false, status: 'in_progress', message: 'An update is already running.' };
    if (signal?.aborted) return { ok: false, status: 'failed', message: 'The update was cancelled.' };
    locks[lockKey] = true;
    try {
      return await performUpdate();
    } catch {
      return { ok: false, status: 'failed', message: 'The update failed unexpectedly.' };
    } finally {
      delete locks[lockKey];
    }
  }

  return { getStatus, applyUpdate };
}

// Plugin-owned overrides changed from the sidebar settings. Only this file is written; host configuration is never touched.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { SubagentPruneMode, TrimOptions } from './config.ts';
import { TAME_DEFAULTS } from './memory/types.ts';

export type TameSettingMode = 'off' | 'observe' | 'active';

export interface RuntimeSettingsOverrides {
  shell?: boolean;
  toolFiltering?: boolean;
  pruning?: boolean;
  autoCompact?: boolean;
  pruneSubagents?: SubagentPruneMode;
  contextWindowCap?: number;
  contextWindowRatioCap?: number | null;
  memoryEnabled?: boolean;
  tameMode?: TameSettingMode;
}

const MAX_FILE_BYTES = 64 * 1024;
const isBoolean = (v: unknown): boolean => typeof v === 'boolean';
const FIELDS: Record<keyof RuntimeSettingsOverrides, (v: unknown) => boolean> = {
  shell: isBoolean,
  toolFiltering: isBoolean,
  pruning: isBoolean,
  autoCompact: isBoolean,
  pruneSubagents: (v) => v === 'never' || v === 'emergency' || v === 'always',
  contextWindowCap: (v) => Number.isSafeInteger(v) && (v === 0 || ((v as number) >= 8_192 && (v as number) <= 10_000_000)),
  contextWindowRatioCap: (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0.05 && v <= 1),
  memoryEnabled: isBoolean,
  tameMode: (v) => v === 'off' || v === 'observe' || v === 'active',
};

type SettingsListener = (overrides: RuntimeSettingsOverrides) => void;
// Process-wide: each location may load its own copy of this module, yet all share one settings file.
const LISTENERS = Symbol.for('opencode-trim.runtime-settings.listeners');

function listenerRegistry(): Map<string, Set<SettingsListener>> {
  const holder = globalThis as { [LISTENERS]?: Map<string, Set<SettingsListener>> };
  return (holder[LISTENERS] ??= new Map());
}

export function subscribeRuntimeSettings(filePath: string, listener: SettingsListener): () => void {
  const registry = listenerRegistry();
  const key = resolve(filePath);
  const listeners = registry.get(key) ?? new Set<SettingsListener>();
  registry.set(key, listeners.add(listener));
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && registry.get(key) === listeners) registry.delete(key);
  };
}

export function notifyRuntimeSettings(filePath: string, overrides: RuntimeSettingsOverrides): void {
  for (const listener of [...(listenerRegistry().get(resolve(filePath)) ?? [])]) {
    try {
      listener(overrides);
    } catch {
      /* one instance must not block the others */
    }
  }
}

export function resolveSettingsPath(explicit?: unknown): string {
  for (const candidate of [explicit, process.env.OPENCODE_TRIM_SETTINGS_PATH]) {
    if (typeof candidate === 'string' && isAbsolute(candidate)) return candidate;
  }
  const base = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(base, 'opencode-trim', 'settings.json');
}

export function parseRuntimeSettingsPatch(raw: unknown): RuntimeSettingsOverrides {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('opencode-trim: settings must be an object');
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(FIELDS, key)) throw new Error(`opencode-trim: unknown setting: ${key.slice(0, 64)}`);
    if (value === undefined) continue;
    if (!FIELDS[key as keyof RuntimeSettingsOverrides](value)) throw new TypeError(`opencode-trim: invalid setting: ${key}`);
    out[key] = value;
  }
  if (out.memoryEnabled === false && (out.tameMode === 'observe' || out.tameMode === 'active')) {
    throw new TypeError('opencode-trim: tameMode requires memoryEnabled');
  }
  return out as RuntimeSettingsOverrides;
}

/** A fixed-token cap without a percentage in the same patch leaves percentage mode. */
export function applyRuntimeSettingsPatch(current: RuntimeSettingsOverrides, patch: RuntimeSettingsOverrides): RuntimeSettingsOverrides {
  const next = { ...current, ...patch };
  if (patch.contextWindowCap !== undefined && typeof patch.contextWindowRatioCap !== 'number') next.contextWindowRatioCap = null;
  if (patch.tameMode === 'observe' || patch.tameMode === 'active') next.memoryEnabled = true;
  else if (patch.memoryEnabled === false && patch.tameMode === undefined) next.tameMode = 'off';
  return next;
}

export function effectiveTameMode(opts: TrimOptions): TameSettingMode {
  if (!opts.memory?.enabled || !opts.memory?.tame?.enabled) return 'off';
  return opts.memory.tame.mode === 'active' ? 'active' : 'observe';
}

function mergeMemoryOptions(base: TrimOptions['memory'], { memoryEnabled, tameMode }: RuntimeSettingsOverrides): TrimOptions['memory'] {
  if (memoryEnabled === undefined && tameMode === undefined) return base;
  const enabled = memoryEnabled ?? base.enabled;
  if (tameMode === 'observe' || tameMode === 'active') {
    const tame = Object.freeze({ ...TAME_DEFAULTS, ...base.tame, enabled: true, mode: tameMode, autoInject: false as const });
    return Object.freeze({ ...base, enabled: true, tame });
  }
  if ((tameMode === 'off' || !enabled) && base.tame) {
    return Object.freeze({ ...base, enabled, tame: Object.freeze({ ...base.tame, enabled: false }) });
  }
  return enabled === base.enabled ? base : Object.freeze({ ...base, enabled });
}

export function mergeRuntimeOptions(base: TrimOptions, overrides: RuntimeSettingsOverrides): TrimOptions {
  const { contextWindowRatioCap, memoryEnabled, tameMode, ...scalars } = overrides;
  const merged: Record<string, any> = { ...base, ...scalars };
  if (contextWindowRatioCap === null) delete merged.contextWindowRatioCap;
  else if (contextWindowRatioCap !== undefined) merged.contextWindowRatioCap = contextWindowRatioCap;
  if (memoryEnabled !== undefined || tameMode !== undefined) merged.memory = mergeMemoryOptions(base.memory, overrides);
  return Object.freeze(merged as TrimOptions);
}

function statOf(filePath: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(filePath);
  } catch (error: any) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function rejectSymlink(filePath: string): void {
  if (statOf(filePath)?.isSymbolicLink()) throw new Error('opencode-trim: refusing to modify a symlinked settings file');
}

export function loadRuntimeSettings(filePath: string): RuntimeSettingsOverrides {
  try {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return {};
    return parseRuntimeSettingsPatch(JSON.parse(readFileSync(filePath, 'utf8')));
  } catch {
    return {};
  }
}

export function saveRuntimeSettings(filePath: string, overrides: RuntimeSettingsOverrides): void {
  const content = `${JSON.stringify(parseRuntimeSettingsPatch(overrides))}\n`;
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rejectSymlink(filePath);
  const temp = join(dir, `settings.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    try {
      writeFileSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, filePath);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function clearRuntimeSettings(filePath: string): void {
  rejectSymlink(filePath);
  try {
    unlinkSync(filePath);
  } catch (error: any) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

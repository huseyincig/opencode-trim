// Plugin-owned overrides changed from the sidebar settings. Only this file is written; host configuration is never touched.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { TAME_DEFAULTS } from "./memory/types.js";
const MAX_FILE_BYTES = 64 * 1024;
const isBoolean = (v) => typeof v === 'boolean';
const FIELDS = {
    shell: isBoolean,
    toolFiltering: isBoolean,
    pruning: isBoolean,
    autoCompact: isBoolean,
    pruneSubagents: (v) => v === 'never' || v === 'emergency' || v === 'always',
    contextWindowCap: (v) => Number.isSafeInteger(v) && (v === 0 || (v >= 8_192 && v <= 10_000_000)),
    contextWindowRatioCap: (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0.05 && v <= 1),
    memoryEnabled: isBoolean,
    tameMode: (v) => v === 'off' || v === 'observe' || v === 'active',
};
// Process-wide: each location may load its own copy of this module, yet all share one settings file.
const LISTENERS = Symbol.for('opencode-trim.runtime-settings.listeners');
function listenerRegistry() {
    const holder = globalThis;
    return (holder[LISTENERS] ??= new Map());
}
export function subscribeRuntimeSettings(filePath, listener) {
    const registry = listenerRegistry();
    const key = resolve(filePath);
    const listeners = registry.get(key) ?? new Set();
    registry.set(key, listeners.add(listener));
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && registry.get(key) === listeners)
            registry.delete(key);
    };
}
export function notifyRuntimeSettings(filePath, overrides) {
    for (const listener of [...(listenerRegistry().get(resolve(filePath)) ?? [])]) {
        try {
            listener(overrides);
        }
        catch {
            /* one instance must not block the others */
        }
    }
}
export function resolveSettingsPath(explicit) {
    for (const candidate of [explicit, process.env.OPENCODE_TRIM_SETTINGS_PATH]) {
        if (typeof candidate === 'string' && isAbsolute(candidate))
            return candidate;
    }
    const base = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
    return join(base, 'opencode-trim', 'settings.json');
}
export function parseRuntimeSettingsPatch(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
        throw new TypeError('opencode-trim: settings must be an object');
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!Object.hasOwn(FIELDS, key))
            throw new Error(`opencode-trim: unknown setting: ${key.slice(0, 64)}`);
        if (value === undefined)
            continue;
        if (!FIELDS[key](value))
            throw new TypeError(`opencode-trim: invalid setting: ${key}`);
        out[key] = value;
    }
    if (out.memoryEnabled === false && (out.tameMode === 'observe' || out.tameMode === 'active')) {
        throw new TypeError('opencode-trim: tameMode requires memoryEnabled');
    }
    return out;
}
/** A fixed-token cap without a percentage in the same patch leaves percentage mode. */
export function applyRuntimeSettingsPatch(current, patch) {
    const next = { ...current, ...patch };
    if (patch.contextWindowCap !== undefined && typeof patch.contextWindowRatioCap !== 'number')
        next.contextWindowRatioCap = null;
    if (patch.tameMode === 'observe' || patch.tameMode === 'active')
        next.memoryEnabled = true;
    else if (patch.memoryEnabled === false && patch.tameMode === undefined)
        next.tameMode = 'off';
    return next;
}
export function effectiveTameMode(opts) {
    if (!opts.memory?.enabled || !opts.memory?.tame?.enabled)
        return 'off';
    return opts.memory.tame.mode === 'active' ? 'active' : 'observe';
}
function mergeMemoryOptions(base, { memoryEnabled, tameMode }) {
    if (memoryEnabled === undefined && tameMode === undefined)
        return base;
    const enabled = memoryEnabled ?? base.enabled;
    if (tameMode === 'observe' || tameMode === 'active') {
        const tame = Object.freeze({ ...TAME_DEFAULTS, ...base.tame, enabled: true, mode: tameMode, autoInject: false });
        return Object.freeze({ ...base, enabled: true, tame });
    }
    if ((tameMode === 'off' || !enabled) && base.tame) {
        return Object.freeze({ ...base, enabled, tame: Object.freeze({ ...base.tame, enabled: false }) });
    }
    return enabled === base.enabled ? base : Object.freeze({ ...base, enabled });
}
export function mergeRuntimeOptions(base, overrides) {
    const { contextWindowRatioCap, memoryEnabled, tameMode, ...scalars } = overrides;
    const merged = { ...base, ...scalars };
    if (contextWindowRatioCap === null)
        delete merged.contextWindowRatioCap;
    else if (contextWindowRatioCap !== undefined)
        merged.contextWindowRatioCap = contextWindowRatioCap;
    if (memoryEnabled !== undefined || tameMode !== undefined)
        merged.memory = mergeMemoryOptions(base.memory, overrides);
    return Object.freeze(merged);
}
function statOf(filePath) {
    try {
        return lstatSync(filePath);
    }
    catch (error) {
        if (error?.code === 'ENOENT')
            return null;
        throw error;
    }
}
function rejectSymlink(filePath) {
    if (statOf(filePath)?.isSymbolicLink())
        throw new Error('opencode-trim: refusing to modify a symlinked settings file');
}
export function loadRuntimeSettings(filePath) {
    try {
        const stat = lstatSync(filePath);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES)
            return {};
        return parseRuntimeSettingsPatch(JSON.parse(readFileSync(filePath, 'utf8')));
    }
    catch {
        return {};
    }
}
export function saveRuntimeSettings(filePath, overrides) {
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
        }
        finally {
            closeSync(fd);
        }
        renameSync(temp, filePath);
    }
    catch (error) {
        rmSync(temp, { force: true });
        throw error;
    }
}
export function clearRuntimeSettings(filePath) {
    rejectSymlink(filePath);
    try {
        unlinkSync(filePath);
    }
    catch (error) {
        if (error?.code !== 'ENOENT')
            throw error;
    }
}

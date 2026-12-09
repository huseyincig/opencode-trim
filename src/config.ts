import { isAbsolute } from 'node:path';
import { TAME_DEFAULTS, type TameOptions } from './memory/types.ts';

export interface FilterRule {
  readonly program: string;
  readonly dropPrefixes: readonly string[];
  readonly dropExact: readonly string[];
}
export interface TrimMemoryOptions {
  readonly enabled: boolean;
  readonly agentAllowlist: readonly string[];
  readonly agentDenylist: readonly string[];
  readonly retentionDays: number;
  readonly allowCrossProjectSearch: boolean;
  recentWork?: boolean;
  dbPath?: string;
  tame?: TameOptions;
}
export type SubagentPruneMode = 'never' | 'emergency' | 'always';
export interface TrimTuiOptions {
  readonly enabled: boolean;
}
export interface TrimOptions {
  readonly enabled: boolean;
  readonly shell: boolean;
  readonly toolFiltering: boolean;
  readonly pruning: boolean;
  readonly pruneSubagents: SubagentPruneMode;
  readonly compactionInputPruning: boolean;
  readonly autoCompact: boolean;
  readonly reduceTool: boolean;
  readonly minOutputChars: number;
  readonly minSavingsRatio: number;
  readonly maxOutputLines: number;
  readonly maxOutputChars: number;
  readonly maxInputScanChars: number;
  readonly protectRecentMessages: number;
  readonly protectRecentTokens: number;
  readonly keepRecentToolResults: number;
  readonly pruneAfterToolChars: number;
  readonly pruneMinResultChars: number;
  readonly pruneEligibleTools: readonly string[];
  readonly pressureStartRatio: number;
  readonly pressureForceRatio: number;
  readonly pressureCriticalRatio: number;
  readonly outputReserveTokens: number;
  readonly contextWindow: number;
  readonly contextWindowCap: number;
  readonly contextWindowRatioCap?: number;
  readonly maxTokens?: number | string;
  readonly pruneAt?: number | string;
  readonly supersessionMinChars: number;
  readonly purgeErrorInputs: boolean;
  readonly pruneHistoricalReasoning: boolean;
  readonly pruneUnrelatedDiagnostics: boolean;
  readonly supersedeWrites: boolean;
  readonly pruneOldToolInputs: boolean;
  readonly pruneDelegationBriefs: boolean;
  readonly pruneAgedDiffs: boolean;
  readonly pruneResolvedErrors: boolean;
  readonly adaptivePruning: boolean;
  readonly virtualizeOutputChars: number;
  readonly prunePreviewLines: number;
  readonly dedupeWindow: number;
  readonly cacheTtlMs: number;
  readonly cacheMinSavingsChars: number;
  readonly filterRules: readonly FilterRule[];
  readonly memory: TrimMemoryOptions;
  readonly tui: TrimTuiOptions;
  [key: string]: any;
}

/** Strict, bounded configuration. The plugin does not create config files. */
export const DEFAULTS = Object.freeze({
  enabled: true,
  shell: true,
  shellObserver: false,
  toolFiltering: true,
  pruning: true,
  pruneSubagents: 'emergency' as SubagentPruneMode,
  compactionInputPruning: false,
  autoCompact: true,
  reduceTool: false,
  minOutputChars: 1600,
  minSavingsRatio: 0.15,
  maxOutputLines: 160,
  maxOutputChars: 16000,
  maxInputScanChars: 2_000_000,
  protectRecentMessages: 10,
  protectRecentTokens: 4096,
  keepRecentToolResults: 8,
  pruneAfterToolChars: 75000,
  pruneMinResultChars: 800,
  pruneEligibleTools: Object.freeze(["shell", "bash", "read", "grep", "glob", "ls", "list", "search", "find", "webfetch"]),
  pressureStartRatio: 0.65,
  pressureForceRatio: 0.85,
  pressureCriticalRatio: 0.94,
  outputReserveTokens: 8192,
  contextWindow: 0,
  contextWindowCap: 250000,
  supersessionMinChars: 5000,
  purgeErrorInputs: true,
  pruneHistoricalReasoning: true,
  pruneUnrelatedDiagnostics: true,
  supersedeWrites: true,
  pruneOldToolInputs: false,
  pruneDelegationBriefs: false,
  pruneAgedDiffs: true,
  pruneResolvedErrors: true,
  adaptivePruning: true,
  virtualizeOutputChars: 32000,
  prunePreviewLines: 2,
  dedupeWindow: 8,
  cacheTtlMs: 300_000,
  cacheMinSavingsChars: 6000,
  filterRules: Object.freeze([]),
  memory: Object.freeze({ enabled: false, agentAllowlist: Object.freeze([]), agentDenylist: Object.freeze([]), retentionDays: 60, allowCrossProjectSearch: false }),
  tui: Object.freeze({ enabled: false }),
});
const TUI_KEYS = ['enabled'];
function validateTui(input: any): TrimTuiOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('opencode-trim: tui must be an object');
  const unknown = Object.keys(input).filter(k => !TUI_KEYS.includes(k));
  if (unknown.length) throw new Error(`opencode-trim: unknown tui options: ${unknown.join(', ')}`);
  const t = { ...DEFAULTS.tui, ...input };
  if (typeof t.enabled !== 'boolean') throw new TypeError('opencode-trim: tui.enabled must be boolean');
  return Object.freeze({ enabled: t.enabled });
}
const TAME_KEYS = [
  'enabled', 'mode', 'includeSubagents', 'includeAutomations', 'allowCrossProjectSearch',
  'activeBudgetBytes', 'candidateBudgetBytes', 'recordTargetBytes', 'candidateTtlHours',
  'observationRetentionDays', 'lessonRetentionDays', 'acceptThreshold', 'holdThreshold',
  'recallLimit', 'recallEstimatedTokenBudget', 'autoInject',
];
function validateTame(input: any): TameOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('opencode-trim: memory.tame must be an object');
  const unknown = Object.keys(input).filter(k => !TAME_KEYS.includes(k));
  if (unknown.length) throw new Error(`opencode-trim: unknown memory.tame options: ${unknown.join(', ')}`);
  const t = { ...TAME_DEFAULTS, ...input };
  for (const b of ['enabled', 'includeSubagents', 'includeAutomations', 'allowCrossProjectSearch'] as const) {
    if (typeof t[b] !== 'boolean') throw new TypeError(`opencode-trim: memory.tame.${b} must be boolean`);
  }
  if (t.autoInject !== false) throw new TypeError('opencode-trim: memory.tame.autoInject must be false in v1');
  if (t.mode !== 'observe' && t.mode !== 'active') throw new TypeError('opencode-trim: memory.tame.mode must be "observe" or "active"');
  const bounds: Record<string, [number, number]> = {
    activeBudgetBytes: [16_384, 67_108_864],
    candidateBudgetBytes: [4_096, 8_388_608],
    recordTargetBytes: [256, 4_096],
    candidateTtlHours: [1, 720],
    observationRetentionDays: [1, 365],
    lessonRetentionDays: [1, 3650],
    acceptThreshold: [1, 100],
    holdThreshold: [0, 99],
    recallLimit: [1, 20],
    recallEstimatedTokenBudget: [200, 8_000],
  };
  for (const [k, [lo, hi]] of Object.entries(bounds)) {
    const v = (t as any)[k];
    if (!Number.isSafeInteger(v) || v < lo || v > hi) {
      throw new TypeError(`opencode-trim: memory.tame.${k} outside ${lo}..${hi}`);
    }
  }
  if (t.holdThreshold >= t.acceptThreshold) {
    throw new RangeError('opencode-trim: memory.tame.holdThreshold must be strictly less than acceptThreshold');
  }
  return Object.freeze({
    enabled: t.enabled,
    mode: t.mode,
    includeSubagents: t.includeSubagents,
    includeAutomations: t.includeAutomations,
    allowCrossProjectSearch: t.allowCrossProjectSearch,
    activeBudgetBytes: t.activeBudgetBytes,
    candidateBudgetBytes: t.candidateBudgetBytes,
    recordTargetBytes: t.recordTargetBytes,
    candidateTtlHours: t.candidateTtlHours,
    observationRetentionDays: t.observationRetentionDays,
    lessonRetentionDays: t.lessonRetentionDays,
    acceptThreshold: t.acceptThreshold,
    holdThreshold: t.holdThreshold,
    recallLimit: t.recallLimit,
    recallEstimatedTokenBudget: t.recallEstimatedTokenBudget,
    autoInject: false as const,
  });
}
const MEMORY_KEYS = ['enabled', 'agentAllowlist', 'agentDenylist', 'retentionDays', 'recentWork', 'dbPath', 'allowCrossProjectSearch', 'tame'];
function validateMemory(input: any): TrimMemoryOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('opencode-trim: memory must be an object');
  const unknown = Object.keys(input).filter(k => !MEMORY_KEYS.includes(k));
  if (unknown.length) throw new Error(`opencode-trim: unknown memory options: ${unknown.join(', ')}`);
  const m = { ...DEFAULTS.memory, ...input };
  if (typeof m.enabled !== 'boolean') throw new TypeError('opencode-trim: memory.enabled must be boolean');
  if (typeof m.allowCrossProjectSearch !== 'boolean') throw new TypeError('opencode-trim: memory.allowCrossProjectSearch must be boolean');
  if (input.recentWork !== undefined && typeof input.recentWork !== 'boolean') throw new TypeError('opencode-trim: memory.recentWork must be boolean');
  if (!Number.isSafeInteger(m.retentionDays) || m.retentionDays < 1 || m.retentionDays > 3650)
    throw new TypeError('opencode-trim: memory.retentionDays outside 1..3650');
  for (const k of ['agentAllowlist', 'agentDenylist']) {
    if (!Array.isArray(m[k]) || m[k].length > 20 ||
      !m[k].every(x => typeof x === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,63}$/i.test(x)))
      throw new TypeError(`opencode-trim: memory.${k} must contain at most 20 simple agent names`);
  }
  if (m.dbPath !== undefined && (typeof m.dbPath !== 'string' || !m.dbPath || m.dbPath.length > 1024 || /\x00/.test(m.dbPath)))
    throw new TypeError('opencode-trim: memory.dbPath must be a non-empty string');
  if (m.dbPath !== undefined && m.dbPath !== ':memory:' && !isAbsolute(m.dbPath))
    throw new TypeError('opencode-trim: memory.dbPath must be an absolute path or ":memory:"');
  const out: TrimMemoryOptions = { enabled: m.enabled, agentAllowlist: Object.freeze([...new Set<string>(m.agentAllowlist)]), agentDenylist: Object.freeze([...new Set<string>(m.agentDenylist)]), retentionDays: m.retentionDays, allowCrossProjectSearch: m.allowCrossProjectSearch };
  if (input.recentWork !== undefined) out.recentWork = input.recentWork;
  if (m.dbPath !== undefined) out.dbPath = m.dbPath;
  if (input.tame !== undefined) out.tame = validateTame(input.tame);
  return Object.freeze(out);
}
const ranges = {
  minOutputChars: [200, 200000], maxOutputLines: [20, 2000],
  maxOutputChars: [2000, 1000000], maxInputScanChars: [10000, 5000000],
  protectRecentMessages: [4, 100], protectRecentTokens: [1024, 64000], keepRecentToolResults: [1, 100],
  pruneAfterToolChars: [10000, 2000000], pruneMinResultChars: [100, 200000],
  outputReserveTokens: [1024, 100000], contextWindow: [0, 10000000], contextWindowCap: [0, 10000000],
  supersessionMinChars: [100, 200000], prunePreviewLines: [0, 20], dedupeWindow: [0, 32],
  cacheTtlMs: [0, 3_600_000], cacheMinSavingsChars: [0, 200_000],
};
const simpleTool = /^[a-z][a-z0-9_-]{0,63}$/i;
const simpleProgram = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
function validateRules(rules: any): FilterRule[] {
  if (!Array.isArray(rules) || rules.length > 24) throw new TypeError('opencode-trim: filterRules must contain at most 24 entries');
  return rules.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r) ||
      Object.keys(r).some(k => !['program', 'dropPrefixes', 'dropExact'].includes(k)) ||
      typeof r.program !== 'string' || !simpleProgram.test(r.program)) {
      throw new TypeError(`opencode-trim: invalid filterRules[${i}]`);
    }
    for (const field of ['dropPrefixes', 'dropExact']) {
      const list = r[field] ?? [];
      if (!Array.isArray(list) || list.length > 20 || !list.every(x =>
        typeof x === 'string' && x.length > 1 && x.length <= 120 && !/[\r\n\x00-\x1f]/.test(x))) {
        throw new TypeError(`opencode-trim: invalid filterRules[${i}].${field}`);
      }
    }
    return Object.freeze({program:r.program.toLowerCase(),
      dropPrefixes:Object.freeze([...(r.dropPrefixes ?? [])]),
      dropExact:Object.freeze([...(r.dropExact ?? [])])});
  });
}
const EXTRA_OPTION_KEYS = new Set(['maxTokens', 'pruneAt']);
function parseTokenValue(raw: unknown, field: string): number {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 10_000_000) return raw;
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/[,_ ]+/g, '');
    const m = /^(\d+(?:\.\d+)?)(k|m)?(?:tokens?)?$/i.exec(cleaned);
    if (m) {
      const mult = m[2]?.toLowerCase() === 'm' ? 1_000_000 : m[2]?.toLowerCase() === 'k' ? 1_000 : 1;
      const val = Math.round(Number(m[1]) * mult);
      if (Number.isSafeInteger(val) && val >= 0 && val <= 10_000_000) return val;
    }
  }
  throw new TypeError(`opencode-trim: ${field} outside 0..10000000`);
}
function parsePruneAtValue(raw: unknown): { cap?: number; ratioCap?: number } {
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (t.endsWith('%')) {
      const pct = Number(t.slice(0, -1).trim());
      if (!Number.isFinite(pct) || pct < 5 || pct > 100) throw new TypeError('opencode-trim: pruneAt percentage outside 5%..100%');
      return { ratioCap: pct / 100 };
    }
    return { cap: parseTokenValue(t, 'pruneAt') };
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw === 0) return { cap: 0 };
    if (raw > 0 && raw <= 1) {
      if (raw < 0.05) throw new TypeError('opencode-trim: pruneAt ratio outside 0.05..1');
      return { ratioCap: raw };
    }
    if (raw > 1 && raw <= 100 && Number.isInteger(raw)) {
      if (raw < 5) throw new TypeError('opencode-trim: pruneAt percentage outside 5..100');
      return { ratioCap: raw / 100 };
    }
    return { cap: parseTokenValue(raw, 'pruneAt') };
  }
  throw new TypeError('opencode-trim: invalid pruneAt');
}
const BOOLEAN_OPTION_KEYS = [
  'enabled','shell','shellObserver','toolFiltering','pruning','compactionInputPruning',
  'autoCompact','reduceTool','purgeErrorInputs','pruneHistoricalReasoning',
  'pruneUnrelatedDiagnostics','supersedeWrites','pruneOldToolInputs',
  'pruneDelegationBriefs','pruneAgedDiffs','pruneResolvedErrors','adaptivePruning',
] as const;

const RATIO_BOUNDS = [
  ['minSavingsRatio',0,0.9],
  ['pressureStartRatio',0.2,0.9],
  ['pressureForceRatio',0.5,0.98],
  ['pressureCriticalRatio',0.7,0.999],
] as const;

function applyWindowShorthands(options: Record<string, any>, result: Record<string, any>): void {
  if (options.contextWindowCap !== undefined) result.contextWindowCap = parseTokenValue(options.contextWindowCap, 'contextWindowCap');
  if (options.maxTokens !== undefined) result.contextWindowCap = parseTokenValue(options.maxTokens, 'maxTokens');
  if (options.pruneAt !== undefined) {
    const parsed = parsePruneAtValue(options.pruneAt);
    if (parsed.cap !== undefined) result.contextWindowCap = parsed.cap;
    if (parsed.ratioCap !== undefined) result.contextWindowRatioCap = parsed.ratioCap;
  }
}

function validateScalarOptions(result: Record<string, any>): void {
  for (const key of BOOLEAN_OPTION_KEYS) {
    if (typeof result[key] !== 'boolean') throw new TypeError(`opencode-trim: ${key} must be boolean`);
  }
  if (result.pruneSubagents !== 'never' && result.pruneSubagents !== 'emergency' && result.pruneSubagents !== 'always') {
    throw new TypeError('opencode-trim: pruneSubagents must be "never", "emergency", or "always"');
  }
  const v = result.virtualizeOutputChars;
  if (!Number.isSafeInteger(v) || (v !== 0 && (v < 4000 || v > 500000))) {
    throw new TypeError('opencode-trim: virtualizeOutputChars must be 0 or 4000..500000');
  }
  for (const [field, [min, max]] of Object.entries(ranges)) {
    if (!Number.isSafeInteger(result[field]) || result[field] < min || result[field] > max) {
      throw new TypeError(`opencode-trim: ${field} outside ${min}..${max}`);
    }
  }
  if (result.maxInputScanChars < result.maxOutputChars) throw new Error('opencode-trim: maxInputScanChars must be >= maxOutputChars');
  if (result.minOutputChars > result.maxInputScanChars) throw new Error('opencode-trim: minOutputChars must be <= maxInputScanChars');
  if (result.minOutputChars > result.maxOutputChars) throw new Error('opencode-trim: minOutputChars must be <= maxOutputChars');
}

function validateRatioAndToolOptions(result: Record<string, any>): void {
  for (const [field, min, max] of RATIO_BOUNDS) {
    if (typeof result[field] !== 'number' || !Number.isFinite(result[field]) || result[field] < min || result[field] > max) {
      throw new TypeError(`opencode-trim: invalid ${field}`);
    }
  }
  if (!(result.pressureStartRatio < result.pressureForceRatio && result.pressureForceRatio < result.pressureCriticalRatio)) {
    throw new Error('opencode-trim: pressure ratios must be strictly increasing');
  }
  if (!Array.isArray(result.pruneEligibleTools) || result.pruneEligibleTools.length > 40 ||
    !result.pruneEligibleTools.every((x: unknown) => typeof x === 'string' && simpleTool.test(x))) {
    throw new TypeError('opencode-trim: pruneEligibleTools must contain simple tool names');
  }
}

export function parseOptions(options: Record<string, any> = {}): TrimOptions {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('opencode-trim options must be an object');
  const unknown = Object.keys(options).filter((key) => !Object.hasOwn(DEFAULTS, key) && !EXTRA_OPTION_KEYS.has(key));
  if (unknown.length) throw new Error(`opencode-trim: unknown options: ${unknown.join(', ')}`);
  const result: Record<string, any> = { ...DEFAULTS, ...options };
  applyWindowShorthands(options, result);
  validateScalarOptions(result);
  validateRatioAndToolOptions(result);
  return Object.freeze({
    ...(result as TrimOptions),
    memory: validateMemory(result.memory),
    tui: validateTui(result.tui),
    pruneEligibleTools: Object.freeze([...new Set<string>(result.pruneEligibleTools.map((x: string) => x.toLowerCase()))]),
    filterRules: Object.freeze(validateRules(result.filterRules)),
  });
}

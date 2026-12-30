"use strict"

// Pure formatting and stats-snapshot normalization. No host or I/O access.

const NONE = "—"
const FRESH_RUNNING_MS = 15_000
const FRESH_IDLE_MS = 300_000

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
/** @param {unknown} v @returns {Record<string, any>} */
const obj = (v) => (isObj(v) ? v : {})
/** @param {unknown} v */
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null)
/** @param {unknown} v */
const bool = (v) => (typeof v === "boolean" ? v : null)
/** @param {unknown} v */
const size = (v) => Math.max(0, num(v) ?? 0)
/** @param {unknown} v 0 means the full model limit */
const cap = (v) => (Number.isInteger(v) && /** @type {number} */ (v) >= 0 ? /** @type {number} */ (v) : null)
/** @param {unknown} v */
const ratioCap = (v) => (typeof v === "number" && v >= 0.05 && v <= 1 ? v : null)

/** @param {unknown} value */
function text(value, max = 16) {
  if (typeof value !== "string") return null
  const clean = value.replace(/[^\x20-\x7e]/g, "?").replace(/\s+/g, " ").trim()
  if (!clean) return null
  return clean.length > max ? clean.slice(0, max - 1) + "~" : clean
}

/** @param {unknown} input */
function compact(input) {
  const value = num(input)
  if (value === null) return NONE
  const sign = value < 0 ? "-" : ""
  const abs = Math.abs(value)
  if (abs < 1000) return sign + Math.round(abs)
  if (abs < 1e6) {
    const k = abs / 1000
    const rounded = k < 10 ? Number(k.toFixed(1)) : Math.round(k)
    if (rounded < 1000) return sign + rounded + "k"
  }
  const m = abs / 1e6
  return sign + (m < 10 ? Number(m.toFixed(1)) : Math.round(m)) + "M"
}

/** @param {unknown} input */
const percent = (input) => {
  const ratio = num(input)
  return ratio === null ? NONE : Math.round(ratio * 100) + "%"
}

/** @param {unknown} input */
function age(input) {
  const ms = num(input)
  if (ms === null) return NONE
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  if (seconds < 60) return seconds + "s"
  if (seconds < 3600) return Math.floor(seconds / 60) + "m"
  if (seconds < 86_400) return Math.floor(seconds / 3600) + "h"
  return Math.floor(seconds / 86_400) + "d"
}

const HEALTH = {
  idle: Object.freeze({ variant: /** @type {const} */ ("subtle"), icon: "dash" }),
  healthy: Object.freeze({ variant: /** @type {const} */ ("success"), icon: "circle-check" }),
  caution: Object.freeze({ variant: /** @type {const} */ ("warning"), icon: "warning" }),
  critical: Object.freeze({ variant: /** @type {const} */ ("danger"), icon: "circle-exclamation" }),
}

/** @param {unknown} ratio @param {number} [over] @param {{ start?: unknown, force?: unknown }} [thresholds] */
function health(ratio, over = 0, thresholds) {
  const start = num(thresholds?.start) ?? 0.65
  const force = num(thresholds?.force) ?? 0.85
  const value = num(ratio)
  /** @type {keyof typeof HEALTH} */
  const state =
    value === null ? "idle" : over > 0 || value >= force ? "critical" : value >= start ? "caution" : "healthy"
  return { state, labelKey: `health.${state}`, ...HEALTH[state] }
}

// Whole percentages by largest remainder, so the three segments always total 100.
/** @param {unknown} breakdown */
function shares(breakdown) {
  if (!isObj(breakdown)) return null
  const chars = [size(breakdown.systemChars), size(breakdown.chatChars), size(breakdown.toolChars)]
  const total = chars[0] + chars[1] + chars[2]
  if (total <= 0) return null
  const raw = chars.map((c) => (c / total) * 100)
  const out = raw.map(Math.floor)
  const order = [0, 1, 2].sort((a, b) => raw[b] - out[b] - (raw[a] - out[a]))
  for (let i = 0, left = 100 - out[0] - out[1] - out[2]; i < left; i++) out[order[i]]++
  return { sys: out[0], chat: out[1], tools: out[2] }
}

/** @param {{ now?: unknown } | null | undefined} snapshot @param {unknown} now */
function isStale(snapshot, now, running = false) {
  const at = num(snapshot?.now)
  const current = num(now)
  if (at === null || current === null) return true
  return current - at > (running ? FRESH_RUNNING_MS : FRESH_IDLE_MS)
}

/**
 * @template {string} K @template T
 * @param {Record<string, any>} source @param {K[]} keys @param {(value: unknown) => T} read
 */
const pick = (source, keys, read) =>
  /** @type {Record<K, T>} */ (Object.fromEntries(keys.map((key) => [key, read(source[key])])))

/** @param {Record<string, any>} c */
function normalizeContext(c) {
  const d = c.diagnostics
  return {
    known: c.known === true,
    source: text(c.source),
    media: bool(c.media),
    ...pick(c, ["estimatedTokens", "usableTokens", "limitTokens", "ratio", "charsPerToken", "lastSystemChars"], num),
    breakdown: isObj(c.breakdown) ? pick(c.breakdown, ["systemChars", "chatChars", "toolChars"], size) : null,
    diagnostics: isObj(d)
      ? {
          toolSchemaChars: size(d.toolSchemaChars),
          toolCount: size(d.toolCount),
          topTools: (Array.isArray(d.topTools) ? d.topTools : [])
            .filter((t) => isObj(t) && typeof t.name === "string" && size(t.chars) > 0)
            .slice(0, 3)
            .map((t) => ({ name: text(t.name, 24) ?? "tool", chars: size(t.chars) })),
        }
      : null,
  }
}

/** @param {unknown} t */
function normalizeTame(t) {
  if (!isObj(t) || t.enabled !== true) return null
  return {
    enabled: true,
    mode: t.mode === "active" || t.mode === "observe" ? t.mode : "off",
    health: t.health === "healthy" || t.health === "degraded" ? t.health : "off",
    ...pick(t, ["active", "candidates", "accepted", "rejected", "linked", "conflicts", "logicalBytes"], num),
    ...pick(t, ["gapUnknown", "budgetBlocked", "promptHookRegistered", "streamConnected"], bool),
  }
}

/** @param {Record<string, any>} m */
function normalizeMemory(m) {
  return {
    ...pick(m, ["enabled", "active"], bool),
    error: m.error === null || m.error === undefined || m.error === false ? null : (text(m.error, 20) ?? "error"),
    ...pick(
      m,
      [
        "summaries",
        "searches",
        "searchResults",
        "recalls",
        "recallHits",
        "recallMisses",
        "recallChars",
        "vaultRefs",
        "vaultChars",
        "sessionVaultRefs",
        "sessionPruneDrops",
        "dbBytes",
        "sessionCompactions",
        "sessionCompactionReducedTokens",
        "sessionLastCompactionAt",
        "sessionFirstAt",
        "sessionSavedChars",
        "sessionShellSavedChars",
        "sessionFilterSavedChars",
        "sessionPruneSavedChars",
        "sessionVaultChars",
      ],
      num,
    ),
    tame: normalizeTame(m.tame),
  }
}

/** @param {Record<string, any>} f */
const feature = (f) => ({ known: f.known === true, ...pick(f, ["runs", "changed", "savedChars"], num) })

/** @param {Record<string, any>} s */
function normalizeShell(s) {
  return {
    ...feature(s),
    ...pick(s, ["active", "stale", "duplicateRunning", "failed"], num),
    activeItems: (Array.isArray(s.activeItems) ? s.activeItems : []).slice(0, 3).map((item) => {
      const it = obj(item)
      return {
        label: text(it.label, 28) ?? "shell",
        elapsedMs: size(it.elapsedMs),
        state: it.state === "stale" ? "stale" : "running",
        duplicate: it.duplicate === true,
      }
    }),
  }
}

/** @param {Record<string, any>} p */
function normalizePruning(p) {
  return {
    known: p.known === true,
    ...pick(p, ["calls", "drops", "removedChars", "totalRemovedChars", "totalDrops", "lastAt"], num),
    lastReason: text(p.lastReason, 20),
    allowNewDrops: bool(p.allowNewDrops),
  }
}

/** @param {Record<string, any>} c */
function normalizeCompaction(c) {
  return {
    known: c.known === true,
    running: c.running === true,
    ...pick(
      c,
      [
        "autoEvents",
        "manualEvents",
        "failedEvents",
        "lastAt",
        "beforeTokens",
        "afterTokens",
        "reducedTokens",
        "totalReducedTokens",
        "reducedRatio",
        "afterRatio",
      ],
      num,
    ),
    lastReason: text(c.lastReason, 10),
    verification: text(c.verification),
  }
}

/** @param {unknown} u */
function normalizePluginUpdate(u) {
  if (!isObj(u)) return null
  const current = text(u.current, 32)
  const installKind = u.installKind === "npm" || u.installKind === "source" ? u.installKind : null
  if (!current || !installKind) return null
  const latest = text(u.latest, 32)
  const restartRequired = u.restartRequired === true
  return {
    current,
    latest,
    updateAvailable: u.updateAvailable === true && installKind === "npm" && !!latest && !restartRequired,
    installKind,
    pinnedSpec: text(u.pinnedSpec, 80),
    restartRequired,
    checkedAt: text(u.checkedAt, 32),
  }
}

// Server messages may carry terminal output; toasts show them as one plain line. Non-ASCII text is kept.
/** @param {unknown} value */
function sanitizeToastText(value) {
  if (typeof value !== "string") return ""
  const clean = value
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-_])/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return clean.length > 240 ? clean.slice(0, 239) + "…" : clean
}

/** @param {unknown} raw */
function normalizeSnapshot(raw) {
  if (!isObj(raw)) return null
  const engine = obj(raw.engine)
  return {
    ...pick(raw, ["now", "since", "revision"], num),
    sessionID: typeof raw.sessionID === "string" ? raw.sessionID : null,
    engine: {
      ...pick(engine, ["enabled", "shell", "toolFiltering", "pruning", "compactionInputPruning", "autoCompact"], bool),
      thresholds: pick(obj(engine.thresholds), ["start", "force", "critical"], num),
      pruneSubagents:
        engine.pruneSubagents === "never" || engine.pruneSubagents === "emergency" || engine.pruneSubagents === "always"
          ? engine.pruneSubagents
          : null,
      contextWindowCap: cap(engine.contextWindowCap),
      contextWindowRatioCap: ratioCap(engine.contextWindowRatioCap),
      hasOverrides: bool(engine.hasOverrides),
      memoryEnabled: engine.memoryEnabled === true,
      tameMode: engine.tameMode === "observe" || engine.tameMode === "active" ? engine.tameMode : "off",
      reloadRequired: engine.reloadRequired === true,
    },
    context: normalizeContext(obj(raw.context)),
    shell: normalizeShell(obj(raw.shell)),
    filtering: feature(obj(raw.filtering)),
    pruning: normalizePruning(obj(raw.pruning)),
    cache: { policy: text(obj(raw.cache).policy, 12), hitRate: num(obj(raw.cache).hitRate) },
    compaction: normalizeCompaction(obj(raw.compaction)),
    memory: normalizeMemory(obj(raw.memory)),
    pluginUpdate: normalizePluginUpdate(raw.pluginUpdate),
  }
}

// Only "always" prunes a sub-session like a root session, and only while pruning is on.
/** @param {any} snapshot @param {boolean} isSubsession */
const pruneDisabled = (snapshot, isSubsession) =>
  isSubsession && (snapshot?.engine.pruneSubagents !== "always" || snapshot.engine.pruning === false)

// `native` is the host's own usage ({ tokens, limit }); it wins over the plugin's estimate and works without RPC.
// The usable cap is Trim's pruning budget, so it does not apply to a sub-session Trim leaves alone.
/**
 * @param {any} snapshot
 * @param {{ tokens?: number | null, limit?: number | null }} [native]
 * @param {{ subagent?: boolean }} [options]
 */
function contextUsage(snapshot, native, options = {}) {
  const context = snapshot?.context
  const measured = num(native?.tokens)
  const used = measured ?? (context?.known ? context.estimatedTokens : null)
  const reported = context?.limitTokens ?? null
  const hostLimit = num(native?.limit)
  const uncapped = pruneDisabled(snapshot, options.subagent === true)
  const usable = context?.usableTokens ?? null
  const full =
    (uncapped
      ? (hostLimit ?? reported ?? usable)
      : measured !== null
        ? (hostLimit ?? reported)
        : (reported ?? hostLimit)) || null
  const capped = !uncapped && usable !== null && usable > 0 && full !== null && usable < full
  const limit = capped ? usable : full
  const measurable = used !== null && limit !== null && limit > 0
  return {
    used,
    estimated: measured === null && used !== null,
    limit,
    full,
    capped,
    ratio: measurable ? Math.max(0, used) / limit : (context?.ratio ?? null),
    over: measurable ? Math.max(0, used - limit) : 0,
  }
}

/** @param {(number | null | undefined)[]} values */
const largest = (...values) => {
  const known = /** @type {number[]} */ (values.filter((v) => v !== null && v !== undefined))
  return known.length ? Math.max(...known) : null
}

// Live counters reset on restart and the database outlives them, so each source takes the larger value.
/** @param {any} snapshot */
function stages(snapshot) {
  const memory = snapshot?.memory
  return {
    shell: largest(snapshot?.shell.savedChars, memory?.sessionShellSavedChars),
    filter: largest(snapshot?.filtering.savedChars, memory?.sessionFilterSavedChars),
    prune: largest(snapshot?.pruning.totalRemovedChars ?? snapshot?.pruning.removedChars, memory?.sessionPruneSavedChars),
  }
}

/** @param {number | null | undefined} part @param {number | null | undefined} total whole percentage, or null */
const share = (part, total) =>
  typeof part === "number" && typeof total === "number" && total > 0
    ? Math.min(100, Math.max(0, Math.round((part / total) * 100)))
    : null

/** @param {number | null | undefined} value */
const bytes = (value) => (typeof value === "number" ? `${compact(value)}B` : NONE)

/** @param {any} snapshot */
function savings(snapshot) {
  const memory = snapshot?.memory
  const parts = Object.values(stages(snapshot)).filter((v) => v !== null)
  const sum = parts.length ? parts.reduce((a, b) => (a ?? 0) + (b ?? 0), 0) : null
  const chars = largest(sum, memory?.sessionSavedChars, memory?.sessionVaultChars)
  const raw = snapshot?.context.charsPerToken ?? null
  const calibrated = raw !== null && raw >= 1.5 && raw <= 6
  const divisor = calibrated ? raw : 3
  const tokens = chars === null ? null : Math.round(chars / divisor)
  return { chars, tokens, calibrated, ...Object.fromEntries([["charsPerToken", divisor]]) }
}

module.exports = {
  NONE,
  FRESH_RUNNING_MS,
  FRESH_IDLE_MS,
  compact,
  percent,
  age,
  health,
  shares,
  isStale,
  normalizeSnapshot,
  sanitizeToastText,
  pruneDisabled,
  contextUsage,
  largest,
  stages,
  share,
  bytes,
  savings,
}

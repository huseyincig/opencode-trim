// Pure snapshot normalizer and view-mode helpers for the optional TUI sidebar. No host, server or I/O imports.

export const STORAGE_KEY = "opencode-trim.tui"
export const FRESH_RUNNING_MS = 15_000
export const FRESH_IDLE_MS = 300_000
export const TRIM_VERSION = "0.14.7"

export type TrimViewMode = "collapsed" | "default" | "expanded"
export type HealthState = "healthy" | "caution" | "critical" | "idle"

export interface SidebarBreakdown {
  systemChars: number
  chatChars: number
  toolChars: number
}

export interface BarSegments {
  sys: number
  chat: number
  tools: number
  empty: number
}

export interface CompositionShares {
  known: boolean
  sysPct: number | null
  chatPct: number | null
  toolsPct: number | null
  sysText: string
  chatText: string
  toolsText: string
}

export interface SidebarDetailLine {
  key: string
  parts: string[]
  text: string
  tone: string
  cachePolicy?: string | null
  cacheTone?: string
}

export interface SidebarStatRow {
  key: string
  label: string
  parts: string[]
  value: string
  tone: string
}

export const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v)
export const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)
export const b = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null)
export const s = (v: unknown): string | null => (typeof v === "string" ? v : null)
export const o = (v: unknown): Record<string, any> => (isObj(v) ? v : {})

export function safeText(value: unknown, max: number = 16): string | null {
  if (typeof value !== "string") return null
  const t = value.replace(/[^\x20-\x7e]/g, "?").replace(/\s+/g, " ").trim()
  if (!t) return null
  return t.length > max ? t.slice(0, Math.max(1, max - 1)) + "~" : t
}

export function normalizeEventSessionID(event: any): string | null {
  if (!isObj(event)) return null
  const p = isObj(event.properties) ? event.properties : isObj(event.data) ? event.data : event
  const id = p.sessionID ?? p.sessionId ?? event.sessionID
  return typeof id === "string" && id ? id : null
}

export function normalizeSnapshot(raw: any): any {
  if (!isObj(raw)) return null
  const e = o(raw.engine), c = o(raw.context), sh = o(raw.shell), f = o(raw.filtering)
  const p = o(raw.pruning), ca = o(raw.cache), co = o(raw.compaction), m = o(raw.memory)
  const th = o(e.thresholds)
  const bd = isObj(c.breakdown)
    ? {
        systemChars: Math.max(0, n(c.breakdown.systemChars) ?? 0),
        chatChars: Math.max(0, n(c.breakdown.chatChars) ?? 0),
        toolChars: Math.max(0, n(c.breakdown.toolChars) ?? 0),
      }
    : null
  const diag = isObj(c.diagnostics)
    ? {
        toolSchemaChars: Math.max(0, n(c.diagnostics.toolSchemaChars) ?? 0),
        toolCount: Math.max(0, n(c.diagnostics.toolCount) ?? 0),
        topTools: Array.isArray(c.diagnostics.topTools)
          ? c.diagnostics.topTools
              .slice(0, 3)
              .filter((t: any) => isObj(t) && typeof t.name === "string" && (n(t.chars) ?? 0) > 0)
              .map((t: any) => ({ name: safeText(t.name, 24) ?? "tool", chars: Math.max(0, n(t.chars) ?? 0) }))
          : [],
      }
    : null
  return {
    version: n(raw.version),
    now: n(raw.now),
    sessionID: s(raw.sessionID),
    since: n(raw.since),
    revision: n(raw.revision),
    engine: {
      enabled: b(e.enabled), shell: b(e.shell), toolFiltering: b(e.toolFiltering), pruning: b(e.pruning), compactionInputPruning: b(e.compactionInputPruning),
      autoCompact: b(e.autoCompact),
      thresholds: { start: n(th.start), force: n(th.force), critical: n(th.critical) },
    },
    context: { known: b(c.known) === true, estimatedTokens: n(c.estimatedTokens), estimatedChars: n(c.estimatedChars), usableTokens: n(c.usableTokens), limitTokens: n(c.limitTokens), ratio: n(c.ratio), source: safeText(c.source), media: b(c.media), at: n(c.at), breakdown: bd, diagnostics: diag, lastSystemChars: n(c.lastSystemChars), charsPerToken: n(c.charsPerToken) },
    shell: {
      known: b(sh.known) === true,
      runs: n(sh.runs),
      changed: n(sh.changed),
      savedChars: n(sh.savedChars),
      active: n(sh.active),
      stale: n(sh.stale),
      duplicateRunning: n(sh.duplicateRunning),
      failed: n(sh.failed),
      activeItems: Array.isArray(sh.activeItems)
        ? sh.activeItems.slice(0, 3).map((it: any) => ({
            label: safeText(it?.label, 28) ?? "shell",
            elapsedMs: n(it?.elapsedMs) ?? 0,
            state: it?.state === "stale" ? "stale" : "running",
            duplicate: b(it?.duplicate) === true,
          }))
        : [],
    },
    filtering: { known: b(f.known) === true, runs: n(f.runs), changed: n(f.changed), savedChars: n(f.savedChars) },
    pruning: {
      known: b(p.known) === true,
      calls: n(p.calls),
      drops: n(p.drops),
      removedChars: n(p.removedChars),
      totalDrops: n(p.totalDrops),
      totalRemovedChars: n(p.totalRemovedChars),
      lastReason: safeText(p.lastReason),
      lastAt: n(p.lastAt),
      allowNewDrops: b(p.allowNewDrops),
    },
    cache: { policy: safeText(ca.policy, 12), allowNewDrops: b(ca.allowNewDrops), at: n(ca.at), hitRate: n(ca.hitRate) },
    compaction: {
      known: b(co.known) === true, running: b(co.running), autoEvents: n(co.autoEvents), manualEvents: n(co.manualEvents), failedEvents: n(co.failedEvents),
      lastAt: n(co.lastAt), lastReason: safeText(co.lastReason, 10), beforeTokens: n(co.beforeTokens), afterTokens: n(co.afterTokens), reducedTokens: n(co.reducedTokens),
      totalReducedTokens: n(co.totalReducedTokens),
      beforeChars: n(co.beforeChars), afterChars: n(co.afterChars), reducedChars: n(co.reducedChars), reducedRatio: n(co.reducedRatio),
      afterRatio: n(co.afterRatio), verification: safeText(co.verification, 16),
    },
    memory: {
      enabled: b(m.enabled), active: b(m.active), error: m.error === null || m.error === undefined || m.error === false ? null : safeText(typeof m.error === "string" ? m.error : "error", 20) ?? "error",
      summaries: n(m.summaries), searches: n(m.searches), searchResults: n(m.searchResults),
      recalls: n(m.recalls), recallHits: n(m.recallHits), recallMisses: n(m.recallMisses), recallChars: n(m.recallChars),
      lastSummaryAt: n(m.lastSummaryAt), dbBytes: n(m.dbBytes),
      vaultRefs: n(m.vaultRefs), vaultChars: n(m.vaultChars),
      sessionCompactions: n(m.sessionCompactions), sessionAutoCompactions: n(m.sessionAutoCompactions), sessionManualCompactions: n(m.sessionManualCompactions),
      sessionCompactionReducedTokens: n(m.sessionCompactionReducedTokens),
      sessionLastCompactionAt: n(m.sessionLastCompactionAt), sessionLastCompactionReason: m.sessionLastCompactionReason === "auto" || m.sessionLastCompactionReason === "manual" ? m.sessionLastCompactionReason : null,
      sessionFirstAt: n(m.sessionFirstAt), sessionVaultRefs: n(m.sessionVaultRefs), sessionVaultChars: n(m.sessionVaultChars),
      sessionSavedChars: n(m.sessionSavedChars),
      sessionShellSavedChars: n(m.sessionShellSavedChars),
      sessionFilterSavedChars: n(m.sessionFilterSavedChars),
      sessionPruneSavedChars: n(m.sessionPruneSavedChars),
      sessionPruneDrops: n(m.sessionPruneDrops),
      sessionLastSystemChars: n(m.sessionLastSystemChars),
      tame: m.tame && typeof m.tame === "object" && m.tame.enabled === true
        ? {
            enabled: true,
            mode: m.tame.mode === "active" || m.tame.mode === "observe" ? m.tame.mode : "off",
            health: m.tame.health === "healthy" || m.tame.health === "degraded" ? m.tame.health : "off",
            active: n(m.tame.active) ?? 0,
            candidates: n(m.tame.candidates) ?? 0,
            accepted: n(m.tame.accepted) ?? 0,
            rejected: n(m.tame.rejected) ?? 0,
            linked: n(m.tame.linked) ?? 0,
            conflicts: n(m.tame.conflicts) ?? 0,
            sourceUnavailable: n(m.tame.sourceUnavailable) ?? 0,
            queueDropped: n(m.tame.queueDropped) ?? 0,
            gaps: n(m.tame.gaps) ?? 0,
            logicalBytes: n(m.tame.logicalBytes) ?? 0,
            ...(typeof m.tame.gapUnknown === "boolean" ? { gapUnknown: m.tame.gapUnknown } : {}),
            ...(typeof m.tame.budgetBlocked === "boolean" ? { budgetBlocked: m.tame.budgetBlocked } : {}),
            ...(typeof m.tame.promptHookRegistered === "boolean" ? { promptHookRegistered: m.tame.promptHookRegistered } : {}),
            ...(typeof m.tame.streamConnected === "boolean" ? { streamConnected: m.tame.streamConnected } : {}),
          }
        : null,
    },
  }
}

export function deriveCachePolicy(snapshot: any): string | null {
  const snap = normalizeSnapshot(snapshot)
  if (!snap) return null
  if (snap.cache.policy) return snap.cache.policy
  const allow = snap.cache.allowNewDrops ?? snap.pruning.allowNewDrops
  if (allow === true) return "open"
  if (allow === false) return "stable"
  return null
}

export function isStale(snapshot: any, now: unknown, running: boolean = false): boolean {
  if (!isObj(snapshot)) return true
  const at = n(snapshot.now)
  const t = n(now)
  if (at === null || t === null) return true
  return t - at > (running ? FRESH_RUNNING_MS : FRESH_IDLE_MS)
}

export function normalizeViewMode(stored: any): TrimViewMode {
  if (isObj(stored)) {
    if (stored.mode === "collapsed" || stored.mode === "default" || stored.mode === "expanded") return stored.mode
    if (stored.expanded === true) return "expanded"
    if (stored.expanded === false) return "default"
  }
  return "default"
}

export function nextViewMode(mode: TrimViewMode): TrimViewMode {
  if (mode === "default") return "expanded"
  if (mode === "expanded") return "collapsed"
  return "default"
}

// Structured sidebar view-model builder for Normal & Detail views. No host, server or I/O imports.
import { fmtAge, fmtChars, fmtCount } from "./tui-format.ts"
import {
  deriveCachePolicy,
  isObj,
  n,
  normalizeSnapshot,
  type CompositionShares,
  type HealthState,
  type SidebarBreakdown,
  type SidebarDetailLine,
  type SidebarStatRow,
} from "./tui-snapshot.ts"
import {
  computeBarSegments,
  computeCompositionShares,
  formatSessionCompactSummary,
  historyOf,
  nativeLimitOf,
  nativeOf,
  totalSaved,
} from "./tui-metrics.ts"

type CompSource = { count: number; auto: number; manual: number; failed: number; lastAt: number | null; lastReason: string | null; source: "live" | "history" | "db" | "none" }

function aggregateCompactions(snap: any, options: any) {
  const k = snap?.compaction
  const hostHist = isObj(options?.compactionBreakdown) ? options.compactionBreakdown : historyOf(options)
  const mem = snap?.memory
  const sources: CompSource[] = []
  if (k && (k.running === true || k.known)) {
    const a = k.autoEvents ?? 0
    const mCount = k.manualEvents ?? 0
    sources.push({ count: a + mCount, auto: a, manual: mCount, failed: k.failedEvents ?? 0, lastAt: k.lastAt, lastReason: k.lastReason, source: "live" })
  }
  if (hostHist && ((n(hostHist.total) ?? 0) > 0 || (n(hostHist.failed) ?? 0) > 0)) {
    sources.push({
      count: n(hostHist.total) ?? 0,
      auto: n(hostHist.auto) ?? 0,
      manual: n(hostHist.manual) ?? 0,
      failed: n(hostHist.failed) ?? 0,
      lastAt: n(hostHist.lastAt),
      lastReason: hostHist.lastReason === "auto" || hostHist.lastReason === "manual" ? hostHist.lastReason : null,
      source: "history",
    })
  }
  if (mem && mem.sessionCompactions !== null && mem.sessionCompactions > 0) {
    sources.push({
      count: mem.sessionCompactions,
      auto: mem.sessionAutoCompactions ?? 0,
      manual: mem.sessionManualCompactions ?? 0,
      failed: 0,
      lastAt: mem.sessionLastCompactionAt,
      lastReason: mem.sessionLastCompactionReason,
      source: "db",
    })
  }
  let best: CompSource = { count: 0, auto: 0, manual: 0, failed: 0, lastAt: null, lastReason: null, source: "none" }
  let maxFailed = 0
  let newestAt: number | null = null
  let newestReason: string | null = null
  for (const src of sources) {
    if (src.count > best.count || (src.count === best.count && best.source === "none")) best = src
    if (src.failed > maxFailed) maxFailed = src.failed
    if (src.lastAt !== null && (newestAt === null || src.lastAt > newestAt)) {
      newestAt = src.lastAt
      newestReason = src.lastReason
    }
  }
  return {
    running: k?.running === true,
    count: best.count,
    auto: best.auto,
    manual: best.manual,
    failed: maxFailed,
    lastAt: newestAt ?? best.lastAt,
    lastReason: newestReason ?? best.lastReason,
    source: best.source,
  }
}

function buildSavings(snap: any, mem: any, k: any) {
  const liveSaved = snap ? totalSaved(snap) : null
  const liveDrops = snap?.pruning?.known ? (snap.pruning.totalDrops ?? snap.pruning.drops ?? 0) : 0
  const dbSessSavedChars = mem?.sessionSavedChars ?? 0
  const dbSessPruneDrops = mem?.sessionPruneDrops ?? 0
  const dbSessVaultRefs = mem?.sessionVaultRefs ?? 0
  const dbSessVaultChars = mem?.sessionVaultChars ?? 0
  const effectiveSavedChars = Math.max(liveSaved ?? 0, dbSessSavedChars, dbSessVaultChars)
  const effectiveDrops = Math.max(liveDrops, dbSessPruneDrops)
  const liveCompReduced = Math.max(
    k?.totalReducedTokens ?? 0,
    k?.reducedTokens !== null && k?.reducedTokens !== undefined && k.reducedTokens > 0 ? k.reducedTokens : 0,
  )
  const compReducedTokens = Math.max(liveCompReduced, mem?.sessionCompactionReducedTokens ?? 0)
  let savedText = "saved 0"
  if (effectiveSavedChars > 0) savedText = `saved -${fmtChars(effectiveSavedChars)} chars`
  else if (effectiveDrops > 0) savedText = `saved ${fmtCount(effectiveDrops)} drops`
  else if (dbSessVaultRefs > 0) savedText = `saved ${fmtCount(dbSessVaultRefs)} vault`
  return { effectiveSavedChars, effectiveDrops, dbSessVaultRefs, compReducedTokens, savedText }
}

function buildActivity(comp: any, healthState: any, savedText: string, refNow: number) {
  let activityParts: string[] = []
  let activityTone = "muted"
  if (comp.running) {
    activityParts = ["compacting..."]
    activityTone = "warning"
  } else if (healthState === "critical") {
    activityParts = ["compact recommended"]
    activityTone = "muted"
  } else if (comp.count > 0) {
    activityParts.push(`${fmtCount(comp.count)} compact`)
    if (comp.lastAt !== null) activityParts.push(`${fmtAge(Math.max(0, refNow - comp.lastAt))} ago`)
  } else if (savedText !== "saved 0") {
    activityParts = [savedText]
  } else {
    activityParts = ["idle"]
  }
  return { activityParts, activityTone }
}

interface ContextHead {
  known: boolean
  modelLimit: number | null
  isCapped: boolean
  activeLimit: number | null
  ratio: number | null
  percent: number | null
  over: number
  healthState: HealthState
  healthTone: string
}

function resolveHealthState(snap: any, ratio: number | null, over: number): { healthState: HealthState; healthTone: string } {
  const startThreshold = snap?.engine?.thresholds?.start ?? 0.65
  const forceThreshold = snap?.engine?.thresholds?.force ?? 0.85
  if (ratio !== null) {
    if (over > 0 || ratio >= forceThreshold) return { healthState: "critical", healthTone: "error" }
    if (ratio >= startThreshold) return { healthState: "caution", healthTone: "warning" }
    return { healthState: "healthy", healthTone: "success" }
  }
  return { healthState: "idle", healthTone: "muted" }
}

function resolveContextHead(snap: any, options: any): ContextHead {
  const native = nativeOf(options)
  const nativeLimit = nativeLimitOf(options)
  const c = snap?.context ?? null
  const known = !!(c?.known || native !== null)
  const used = native !== null ? native : (c?.estimatedTokens ?? null)
  const modelLimit = native !== null ? (nativeLimit ?? c?.limitTokens ?? null) : (c?.limitTokens ?? null)
  const usable = c?.usableTokens ?? null
  const isCapped = usable !== null && usable > 0 && modelLimit !== null && modelLimit > 0 && usable < modelLimit
  const activeLimit = isCapped ? usable : modelLimit
  const ratio = known && used !== null && activeLimit !== null && activeLimit > 0
    ? Math.max(0, used) / activeLimit
    : (c?.ratio ?? null)
  const percent = ratio !== null ? Math.min(100, Math.round(ratio * 100)) : null
  const over = known && used !== null && activeLimit !== null && used > activeLimit ? used - activeLimit : 0
  const { healthState, healthTone } = resolveHealthState(snap, ratio, over)
  return { known, modelLimit, isCapped, activeLimit, ratio, percent, over, healthState, healthTone }
}

function buildContextText(head: ContextHead, native: number | null, c: any) {
  const usedText = native !== null ? fmtCount(native) : (c?.estimatedTokens !== null && c?.estimatedTokens !== undefined ? "~" + fmtCount(c.estimatedTokens) : "--")
  const limitText = head.activeLimit !== null && head.activeLimit > 0 ? fmtCount(head.activeLimit) : "--"
  const pairText = head.known && usedText !== "--" ? `${usedText}/${limitText}` : "--"
  const percentText = head.percent !== null ? `${head.percent}%` : "--"
  const modelLimitText = head.modelLimit !== null && head.modelLimit > 0 ? fmtCount(head.modelLimit) : null
  const detailPercent = head.isCapped && modelLimitText ? `${percentText} (${modelLimitText})` : percentText
  const contextParts: string[] = head.known && usedText !== "--"
    ? [`context ${pairText}`, ...(head.percent !== null ? [percentText] : [])]
    : ["context --"]
  const contextDetailParts: string[] = head.known && usedText !== "--"
    ? [`context ${pairText}`, ...(head.percent !== null ? [detailPercent] : [])]
    : ["context --"]
  const contextDetailRowParts: string[] = head.known && usedText !== "--"
    ? [pairText, ...(head.percent !== null ? [detailPercent] : [])]
    : ["--"]
  return { usedText, limitText, pairText, percentText, modelLimitText, contextParts, contextDetailParts, contextDetailRowParts }
}

function buildContextRowParts(head: ContextHead, text: ReturnType<typeof buildContextText>): string[] {
  if (!(head.known && text.usedText !== "--")) return ["--"]
  return [text.pairText, ...(head.percent !== null ? [text.percentText] : [])]
}

function resolveCharsPerToken(c: any): number {
  const rawCpt = c?.charsPerToken
  return rawCpt !== null && rawCpt !== undefined && rawCpt >= 1.5 && rawCpt <= 6.0 ? rawCpt : 3
}

function buildSavedParts(effectiveSavedChars: number, effectiveDrops: number, dbSessVaultRefs: number, charsPerTok: number): string[] {
  if (effectiveSavedChars > 0) {
    if (effectiveSavedChars >= 3000) return [`-${fmtChars(effectiveSavedChars)} chars`, `~${fmtCount(Math.round(effectiveSavedChars / charsPerTok))} tok`]
    return [`-${fmtChars(effectiveSavedChars)} chars`]
  }
  if (effectiveDrops > 0) return [`${fmtCount(effectiveDrops)} drops`]
  if (dbSessVaultRefs > 0) return [`${fmtCount(dbSessVaultRefs)} vault`]
  return ["0"]
}

function buildCompactionRowParts(comp: any, compReducedTokens: number): string[] {
  const compSummary = formatSessionCompactSummary(comp)
  const reclaim = compReducedTokens > 0 && !comp.running
  const label = reclaim ? compSummary.replace(/ compact$/, "") : compSummary
  return [
    label,
    ...(reclaim ? [`-${fmtCount(compReducedTokens)} tok`] : []),
    ...(comp.failed > 0 ? [`${fmtCount(comp.failed)} failed`] : []),
  ]
}

function buildCacheRow(snap: any, effectivePolicy: string, cacheTone: string): SidebarStatRow {
  const rawHit = snap?.cache?.hitRate
  const hitStr = rawHit !== null && rawHit !== undefined && rawHit >= 0 && rawHit <= 1 ? `${Math.round(rawHit * 100)}% hit` : null
  const cacheParts = hitStr ? [effectivePolicy, hitStr] : [effectivePolicy]
  return { key: "cache", label: "Cache", parts: cacheParts, value: cacheParts.join(" | "), tone: cacheTone }
}

function buildNormalRows(head: ContextHead, comp: any, activityParts: string[], activityTone: string, contextShortParts: string[]): SidebarStatRow[] {
  return [
    { key: "context", label: "Context", parts: contextShortParts, value: contextShortParts.join(" | "), tone: head.known ? "base" : "muted" },
    {
      key: "activity",
      label: comp.running || head.healthState === "critical" ? "Status" : comp.count > 0 ? "Compactions" : "Activity",
      parts: activityParts,
      value: activityParts.join(" | "),
      tone: head.healthState === "critical" ? "error" : activityTone,
    },
  ]
}

function buildDetailRows(
  head: ContextHead,
  text: ReturnType<typeof buildContextText>,
  comp: any,
  compRowParts: string[],
  savedParts: string[],
  savedValue: string,
  sessionAge: string | null,
  snap: any,
  effectivePolicy: string | null,
  cacheTone: string,
  memoryRows: SidebarStatRow[],
): SidebarStatRow[] {
  const rows: SidebarStatRow[] = [
    { key: "context", label: "Context", parts: text.contextDetailRowParts, value: text.contextDetailRowParts.join(" | "), tone: head.known ? "base" : "muted" },
    { key: "session", label: "Session", parts: [sessionAge ?? "--"], value: sessionAge ?? "--", tone: sessionAge ? "base" : "muted" },
    {
      key: "compactions",
      label: "Compactions",
      parts: compRowParts,
      value: compRowParts.join(" | "),
      tone: comp.running ? "warning" : comp.failed > 0 && comp.count === 0 ? "error" : comp.count > 0 ? "base" : "muted",
    },
    { key: "saved", label: "Saved", parts: savedParts, value: savedValue, tone: savedValue === "0" ? "muted" : "success" },
  ]
  if (effectivePolicy) rows.push(buildCacheRow(snap, effectivePolicy, cacheTone))
  rows.push(...memoryRows)
  return rows
}

function buildHealthAndHeader(snap: any, options: any, now: number) {
  const refNow = n(now) ?? snap?.now ?? Date.now()
  const c = snap?.context ?? null
  const native = nativeOf(options)
  const head = resolveContextHead(snap, options)
  const text = buildContextText(head, native, c)
  const createdAt = n(options?.sessionCreatedAt) ?? snap?.memory?.sessionFirstAt ?? snap?.since ?? null
  const sessionAge = createdAt !== null && createdAt > 0 ? fmtAge(Math.max(0, refNow - createdAt)) : null
  return { refNow, c, head, text, sessionAge }
}

function buildBudgetSection(snap: any, options: any, c: any): { rawBreakdown: SidebarBreakdown | null; composition: CompositionShares } {
  const knownSysChars = Math.max(0, c?.lastSystemChars ?? snap?.memory?.sessionLastSystemChars ?? 0)
  const messageBreakdown = options?.messageBreakdown
  let fallbackBreakdown: SidebarBreakdown | null = null
  if (isObj(messageBreakdown)) {
    fallbackBreakdown = {
      systemChars: Math.max(knownSysChars, Math.max(0, n(messageBreakdown.systemChars) ?? 0)),
      chatChars: Math.max(0, n(messageBreakdown.chatChars) ?? 0),
      toolChars: Math.max(0, n(messageBreakdown.toolChars) ?? 0),
    }
  } else if (knownSysChars > 0) {
    fallbackBreakdown = { systemChars: knownSysChars, chatChars: 0, toolChars: 0 }
  }
  const rawBreakdown: SidebarBreakdown | null = c?.breakdown ?? fallbackBreakdown
  const composition = computeCompositionShares(rawBreakdown)
  return { rawBreakdown, composition }
}

function buildSessionLine(comp: any, sessionAge: string | null): SidebarDetailLine {
  const sessionParts: string[] = []
  if (sessionAge) sessionParts.push(`session ${sessionAge}`)
  const compSummary = formatSessionCompactSummary(comp)
  if (sessionParts.length) sessionParts.push(compSummary)
  else sessionParts.push(`session --`, compSummary)
  if (comp.failed > 0) sessionParts.push(`${fmtCount(comp.failed)} failed`)
  return { key: "session", parts: sessionParts, text: sessionParts.join(" | "), tone: comp.running ? "warning" : "muted" }
}

function buildSavedLine(snap: any, savedText: string): SidebarDetailLine {
  const pruningOn = snap?.engine?.pruning !== false
  const policy = deriveCachePolicy(snap)
  const showCache = pruningOn && (policy !== null || snap?.pruning?.known === true)
  const effectivePolicy = showCache ? (policy ?? "idle") : null
  const cacheTone = effectivePolicy === "stable" ? "success" : (effectivePolicy === "open" || effectivePolicy === "bust") ? "warning" : "muted"
  const savedLineParts = effectivePolicy ? [savedText, `cache ${effectivePolicy}`] : [savedText]
  return {
    key: "saved",
    parts: [savedText],
    text: savedLineParts.join(" | "),
    tone: "muted",
    cachePolicy: effectivePolicy,
    cacheTone,
  }
}

function buildSavingsAndCacheSection(snap: any, mem: any, k: any, comp: any, sessionAge: string | null, healthState: HealthState, refNow: number) {
  const savings = buildSavings(snap, mem, k)
  const activity = buildActivity(comp, healthState, savings.savedText, refNow)
  const sessionLine = buildSessionLine(comp, sessionAge)
  const savedLine = buildSavedLine(snap, savings.savedText)
  return { savings, sessionLine, savedLine, activityParts: activity.activityParts, activityTone: activity.activityTone }
}

function buildShellRow(snap: any, activeShell: number): SidebarStatRow {
  const firstItem = Array.isArray(snap?.shell?.activeItems) ? snap.shell.activeItems[0] : null
  const fmtSec = (ms: number): string => ms >= 60_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.max(0, Math.round(ms / 1000))}s`
  const shParts = [`${fmtCount(activeShell)} active`]
  if (firstItem) shParts.push(`${firstItem.label} ${fmtSec(firstItem.elapsedMs)}`)
  const hasStale = (snap?.shell?.stale ?? 0) > 0
  return { key: "shell", label: "Shell", parts: shParts, value: shParts.join(" | "), tone: hasStale ? "warning" : "accent" }
}

function buildMemoryRow(mem: any): SidebarStatRow | null {
  if (mem.error) {
    return { key: "memory", label: "Memory", parts: ["error " + mem.error], value: "error " + mem.error, tone: "error" }
  }
  if (mem.enabled === true && mem.active === true) {
    const mVals: string[] = [`${fmtCount(mem.summaries ?? 0)} sum`]
    if (mem.vaultRefs !== null && mem.vaultRefs > 0) mVals.push(`${fmtCount(mem.vaultRefs)} vault`)
    else if (mem.dbBytes !== null) mVals.push(fmtCount(mem.dbBytes).replace(/k$/, "K"))
    if (mem.tame && mem.tame.enabled === true) {
      if (mem.tame.health === "degraded") mVals.push("tame degraded")
      else if (mem.tame.mode === "observe") mVals.push(`tame obs ${fmtCount(mem.tame.accepted)}`)
      else mVals.push(`${fmtCount(mem.tame.active)} mem`)
    }
    return { key: "memory", label: "Memory", parts: mVals, value: mVals.join(" | "), tone: mem.tame?.health === "degraded" ? "warning" : "base" }
  }
  if (mem.enabled === true) {
    return { key: "memory", label: "Memory", parts: ["idle"], value: "idle", tone: "muted" }
  }
  return null
}

function buildMemoryAndShellSection(snap: any, mem: any): { memoryDetailLines: SidebarDetailLine[]; rows: SidebarStatRow[] } {
  const memoryDetailLines: SidebarDetailLine[] = []
  if (mem) {
    if (mem.error) {
      const p = [`memory error ${mem.error}`]
      memoryDetailLines.push({ key: "memory", parts: p, text: p[0], tone: "error" })
    } else if (mem.enabled === true && mem.active === true) {
      const mParts: string[] = [`memory ${fmtCount(mem.summaries ?? 0)} summaries`]
      if (mem.vaultRefs !== null && mem.vaultRefs > 0) mParts.push(`${fmtCount(mem.vaultRefs)} vault`)
      else if (mem.dbBytes !== null) mParts.push(fmtCount(mem.dbBytes).replace(/k$/, "K"))
      memoryDetailLines.push({ key: "memory", parts: mParts, text: mParts.join(" | "), tone: "muted" })
    } else if (mem.enabled === true) {
      memoryDetailLines.push({ key: "memory", parts: ["memory idle"], text: "memory idle", tone: "muted" })
    }
  }
  const rows: SidebarStatRow[] = []
  const activeShell = snap?.shell?.active ?? 0
  if (activeShell > 0) rows.push(buildShellRow(snap, activeShell))
  if (mem) {
    const memoryRow = buildMemoryRow(mem)
    if (memoryRow) rows.push(memoryRow)
  }
  return { memoryDetailLines, rows }
}

export function buildSidebarModel(raw: any, now: number = Date.now(), options: any = {}) {
  const snap = normalizeSnapshot(raw)
  const { refNow, c, head, text, sessionAge } = buildHealthAndHeader(snap, options, now)
  const { rawBreakdown, composition } = buildBudgetSection(snap, options, c)
  const mem = snap?.memory
  const k = snap?.compaction
  const comp = aggregateCompactions(snap, options)
  const section = buildSavingsAndCacheSection(snap, mem, k, comp, sessionAge, head.healthState, refNow)
  const memoryAndShell = buildMemoryAndShellSection(snap, mem)

  const { effectiveSavedChars, effectiveDrops, dbSessVaultRefs, compReducedTokens } = section.savings

  const detailLines: SidebarDetailLine[] = [section.sessionLine, section.savedLine, ...memoryAndShell.memoryDetailLines]

  const contextShortParts = buildContextRowParts(head, text)
  const savedParts = buildSavedParts(effectiveSavedChars, effectiveDrops, dbSessVaultRefs, resolveCharsPerToken(c))
  const savedValue = savedParts.join(" | ")
  const compRowParts = buildCompactionRowParts(comp, compReducedTokens)
  const normalRows = buildNormalRows(head, comp, section.activityParts, section.activityTone, contextShortParts)
  const effectivePolicy = section.savedLine.cachePolicy ?? null
  const cacheTone = section.savedLine.cacheTone ?? "muted"
  const detailRows = buildDetailRows(head, text, comp, compRowParts, savedParts, savedValue, sessionAge, snap, effectivePolicy, cacheTone, memoryAndShell.rows)

  return {
    hasData: snap !== null,
    context: {
      known: head.known,
      percent: head.percent,
      percentText: text.percentText,
      usedText: text.usedText,
      limitText: text.limitText,
      pairText: text.pairText,
      ratio: head.ratio,
      over: head.over,
      isCapped: head.isCapped,
      modelLimitText: text.modelLimitText,
      parts: text.contextParts,
      detailParts: text.contextDetailParts,
    },
    composition,
    health: {
      state: head.healthState,
      label: head.healthState,
      tone: head.healthTone,
    },
    sessionAge,
    activity: {
      parts: section.activityParts,
      text: section.activityParts.join(" | "),
      tone: section.activityTone,
    },
    detailLines,
    normalRows,
    detailRows,
    segments: (width: number) => computeBarSegments(rawBreakdown, width),
  }
}

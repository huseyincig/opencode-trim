// Legacy flat row/section/header builders for TUI compatibility. No host, server or I/O imports.
import { fmtAge, fmtChars, fmtCount, fmtPercent } from "./tui-format.ts"
import { TRIM_VERSION, deriveCachePolicy, normalizeSnapshot } from "./tui-snapshot.ts"
import { contextMetrics, historyOf, nativeLimitOf, nativeOf, totalSaved } from "./tui-metrics.ts"

export const SECTION_TITLES: Record<string, string> = { context: "Context", optimization: "Optimization", compaction: "Compaction", memory: "Memory" }

function contextRows(row: any, snap: any, native: any, nativeLimit: any): void {
  const c = snap.context
  const cm = contextMetrics(snap, native, nativeLimit)
  if (!(c.known || native !== null)) return
  const est = native !== null ? fmtCount(native) : c.estimatedTokens !== null ? "~" + fmtCount(c.estimatedTokens) : "--"
  const limV = native !== null ? (nativeLimit ?? c.limitTokens) : c.limitTokens
  const lim = limV !== null && limV > 0 ? fmtCount(limV) : "--"
  const pct = cm ? cm.percent + "%" : "--"
  row("context", "ctx", pct, est === "--" ? "--" : `${est}/${lim}`, !cm ? "muted" : cm.over ? "warning" : "base")
  if (cm && cm.over) row("context", "over", "over", (native !== null ? "" : "~") + fmtCount(cm.over), "warning")
}

function optimizationRows(row: any, snap: any): void {
  const act = (k: boolean, runs: number | null, unit: string, sav: number | null): string | null => {
    if (!k || !runs) return null
    return `${fmtCount(runs)} ${unit}` + (sav ? " -" + fmtChars(sav) : "")
  }
  const sh = act(snap.shell.known, snap.shell.runs, "runs", snap.shell.savedChars)
  if (sh) row("optimization", "shell", "shell", sh)
  const fi = act(snap.filtering.known, snap.filtering.runs, "runs", snap.filtering.savedChars)
  if (fi) row("optimization", "filter", "filter", fi)
  const pr = act(snap.pruning.known, snap.pruning.drops, "drops", snap.pruning.removedChars)
  if (pr) row("optimization", "prune", "prune", pr)
  const policy = deriveCachePolicy(snap)
  if (policy) row("optimization", "cache", "cache", policy)
  else if (snap.pruning.known && snap.pruning.calls) row("optimization", "cache", "cache", "--", "muted")
}

function compactionRows(row: any, snap: any, options: any): void {
  const k = snap.compaction
  const ck = k.known
  if (k.running === true) row("compaction", "running", "compact", "running", "warning")
  else if (ck) {
    const parts = []
    if (k.autoEvents) parts.push(`${fmtCount(k.autoEvents)} auto`)
    if (k.manualEvents) parts.push(`${fmtCount(k.manualEvents)} manual`)
    row("compaction", "compact", "compact", parts.length ? parts.join(" / ") : "idle", parts.length ? "base" : "muted")
  }
  if (ck && k.failedEvents) row("compaction", "failed", "failed", fmtCount(k.failedEvents), "error")
  if (ck && k.lastAt !== null) {
    const age = snap.now !== null ? fmtAge(snap.now - k.lastAt) : "--"
    row("compaction", "last", "last", `${age} ago${k.lastReason ? " " + k.lastReason : ""}`)
  }
  if (ck && k.beforeChars !== null && k.afterChars !== null) {
    const ratio = k.reducedRatio ?? (k.beforeChars > 0 ? (k.beforeChars - k.afterChars) / k.beforeChars : null)
    row("compaction", "reduced", "reduced", `${fmtPercent(ratio)}* ~${fmtChars(k.beforeChars)} -> ${fmtChars(k.afterChars)}`)
  }
  const hist = historyOf(options)
  if (!ck && k.running !== true && hist) {
    row("compaction", "compact", "compact", `${fmtCount(hist.total)} archived`, hist.total ? "base" : "muted")
    if (hist.failed) row("compaction", "failed", "failed", fmtCount(hist.failed), "error")
    if (hist.lastAt !== null) {
      const ref = snap.now ?? Date.now()
      row("compaction", "last", "last", `${fmtAge(Math.max(0, ref - hist.lastAt))} ago${hist.lastReason ? " " + hist.lastReason : ""}`)
    }
  }
}

function memoryRows(row: any, snap: any): void {
  const m = snap.memory
  if (m.error) row("memory", "mem", "memory", "error " + m.error, "error")
  else if (m.enabled === false) row("memory", "mem", "memory", "off", "muted")
  else if (m.enabled === true && m.active === true) {
    const parts = []
    if (m.searches !== null) parts.push(`${fmtCount(m.searches)} searches`)
    if (m.dbBytes !== null) parts.push(fmtCount(m.dbBytes).replace(/k$/, "K"))
    row("memory", "mem", `${fmtCount(m.summaries ?? 0)} summaries`, parts.join(" | "))
  } else if (m.enabled === true) row("memory", "mem", "memory", "idle", "muted")
  else row("memory", "mem", "memory", "--", "muted")
}

export function buildRows(raw: any, now: number = Date.now(), options: any = {}): any[] {
  const native = nativeOf(options)
  const nativeLimit = nativeLimitOf(options)
  const snap = normalizeSnapshot(raw)
  const rows: any[] = []
  const row = (section: string, key: string, label: string, value: string, tone: string = "base", extra: { line?: string } = {}) =>
    rows.push({ section, key, kind: "stat", label, value, text: value, tone, line: extra.line ?? (label + " " + value).trim() })
  if (!snap) {
    row("context", "ctx", "--", "--", "muted", { line: "-- --" })
    return rows
  }
  contextRows(row, snap, native, nativeLimit)
  optimizationRows(row, snap)
  compactionRows(row, snap, options)
  memoryRows(row, snap)
  return rows
}

export function buildSections(raw: any, now: number = Date.now(), options: any = {}): any[] {
  const rows = buildRows(raw, now, options)
  const snap = normalizeSnapshot(raw)
  const out = []
  for (const key of Object.keys(SECTION_TITLES)) {
    const r = rows.filter((x) => x.section === key)
    const bare = key === "memory" && !(snap && snap.memory.enabled === true && snap.memory.active === true && !snap.memory.error)
    if (r.length) out.push({ key, title: bare ? null : SECTION_TITLES[key], rows: r })
  }
  return out
}

function collapsedMetrics(raw: any, options: any = {}): string {
  const snap = normalizeSnapshot(raw)
  if (!snap) return "--"
  const cm = contextMetrics(snap, nativeOf(options), nativeLimitOf(options))
  const parts = [cm ? cm.percent + "%" : "--"]
  const t = totalSaved(snap)
  if (t) parts.push("-" + fmtChars(t))
  if (snap.pruning.known && snap.pruning.drops) parts.push(fmtCount(snap.pruning.drops))
  const m = snap.memory
  if (m.error) parts.push("mem err")
  else if (m.enabled === false) parts.push("mem off")
  else if (m.enabled === true && m.active === true && m.summaries) parts.push("mem " + fmtCount(m.summaries))
  return parts.join(" | ")
}

export function buildHeader(raw: any, { expanded = false, stale = false, nativeTokens = null, nativeLimitTokens = null }: { expanded?: boolean; stale?: boolean; nativeTokens?: number | null; nativeLimitTokens?: number | null } = {}) {
  const hasData = normalizeSnapshot(raw) !== null
  return {
    title: `${expanded ? "-" : "+"} trim v${TRIM_VERSION}`,
    summary: expanded ? "" : collapsedMetrics(raw, { nativeTokens, nativeLimitTokens }),
    marker: !hasData ? "?" : stale ? "!" : "",
  }
}

export function collapsedSummary(raw: any, { stale = false, nativeTokens = null, nativeLimitTokens = null }: { stale?: boolean; nativeTokens?: number | null; nativeLimitTokens?: number | null } = {}) {
  return `+ trim ${collapsedMetrics(raw, { nativeTokens, nativeLimitTokens })}${stale ? "!" : ""}`
}

export function buildCollapsedRows(raw: any, options: any = {}): any[] {
  const snap = normalizeSnapshot(raw)
  const native = nativeOf(options)
  const nativeLimit = nativeLimitOf(options)
  const rows = []
  if (!snap) {
    rows.push({ key: "ctx", label: "Context", value: "--", tone: "muted" })
    rows.push({ key: "saved", label: "Savings", value: "Idle", tone: "muted" })
    return rows
  }
  const c = snap.context
  const cm = contextMetrics(snap, native, nativeLimit)
  if (c.known || native !== null) {
    const est = native !== null ? fmtCount(native) : c.estimatedTokens !== null ? "~" + fmtCount(c.estimatedTokens) : "--"
    const limV = native !== null ? (nativeLimit ?? c.limitTokens) : c.limitTokens
    const lim = limV !== null && limV > 0 ? fmtCount(limV) : "--"
    const pct = cm ? cm.percent + "%" : "--"
    const ctxTone = !cm ? "muted" : cm.over ? "warning" : cm.percent >= 85 ? "warning" : "base"
    rows.push({ key: "ctx", label: "Context", value: est === "--" ? pct : `${pct} (${est}/${lim})`, tone: ctxTone })
  } else {
    rows.push({ key: "ctx", label: "Context", value: "--", tone: "muted" })
  }
  const saved = totalSaved(snap)
  const drops = snap.pruning.known ? snap.pruning.drops : null
  if (saved || drops) {
    const parts = []
    if (saved) parts.push("-" + fmtChars(saved))
    if (drops) parts.push(`${fmtCount(drops)} drops`)
    rows.push({ key: "saved", label: "Savings", value: parts.join(" | "), tone: "success" })
  } else {
    rows.push({ key: "saved", label: "Savings", value: "Idle", tone: "muted" })
  }
  const m = snap.memory
  if (m.error) rows.push({ key: "mem", label: "Memory", value: "error " + m.error, tone: "error" })
  else if (m.enabled === true && m.active === true) {
    rows.push({ key: "mem", label: "Memory", value: `${fmtCount(m.summaries ?? 0)} summaries`, tone: "base" })
  }
  return rows
}

export function headerText(stale: boolean = false): string {
  return stale ? "- trim !" : "- trim"
}

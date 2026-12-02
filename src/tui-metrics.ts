// Pure host-message measurement, compaction breakdown, and composition-bar math for the TUI. No host, server or I/O imports.
import { fmtCount } from "./tui-format.ts"
import { isObj, n, o, type BarSegments, type CompositionShares, type SidebarBreakdown } from "./tui-snapshot.ts"

// Native OpenCode usage: last assistant message with tokens after the last completed compaction.
export function nativeContextTokens(messages: unknown): number | null {
  if (!Array.isArray(messages)) return null
  let start = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (isObj(m) && m.type === "compaction" && m.status === "completed") { start = i + 1; break }
  }
  for (let i = messages.length - 1; i >= start; i--) {
    const m = messages[i]
    if (!isObj(m) || m.type !== "assistant" || !isObj(m.tokens)) continue
    const input = n(m.tokens.input)
    if (input === null) continue
    const cacheRead = isObj(m.tokens.cache) ? Math.max(0, n(m.tokens.cache.read) ?? 0) : 0
    const cacheWrite = isObj(m.tokens.cache) ? Math.max(0, n(m.tokens.cache.write) ?? 0) : 0
    return Math.max(0, input + cacheRead + cacheWrite)
  }
  return null
}

// Persisted compaction messages in the loaded session list: read-only history for when live stats were reset.
export function compactionHistory(messages: unknown): { total: number; failed: number; lastAt: number | null; lastReason: string | null } | null {
  if (!Array.isArray(messages)) return null
  let total = 0, failed = 0, newest: { at: number | null; reason: string | null } | null = null
  for (const m of messages) {
    if (!isObj(m) || m.type !== "compaction") continue
    if (m.status === "failed") { failed++; continue }
    if (m.status !== "completed") continue
    total++
    const t = o(m.time)
    const at = n(t.completed) ?? n(t.created)
    if (newest === null || (at !== null && (newest.at === null || at > newest.at))) newest = { at, reason: m.reason === "auto" || m.reason === "manual" ? m.reason : null }
  }
  if (total === 0 && failed === 0) return null
  return { total, failed, lastAt: newest ? newest.at : null, lastReason: newest ? newest.reason : null }
}

export function historyOf(options: any) {
  const h = isObj(options) && isObj(options.compactionHistory) ? options.compactionHistory : null
  if (!h) return null
  const total = n(h.total) ?? 0, failed = n(h.failed) ?? 0
  return total > 0 || failed > 0 ? { total, failed, lastAt: n(h.lastAt), lastReason: h.lastReason === "auto" || h.lastReason === "manual" ? h.lastReason : null } : null
}

export function nativeOf(options: any): number | null {
  return isObj(options) ? n(options.nativeTokens) : null
}

export function nativeLimitOf(options: any): number | null {
  const v = isObj(options) ? n(options.nativeLimitTokens) : null
  return v !== null && v > 0 ? v : null
}

// Single denominator: full model window (limitTokens). Native usage wins over the estimate. Returns null when unknown.
export function contextMetrics(snap: any, native: number | null = null, nativeLimit: number | null = null) {
  const c = snap.context
  const used = native !== null ? native : c.estimatedTokens
  const lim = native !== null ? (nativeLimit ?? c.limitTokens) : c.limitTokens
  if ((native === null && !c.known) || used === null || lim === null || lim <= 0) return null
  const raw = Math.max(0, used) / lim
  return { percent: Math.min(100, Math.round(raw * 100)), over: used > lim ? used - lim : 0, limit: lim }
}

export function totalSaved(snap: any): number | null {
  const pruneSaved = snap.pruning.totalRemovedChars ?? snap.pruning.removedChars
  const parts: Array<[boolean, number | null]> = [[snap.shell.known, snap.shell.savedChars], [snap.filtering.known, snap.filtering.savedChars], [snap.pruning.known, pruneSaved]]
  let sum = 0, any = false
  for (const [k, v] of parts) if (k && v !== null) { sum += v; any = true }
  return any ? sum : null
}

function apportionThree(a: number, b: number, c: number, totalSlots: number, minNonZero: boolean = false): [number, number, number] {
  const sum = a + b + c
  if (sum <= 0 || totalSlots <= 0) return [0, 0, 0]
  const raw = [(a / sum) * totalSlots, (b / sum) * totalSlots, (c / sum) * totalSlots]
  const out: [number, number, number] = [Math.floor(raw[0]), Math.floor(raw[1]), Math.floor(raw[2])]
  if (minNonZero && totalSlots >= 3) {
    if (a > 0 && out[0] === 0) out[0] = 1
    if (b > 0 && out[1] === 0) out[1] = 1
    if (c > 0 && out[2] === 0) out[2] = 1
  }
  let cur = out[0] + out[1] + out[2]
  while (cur > totalSlots) {
    let maxIdx = 0
    if (out[1] > out[maxIdx]) maxIdx = 1
    if (out[2] > out[maxIdx]) maxIdx = 2
    out[maxIdx]--
    cur--
  }
  const rem: Array<[0 | 1 | 2, number]> = [
    [0, raw[0] - out[0]],
    [1, raw[1] - out[1]],
    [2, raw[2] - out[2]],
  ]
  rem.sort((x, y) => y[1] - x[1])
  let idx = 0
  while (cur < totalSlots) {
    out[rem[idx % 3][0]]++
    cur++
    idx++
  }
  return out
}

export function computeBarSegments(breakdown: SidebarBreakdown | null, width: number = 32): BarSegments {
  const w = Number.isInteger(width) && width > 0 ? width : 32
  const sysC = breakdown ? Math.max(0, breakdown.systemChars) : 0
  const chatC = breakdown ? Math.max(0, breakdown.chatChars) : 0
  const toolC = breakdown ? Math.max(0, breakdown.toolChars) : 0
  if (sysC + chatC + toolC <= 0) return { sys: 0, chat: 0, tools: 0, empty: w }
  const [sys, chat, tools] = apportionThree(sysC, chatC, toolC, w, true)
  return { sys, chat, tools, empty: 0 }
}

export function computeCompositionShares(breakdown: SidebarBreakdown | null): CompositionShares {
  const sysC = breakdown ? Math.max(0, breakdown.systemChars) : 0
  const chatC = breakdown ? Math.max(0, breakdown.chatChars) : 0
  const toolC = breakdown ? Math.max(0, breakdown.toolChars) : 0
  if (sysC + chatC + toolC <= 0) {
    return { known: false, sysPct: null, chatPct: null, toolsPct: null, sysText: "--", chatText: "--", toolsText: "--" }
  }
  const [sysPct, chatPct, toolsPct] = apportionThree(sysC, chatC, toolC, 100, false)
  return {
    known: true,
    sysPct,
    chatPct,
    toolsPct,
    sysText: `${sysPct}%`,
    chatText: `${chatPct}%`,
    toolsText: `${toolsPct}%`,
  }
}

export function formatSessionCompactSummary(info: { running: boolean; count: number; auto: number; manual: number; failed: number; source: string }): string {
  if (info.running) return "compacting..."
  if (info.count <= 0 && info.failed <= 0) return "0 compact"
  if (info.auto > 0 && info.manual > 0) return `${fmtCount(info.auto)} auto, ${fmtCount(info.manual)} manual`
  if (info.auto > 0 && info.auto === info.count) return `${fmtCount(info.count)} auto compact`
  if (info.manual > 0 && info.manual === info.count) return `${fmtCount(info.count)} manual compact`
  if (info.source === "history" || info.source === "db") return `${fmtCount(info.count)} archived compact`
  return `${fmtCount(info.count)} compact`
}

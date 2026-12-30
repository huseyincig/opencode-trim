"use strict"

// Synchronous presentation for the Trim panel. Every call builds new nodes; nothing here reads the host.

const ui = require("@opencode/ui")
const format = require("./format.js")

const VERSION = "0.15.0"

/** @typedef {(key: string, args?: Record<string, any>) => string} Translate */

const HEADING = Object.freeze({ size: 15, weight: /** @type {const} */ ("semibold"), color: /** @type {const} */ ("text-strong") })
const SECTION = Object.freeze({ size: 13, weight: /** @type {const} */ ("semibold"), color: /** @type {const} */ ("text-strong") })
const METRIC = Object.freeze({ size: 13, weight: /** @type {const} */ ("semibold"), color: /** @type {const} */ ("text-strong"), mono: true, truncate: true })
const BODY = Object.freeze({ size: 12, color: /** @type {const} */ ("text-base"), wrap: true })
const VALUE = Object.freeze({ size: 12, color: /** @type {const} */ ("text-strong"), mono: true, tabular: true, noWrap: true })
const LABEL = Object.freeze({ size: 11, color: /** @type {const} */ ("text-weak"), truncate: true })
const HINT = Object.freeze({ size: 11, color: /** @type {const} */ ("text-weak"), wrap: true })
const MICRO = Object.freeze({ size: 10, color: /** @type {const} */ ("text-weak"), mono: true, truncate: true })

const FULL = Object.freeze({ w: /** @type {const} */ ("full"), minW: 0, clip: true })
const FLEX = Object.freeze({ grow: 1, shrink: true, minW: 0, clip: true })
const CARD = Object.freeze({ ...FULL, fill: /** @type {const} */ ("surface-1"), border: /** @type {const} */ ("border-weak"), radius: 10, pad: 10, gap: 8 })
const TILE = Object.freeze({ minW: 0, clip: true, fill: /** @type {const} */ ("surface-2"), radius: 8, pad: 8, gap: 2 })
const LINE = Object.freeze({ ...FULL, gap: 8, align: /** @type {const} */ ("center") })

const SEGMENTS = Object.freeze(
  /** @type {const} */ ([
    ["sys", "context.system", "accent"],
    ["chat", "context.chat", "status-info"],
    ["tools", "context.tools", "status-success"],
  ]),
)

const CACHE_KEYS = /** @type {Record<string, string>} */ ({
  stable: "cache.stable",
  deferred: "cache.deferred",
  bust: "cache.rebuilt",
  off: "cache.off",
})

/** @param {number} width */
const layoutFor = (width) => ({
  compact: width < 380,
  wide: width >= 860,
  kpiColumns: width >= 540 ? 4 : 2,
})

/** @param {string} label @param {string | number} value @param {string} [key] */
const line = (label, value, key) =>
  ui.row(LINE, { key }, [ui.box(FLEX, [ui.text(label, LABEL)]), ui.text(value, VALUE)])

/** @param {any} model */
function header(model) {
  const { T, health, layout } = model
  const flushDisabled = model.flushDisabled
  const action = (/** @type {string} */ key, /** @type {string} */ icon, /** @type {boolean} */ disabled, /** @type {() => void} */ onPress) => {
    const label = T(`action.${key}`)
    const help = T(key === "flush" && model.snapshot?.engine.pruning === false ? "flush.disabled" : `action.${key}Tooltip`)
    return layout.compact
      ? ui.iconButton({ key, icon, label, help, disabled, onPress })
      : ui.button({ key, icon, text: label, help, disabled, onPress, size: "small", variant: "ghost" })
  }
  return ui.row({ ...FULL, key: "header", pad: 10, gap: 6, align: "center" }, [
    ui.row({ ...FLEX, gap: 6, align: "center" }, [ui.text(T("panel.title"), HEADING), ui.text(`v${VERSION}`, MICRO)]),
    ui.badge({ key: "health", text: T(health.labelKey), variant: health.variant, icon: health.icon }),
    model.stale ? ui.badge({ key: "stale", text: T("badge.stale"), variant: "warning", icon: "clock" }) : null,
    action("refresh", "refresh", !model.sid, model.onRefresh),
    action("flush", "reset", flushDisabled, model.onFlush),
  ])
}

/** @param {any} model */
function statusStrip(model) {
  const { T, status, snapshot } = model
  const key =
    status === "unavailable"
      ? "state.rpcUnavailable"
      : status === "error"
        ? "state.rpcError"
        : snapshot
          ? null
          : status === "loading"
            ? "state.loading"
            : "state.notLoaded"
  if (!key && !model.notice) return null
  const failed = status === "error" || status === "unavailable"
  return ui.col({ ...CARD, key: "status", gap: 4, role: "status", fill: failed ? "status-warning-bg" : "surface-1" }, [
    key ? ui.row(LINE, [ui.icon(failed ? "warning" : "info"), ui.box(FLEX, [ui.text(T(key), BODY)])]) : null,
    model.notice ? ui.text(T(model.notice), HINT) : null,
  ])
}

/** @param {any} model */
function contextCard(model) {
  const { T, usage, snapshot, health } = model
  const shares = format.shares(snapshot?.context.breakdown)
  const thresholds = snapshot?.engine.thresholds
  const auto = snapshot?.engine.autoCompact
  return ui.col({ ...CARD, key: "context" }, [
    ui.row(LINE, [
      ui.box(FLEX, [ui.text(T("context.title"), SECTION)]),
      usage.estimated ? ui.badge({ text: T("context.estimated"), variant: "subtle" }) : null,
    ]),
    ui.row({ ...LINE, wrap: true }, [
      ui.text(`${format.compact(usage.used)} / ${format.compact(usage.limit)}`, METRIC),
      ui.text(format.percent(usage.ratio), VALUE),
      usage.capped ? ui.text(T("context.fullLimit", { limit: format.compact(usage.full) }), HINT) : null,
    ]),
    usage.ratio === null
      ? null
      : ui.progressBar({
          value: Math.min(100, Math.round(usage.ratio * 100)),
          tone: health.variant === "subtle" ? "neutral" : health.variant,
          label: `${T("context.title")} ${format.percent(usage.ratio)}`,
          w: "full",
        }),
    shares
      ? ui.row(
          { ...FULL, key: "composition", h: 8, radius: 4, fill: "surface-3" },
          SEGMENTS.map(([part, name, color]) =>
            ui.box({ key: `segment-${part}`, w: `${shares[part]}%`, h: 8, fill: color, label: `${T(name)} ${shares[part]}%` }),
          ),
        )
      : null,
    shares
      ? ui.row(
          { ...FULL, gap: 10, wrap: true },
          SEGMENTS.map(([part, name, color]) =>
            ui.row({ key: `legend-${part}`, gap: 4, align: "center" }, [
              ui.box({ w: 8, h: 8, radius: 2, fill: color }),
              ui.text(T(name), LABEL),
              ui.text(`${shares[part]}%`, MICRO),
            ]),
          ),
        )
      : null,
    thresholds
      ? ui.text(
          T("context.thresholds", {
            start: format.percent(thresholds.start),
            force: format.percent(thresholds.force),
            critical: format.percent(thresholds.critical),
          }),
          HINT,
        )
      : null,
    auto === true || auto === false ? ui.text(T(auto ? "context.autoCompactOn" : "context.autoCompactOff"), HINT) : null,
  ])
}

/** @param {string} key @param {string} title @param {string} value @param {string} detail */
const tile = (key, title, value, detail) =>
  ui.col(TILE, { key, help: detail }, [ui.text(title, LABEL), ui.text(value, METRIC), ui.text(detail, MICRO)])

/** @param {(number | null | undefined)[]} values */
const largest = (...values) => {
  const known = /** @type {number[]} */ (values.filter((v) => typeof v === "number"))
  return known.length ? Math.max(...known) : null
}

/** @param {any} model */
function kpis(model) {
  const { T, snapshot, layout } = model
  const { compaction, memory, cache, context } = snapshot
  const saved = format.savings(snapshot)
  const live = compaction.known ? (compaction.autoEvents ?? 0) + (compaction.manualEvents ?? 0) : null
  const count = largest(live, memory.sessionCompactions)
  const reduced = largest(compaction.totalReducedTokens ?? compaction.reducedTokens, memory.sessionCompactionReducedTokens)
  const lastAt = largest(compaction.lastAt, memory.sessionLastCompactionAt)
  const since = memory.sessionFirstAt ?? snapshot.since
  const elapsed = (/** @type {number | null} */ at) => (at === null || snapshot.now === null ? null : snapshot.now - at)
  const cacheKey = CACHE_KEYS[cache.policy]
  return ui.box({ ...FULL, key: "kpis", cols: layout.kpiColumns, gap: 8 }, [
    tile(
      "saved",
      T("kpi.saved"),
      format.compact(saved.chars),
      T("kpi.savedDetail", { tokens: format.compact(saved.tokens) }),
    ),
    tile(
      "cache",
      T("kpi.cache"),
      cacheKey ? T(cacheKey) : format.NONE,
      T("kpi.cacheHit", { rate: format.percent(cache.hitRate) }),
    ),
    tile(
      "compactions",
      T("kpi.compactions"),
      format.compact(count),
      T("kpi.compactionsDetail", { tokens: format.compact(reduced), age: format.age(elapsed(lastAt)) }),
    ),
    tile(
      "session",
      T("kpi.session"),
      format.age(elapsed(since)),
      T("kpi.ratio", { value: context.charsPerToken === null ? format.NONE : context.charsPerToken.toFixed(1) }),
    ),
  ])
}

/** @param {number | null} bytes */
const size = (bytes) => (bytes === null ? format.NONE : `${format.compact(bytes)}B`)

/** @param {any} model */
function memoryCard(model) {
  const { T, snapshot } = model
  const memory = snapshot?.memory
  if (!memory || (memory.enabled !== true && !memory.error)) return null
  const tame = memory.tame
  const warnings = tame
    ? [
        tame.gapUnknown === true && "gap",
        tame.budgetBlocked === true && "budget",
        tame.promptHookRegistered === false && "noPromptHook",
        tame.streamConnected === false && "streamDown",
      ].filter((w) => typeof w === "string")
    : []
  return ui.col({ ...CARD, key: "memory" }, [
    ui.text(T("memory.title"), SECTION),
    memory.error ? ui.text(T("memory.error", { error: memory.error }), BODY, { color: "status-danger" }) : null,
    line(T("memory.summaries"), format.compact(memory.summaries)),
    line(T("memory.vaultRefs"), format.compact(memory.vaultRefs)),
    line(T("memory.dbSize"), size(memory.dbBytes)),
    tame ? ui.divider() : null,
    tame
      ? ui.row({ ...LINE, key: "tame", wrap: true, gap: 6 }, [
          ui.text(T("tame.title"), LABEL),
          ui.badge({ text: T(`tame.${tame.mode}`), variant: "neutral" }),
          tame.health === "off"
            ? null
            : ui.badge({
                text: T(`tame.${tame.health}`),
                variant: tame.health === "healthy" ? "success" : "warning",
                icon: tame.health === "healthy" ? "circle-check" : "warning",
              }),
          tame.active === null
            ? null
            : ui.badge({ text: T("tame.activeCount", { total: format.compact(tame.active) }), variant: "subtle" }),
          ...warnings.map((w) =>
            ui.badge({ key: `warning-${w}`, text: T(`tame.warning.${w}`), variant: "warning", icon: "warning" }),
          ),
        ])
      : null,
  ])
}

/** @param {any} model */
function detailsBody(model) {
  const { T, snapshot } = model
  const context = snapshot.context
  const diagnostics = context.diagnostics
  const systemChars = context.breakdown?.systemChars ?? context.lastSystemChars
  if (!diagnostics && systemChars === null) return [ui.text(T("details.empty"), HINT)]
  return [
    ui.col({ ...FULL, gap: 4, pad: 4 }, [
      diagnostics?.topTools.length ? ui.text(T("details.topTools"), SECTION) : null,
      ...(diagnostics?.topTools ?? []).map((/** @type {any} */ tool, /** @type {number} */ i) =>
        line(tool.name, format.compact(tool.chars), `tool-${i}`),
      ),
      ui.text(T("details.overhead"), SECTION),
      line(T("details.systemChars"), format.compact(systemChars)),
      line(T("details.schemaChars"), format.compact(diagnostics?.toolSchemaChars)),
      line(T("details.toolCount"), format.compact(diagnostics?.toolCount)),
    ]),
  ]
}

/** @param {any} model */
const details = (model) =>
  ui.collapsible(
    { ...FULL, key: "details", title: model.T("details.title"), open: model.detailsOpen, onToggle: model.onToggle },
    model.detailsOpen ? detailsBody(model) : [],
  )

/** @param {any} model */
function body(model) {
  const { snapshot, layout } = model
  if (!model.sid) return [ui.box({ ...FULL, key: "empty", pad: 24, center: true }, [ui.text(model.T("state.noSession"), HINT)])]
  const primary = [contextCard(model), snapshot ? kpis(model) : null]
  const secondary = snapshot ? [memoryCard(model), details(model)] : []
  if (!layout.wide || !snapshot) return [statusStrip(model), ...primary, ...secondary]
  return [
    statusStrip(model),
    ui.row({ ...FULL, key: "columns", gap: 10, align: "start" }, [
      ui.col({ ...FLEX, gap: 10 }, primary),
      ui.col({ ...FLEX, gap: 10 }, secondary),
    ]),
  ]
}

/** @param {any} input */
function panel(input) {
  const model = { ...input, layout: layoutFor(input.width) }
  return ui.col({ ...FULL, h: "full", fill: "bg-base" }, [
    header(model),
    ui.divider(),
    ui.col({ ...FULL, key: "scroll", grow: 1, minH: 0, scrollY: true, pad: 10, gap: 10 }, body(model)),
  ])
}

module.exports = { VERSION, layoutFor, panel }

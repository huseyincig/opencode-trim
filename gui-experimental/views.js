"use strict"

// Synchronous presentation for the Trim panel and header slot. Every call builds new nodes; nothing here reads the host.

const ui = require("@opencode/ui")
const format = require("./format.js")

const VERSION = "0.15.4"

/** @typedef {(key: string, args?: Record<string, any>) => string} Translate */
/** @typedef {import("@opencode/ui").BadgeProps["variant"]} BadgeVariant */

const HEADING = Object.freeze({ size: 15, weight: /** @type {const} */ ("semibold"), color: /** @type {const} */ ("text-strong") })
const SECTION = Object.freeze({ size: 13, weight: /** @type {const} */ ("semibold"), color: /** @type {const} */ ("text-strong") })
const METRIC = Object.freeze({ size: 15, weight: /** @type {const} */ ("semibold"), color: /** @type {const} */ ("text-strong") })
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
const WRAP = Object.freeze({ ...FULL, gap: 6, wrap: true, align: /** @type {const} */ ("center") })

const SEGMENTS = Object.freeze(
  /** @type {const} */ ([
    ["sys", "context.system", "status-danger"],
    ["chat", "context.chat", "status-info"],
    ["tools", "context.tools", "status-success"],
  ]),
)

const CACHE_POLICIES = /** @type {Record<string, [string, BadgeVariant]>} */ ({
  stable: ["cache.stable", "success"],
  deferred: ["cache.deferred", "warning"],
  bust: ["cache.rebuilt", "accent"],
  off: ["cache.off", "subtle"],
})

const PRUNE_REASONS = /** @type {Record<string, string>} */ ({
  pruned: "reason.pruned",
  "cache-deferred": "reason.cacheDeferred",
  "below-pressure": "reason.belowPressure",
  "no-safe-target": "reason.noSafeTarget",
  disabled: "reason.disabled",
  "subagent-protected": "reason.subagentProtected",
})

const VERIFICATIONS = /** @type {Record<string, [string, BadgeVariant]>} */ ({
  effective: ["verification.effective", "success"],
  "under-reduced": ["verification.underReduced", "warning"],
  grew: ["verification.grew", "danger"],
})

const TONES = /** @type {const} */ ({
  subtle: "icon-base",
  success: "status-success",
  warning: "status-warning",
  danger: "status-danger",
})

const STAGES = Object.freeze(
  /** @type {const} */ ([
    ["shell", "pipeline.shell", "accent"],
    ["filter", "pipeline.filter", "success"],
    ["prune", "pipeline.prune", "warning"],
  ]),
)

const TOGGLES = /** @type {const} */ (["shell", "toolFiltering", "pruning", "autoCompact"])
const SUBAGENT_MODES = /** @type {const} */ (["emergency", "never", "always"])
const CAP_MODES = /** @type {const} */ (["tokens", "percent"])
const TAME_MODES = /** @type {const} */ (["off", "observe", "active"])
const TOKEN_CAPS = Object.freeze([120_000, 180_000, 250_000, 400_000, 600_000, 850_000, 0])
const RATIO_CAPS = Object.freeze([0.25, 0.33, 0.45, 0.6, 0.75, 0.85, 0.95])

const FUNNEL = Object.freeze(
  /** @type {const} */ ([
    ["accepted", "status-success", "success"],
    ["rejected", "status-danger", "danger"],
    ["linked", "status-info", "accent"],
    ["conflicts", "status-warning", "warning"],
  ]),
)

/** @param {number} width */
const layoutFor = (width) => ({
  compact: width < 380,
  hero: width >= 520,
  grid: width >= 680,
  kpiColumns: width >= 560 ? 4 : 2,
})

/** @param {string} title @param {(UiNode | null)[]} [aside] */
const heading = (title, aside = []) => ui.row(LINE, [ui.box(FLEX, [ui.text(title, SECTION)]), ...aside])

/** @param {string} label @param {string | number} value @param {string} [key] */
const line = (label, value, key) =>
  ui.row(LINE, { key }, [ui.box(FLEX, [ui.text(label, LABEL)]), ui.text(value, VALUE)])

/** @param {string} key @param {number} value @param {string} label @param {"accent" | "success" | "warning" | "danger" | "neutral"} [tone] */
const bar = (key, value, label, tone = "accent") => ui.progressBar({ key, value, tone, label, w: "full" })

/** Cards sit side by side only when there is room and both exist.
 * @param {string} key @param {any} layout @param {(UiNode | null)[]} nodes */
function grid(key, layout, nodes) {
  const present = nodes.filter((node) => node !== null)
  if (!present.length) return null
  return present.length > 1 && layout.grid
    ? ui.box({ ...FULL, key, cols: 2, gap: 10, align: "stretch" }, present)
    : ui.col({ ...FULL, key, gap: 10 }, present)
}

/** A disabled sub-session is either guarded (emergency pruning only) or not pruned at all.
 * @param {any} model */
const pruneOff = (model) => model.snapshot?.engine.pruneSubagents === "never" || model.snapshot?.engine.pruning === false

/** @param {any} model */
function updateControl(model) {
  const { T, layout } = model
  const update = model.snapshot?.pluginUpdate
  if (!update) return null
  if (update.restartRequired) {
    return ui.badge({ key: "update-reload", text: T("update.reloadBadge"), help: T("update.reloadHelp"), variant: "success", icon: "refresh" })
  }
  if (!update.updateAvailable || update.installKind === "source") return null
  const latest = update.latest.replace(/^v/, "")
  // 13 characters plus the leading "v" keeps the label within 14.
  const shown = latest.length > 13 ? latest.slice(0, 12) + "…" : latest
  const help = T("update.tooltip", { current: update.current, latest: update.latest })
  return ui.button({
    key: "update",
    icon: "download",
    size: "small",
    variant: "primary",
    shrink: false,
    loading: !!model.updating,
    disabled: !!model.updating,
    text: layout.compact ? `v${shown}` : T("update.button", { version: shown }),
    label: help,
    help,
    onPress: model.onUpdate,
  })
}

/** @param {any} model */
function header(model) {
  const { T, health, layout } = model
  const flushDisabled = model.flushDisabled
  const action = (/** @type {string} */ key, /** @type {string} */ icon, /** @type {boolean} */ disabled, /** @type {() => void} */ onPress) => {
    const label = T(`action.${key}`)
    const reason =
      key !== "flush"
        ? null
        : model.snapshot?.engine.pruning === false
          ? "flush.disabled"
          : model.pruneDisabled
            ? "flush.subagent"
            : null
    const help = T(reason ?? `action.${key}Tooltip`)
    return layout.compact
      ? ui.iconButton({ key, icon, label, help, disabled, onPress })
      : ui.button({ key, icon, text: label, help, disabled, onPress, size: "small", variant: "ghost" })
  }
  // Two groups that never shrink: when they do not share a line, the actions wrap below the title.
  return ui.row({ ...WRAP, key: "header", pad: 10 }, [
    ui.row({ key: "header-lead", grow: 1, shrink: false, gap: 6, align: "center" }, [
      ui.text(T("panel.title"), HEADING),
      ui.text(`v${VERSION}`, MICRO),
      updateControl(model),
    ]),
    ui.row({ key: "header-actions", gap: 6, wrap: true, align: "center" }, [
      model.pruneDisabled
        ? ui.badge({ key: "subagent", text: T(pruneOff(model) ? "badge.subagent" : "badge.subagentGuarded"), variant: "neutral", icon: "info" })
        : ui.badge({ key: "health", text: T(health.labelKey), variant: health.variant, icon: health.icon }),
      model.stale ? ui.badge({ key: "stale", text: T("badge.stale"), variant: "warning", icon: "clock" }) : null,
      action("refresh", "refresh", !model.sid, model.onRefresh),
      action("flush", "reset", flushDisabled, model.onFlush),
    ]),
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
function gauge(model) {
  const { T, usage, health } = model
  const used = `${format.compact(usage.used)} / ${format.compact(usage.limit)}`
  return ui.row({ key: "gauge", gap: 10, align: "center", minW: 0 }, [
    usage.ratio === null
      ? null
      : ui.progressCircle({
          key: "context-ring",
          percentage: Math.min(100, Math.max(0, Math.round(usage.ratio * 100))),
          appearance: "indicator",
          size: 64,
          progress: TONES[/** @type {keyof typeof TONES} */ (health.variant)],
          track: "surface-4",
          label: `${T("context.title")} ${format.percent(usage.ratio)}`,
        }),
    ui.col({ gap: 2, minW: 0 }, [
      usage.used === null
        ? ui.text(used, METRIC)
        : ui.metric({ key: "context-used", value: usage.used, text: used, tabular: true, animate: true, size: 18, weight: "semibold", color: "text-strong" }),
      usage.ratio === null
        ? ui.text(format.NONE, VALUE)
        : ui.metric({ key: "context-percent", value: usage.ratio * 100, text: format.percent(usage.ratio), tabular: true, animate: true, size: 12, color: "text-base" }),
      usage.capped ? ui.text(T("context.fullLimit", { limit: format.compact(usage.full) }), HINT) : null,
    ]),
  ])
}

/** @param {any} model */
function composition(model) {
  const { T, snapshot } = model
  const shares = format.shares(snapshot?.context.breakdown)
  if (!shares) return []
  return [
    ui.row(
      { ...FULL, key: "composition", h: 8, radius: 4, fill: "surface-3" },
      SEGMENTS.map(([part, name, color]) =>
        ui.box({ key: `segment-${part}`, w: `${shares[part]}%`, h: 8, fill: color, label: `${T(name)} ${shares[part]}%` }),
      ),
    ),
    ui.row(
      { ...WRAP, gap: 10 },
      SEGMENTS.map(([part, name, color]) =>
        ui.row({ key: `legend-${part}`, gap: 4, align: "center" }, [
          ui.box({ w: 8, h: 8, radius: 2, fill: color }),
          ui.text(T(name), LABEL),
          ui.text(`${shares[part]}%`, MICRO),
        ]),
      ),
    ),
  ]
}

/** @param {any} model */
function thresholdPills(model) {
  const { T, snapshot } = model
  const thresholds = snapshot?.engine.thresholds
  if (!thresholds || thresholds.start === null) return null
  const pill = (/** @type {"start" | "force" | "critical"} */ name, /** @type {BadgeVariant} */ variant) =>
    ui.badge({
      key: `threshold-${name}`,
      text: format.percent(thresholds[name]),
      help: T(`context.threshold.${name}`),
      label: `${T(`context.threshold.${name}`)} ${format.percent(thresholds[name])}`,
      variant,
    })
  return ui.row({ ...WRAP, key: "thresholds" }, [
    ui.text(T("context.thresholds"), LABEL),
    pill("start", "subtle"),
    pill("force", "warning"),
    pill("critical", "danger"),
  ])
}

/** @param {any} model */
function promptCache(model) {
  const { T, snapshot } = model
  if (!snapshot) return null
  const { policy, hitRate } = snapshot.cache
  const known = policy ? CACHE_POLICIES[policy] : undefined
  return ui.row({ ...LINE, key: "cache", fill: "surface-2", radius: 8, pad: 8 }, [
    hitRate === null
      ? null
      : ui.progressCircle({
          key: "cache-ring",
          percentage: Math.min(100, Math.max(0, Math.round(hitRate * 100))),
          appearance: "indicator",
          size: 28,
          progress: "accent",
          track: "surface-4",
          label: T("cache.hit", { rate: format.percent(hitRate) }),
        }),
    ui.col({ ...FLEX, gap: 2 }, [
      ui.text(T("cache.title"), LABEL),
      ui.text(T("cache.hit", { rate: format.percent(hitRate) }), VALUE),
    ]),
    known ? ui.badge({ key: "cache-policy", text: T(known[0]), variant: known[1] }) : null,
  ])
}

/** @param {any} model */
function heroCard(model) {
  const { T, usage, snapshot, health, layout } = model
  // The server never auto-compacts a sub-session, whatever the setting says.
  const auto = model.isSubsession && snapshot ? false : snapshot?.engine.autoCompact
  const critical = snapshot?.engine.thresholds.critical ?? 0.94
  const details = ui.col({ ...(layout.hero ? FLEX : FULL), key: "hero-details", gap: 8 }, [
    usage.ratio === null
      ? null
      : bar(
          "context-bar",
          Math.min(100, Math.round(usage.ratio * 100)),
          `${T("context.title")} ${format.percent(usage.ratio)}`,
          health.variant === "subtle" ? "neutral" : health.variant,
        ),
    ...composition(model),
    ...(model.pruneDisabled
      ? [ui.text(pruneOff(model) ? T("context.subagentNotice") : T("subsession.emergencyNotice", { pct: Math.round(critical * 100) }), HINT)]
      : [
          thresholdPills(model),
          auto === true || auto === false ? ui.text(T(auto ? "context.autoCompactOn" : "context.autoCompactOff"), HINT) : null,
        ]),
    promptCache(model),
  ])
  const parts = [gauge(model), details]
  return ui.col({ ...CARD, key: "context" }, [
    heading(T("context.title"), [
      usage.estimated ? ui.badge({ text: T("context.estimated"), variant: "subtle" }) : null,
      ui.button({
        key: "open-context",
        icon: "status",
        text: T("action.context"),
        help: T("action.contextTooltip"),
        size: "small",
        variant: "ghost",
        disabled: !model.sid,
        onPress: model.onContext,
      }),
    ]),
    layout.hero
      ? ui.row({ ...FULL, key: "hero", gap: 14, align: "start" }, parts)
      : ui.col({ ...FULL, key: "hero", gap: 8 }, parts),
  ])
}

/** @param {string} key @param {string} title @param {number | null} value @param {string} text @param {string} detail */
const tile = (key, title, value, text, detail) =>
  ui.col(TILE, { key, help: detail }, [
    ui.text(title, LABEL),
    value === null
      ? ui.text(format.NONE, METRIC)
      : ui.metric({ value, text, tabular: true, animate: true, ...METRIC }),
    ui.text(detail, MICRO),
  ])

/** @param {any} model */
function kpis(model) {
  const { T, snapshot, layout } = model
  const { compaction, memory, context, pruning } = snapshot
  const saved = format.savings(snapshot)
  const live = compaction.known ? (compaction.autoEvents ?? 0) + (compaction.manualEvents ?? 0) : null
  const count = format.largest(live, memory.sessionCompactions)
  const reduced = format.largest(compaction.totalReducedTokens ?? compaction.reducedTokens, memory.sessionCompactionReducedTokens)
  const drops = format.largest(pruning.totalDrops ?? pruning.drops, memory.sessionPruneDrops)
  const since = memory.sessionFirstAt ?? snapshot.since
  const elapsed = (/** @type {number | null} */ at) => (at === null || snapshot.now === null ? null : snapshot.now - at)
  const age = elapsed(since)
  const reason = pruning.lastReason
  return ui.box({ ...FULL, key: "kpis", cols: layout.kpiColumns, gap: 8 }, [
    tile("saved", T("kpi.saved"), saved.chars, format.compact(saved.chars), T("kpi.savedDetail", { tokens: format.compact(saved.tokens) })),
    tile(
      "drops",
      T("kpi.drops"),
      drops,
      format.compact(drops),
      T("kpi.dropsDetail", {
        reason: reason ? (PRUNE_REASONS[reason] ? T(PRUNE_REASONS[reason]) : reason) : format.NONE,
        age: format.age(elapsed(pruning.lastAt)),
      }),
    ),
    tile(
      "compactions",
      T("kpi.compactions"),
      count,
      format.compact(count),
      T("kpi.compactionsDetail", {
        tokens: format.compact(reduced),
        age: format.age(elapsed(format.largest(compaction.lastAt, memory.sessionLastCompactionAt))),
      }),
    ),
    tile(
      "session",
      T("kpi.session"),
      age,
      format.age(age),
      T("kpi.ratio", { value: context.charsPerToken === null ? format.NONE : context.charsPerToken.toFixed(1) }),
    ),
  ])
}

/** @param {any} model */
function engineStrip(model) {
  const { T, snapshot } = model
  const { engine, memory } = snapshot
  const vault = memory.enabled === null ? null : memory.enabled && memory.active !== false
  const tame = memory.tame ? true : memory.enabled === null ? null : false
  const states = /** @type {[string, boolean | null][]} */ ([
    ["shell", engine.shell],
    ["filter", engine.toolFiltering],
    ["prune", model.pruneDisabled ? false : engine.pruning],
    ["autoCompact", model.isSubsession ? false : engine.autoCompact],
    ["vault", vault],
    ["tame", tame],
  ])
  return ui.row(
    { ...WRAP, key: "engine", gap: 4 },
    states
      .filter(([, on]) => on !== null)
      .map(([name, on]) => {
        const label = `${T(`engine.${name}`)}: ${T(on ? "engine.on" : "engine.off")}`
        return ui.badge({
          key: name,
          text: T(`engine.${name}`),
          label,
          help: label,
          variant: on ? "success" : "neutral",
          icon: on ? "check-small" : "dash",
        })
      }),
  )
}

/** @param {any} model */
function pipelineCard(model) {
  const { T, snapshot } = model
  const saved = format.stages(snapshot)
  const total = (saved.shell ?? 0) + (saved.filter ?? 0) + (saved.prune ?? 0)
  const { shell, filtering, pruning, memory } = snapshot
  const drops = format.largest(pruning.totalDrops ?? pruning.drops, memory.sessionPruneDrops)
  const count = (/** @type {string} */ key, /** @type {number | null} */ value) =>
    value === null ? null : ui.badge({ key, text: T(`pipeline.${key}`, { total: format.compact(value) }), variant: "subtle" })
  const counts = {
    shell: [count("runs", shell.runs), count("changed", shell.changed)],
    filter: [count("runs", filtering.runs), count("changed", filtering.changed)],
    prune: [count("drops", drops)],
  }
  return ui.col({ ...CARD, key: "pipeline" }, [
    heading(T("pipeline.title")),
    ...STAGES.map(([stage, name, tone]) => {
      const percent = format.share(saved[stage], total)
      return ui.col({ ...FULL, key: `stage-${stage}`, gap: 3 }, [
        line(T(name), format.compact(saved[stage])),
        percent === null ? null : bar(`bar-${stage}`, percent, `${T(name)} ${percent}%`, tone),
        ui.row({ ...WRAP, gap: 4 }, counts[stage]),
      ])
    }),
    engineStrip(model),
  ])
}

/** @param {any} model */
function compactionCard(model) {
  const { T, snapshot } = model
  const c = snapshot.compaction
  if (!c.known && !c.running) return null
  const remaining = format.share(c.afterTokens, c.beforeTokens)
  const change = `${format.compact(c.beforeTokens)} → ${format.compact(c.afterTokens)}`
  const verification = c.verification ? VERIFICATIONS[c.verification] : undefined
  const events = (/** @type {string} */ key, /** @type {number | null} */ value, /** @type {BadgeVariant} */ variant) =>
    value === null ? null : ui.badge({ key, text: T(`compaction.${key}`, { total: format.compact(value) }), variant })
  return ui.col({ ...CARD, key: "compaction" }, [
    heading(T("compaction.title"), [
      c.running ? ui.badge({ text: T("compaction.running"), variant: "accent", icon: "clock" }) : null,
    ]),
    c.beforeTokens === null
      ? null
      : ui.row(LINE, [
          ui.box(FLEX, [ui.text(change, VALUE)]),
          c.reducedRatio === null
            ? null
            : ui.badge({
                text: `${c.reducedRatio < 0 ? "+" : "−"}${format.percent(Math.abs(c.reducedRatio))}`,
                help: T("compaction.reduced"),
                variant: c.reducedRatio > 0 ? "success" : "warning",
              }),
        ]),
    remaining === null ? null : bar("compaction-bar", remaining, `${T("compaction.remaining")} ${remaining}%`),
    ui.row({ ...WRAP, gap: 4 }, [
      events("auto", c.autoEvents, "subtle"),
      events("manual", c.manualEvents, "subtle"),
      events("failed", c.failedEvents, c.failedEvents ? "danger" : "subtle"),
      verification ? ui.badge({ key: "verification", text: T(verification[0]), variant: verification[1] }) : null,
    ]),
  ])
}

/** @param {any} model */
function shellCard(model) {
  const { T, snapshot } = model
  const shell = snapshot.shell
  if (!(shell.active > 0) && !shell.activeItems.length) return null
  const total = (/** @type {string} */ key, /** @type {number | null} */ value, /** @type {BadgeVariant} */ variant) =>
    value ? ui.badge({ key, text: T(`shell.${key}`, { total: format.compact(value) }), variant }) : null
  return ui.col({ ...CARD, key: "shell-activity", gap: 6 }, [
    heading(T("shell.title")),
    ui.row({ ...WRAP, gap: 4 }, [
      total("active", shell.active, "accent"),
      total("failed", shell.failed, "danger"),
      total("staleCount", shell.stale, "warning"),
      total("duplicateCount", shell.duplicateRunning, "warning"),
    ]),
    ...shell.activeItems.map((/** @type {any} */ item, /** @type {number} */ i) =>
      ui.row({ ...LINE, key: `shell-${i}`, gap: 6, fill: "surface-2", radius: 8, pad: 6 }, [
        ui.box(FLEX, [ui.text(item.label, { ...VALUE, truncate: true })]),
        ui.text(format.age(item.elapsedMs), MICRO),
        item.state === "stale" ? ui.badge({ text: T("shell.stale"), variant: "warning", icon: "clock" }) : null,
        item.duplicate ? ui.badge({ text: T("shell.duplicate"), variant: "warning", icon: "copy" }) : null,
      ]),
    ),
  ])
}

/** @param {any} model */
function tameSection(model) {
  const { T } = model
  const tame = model.snapshot.memory.tame
  if (!tame) return []
  const warnings = [
    tame.gapUnknown === true && "gap",
    tame.budgetBlocked === true && "budget",
    tame.promptHookRegistered === false && "noPromptHook",
    tame.streamConnected === false && "streamDown",
  ].filter((w) => typeof w === "string")
  const outcomes = FUNNEL.map(([name, color, variant]) => ({ name, color, variant, value: tame[name] ?? 0 }))
  const sum = outcomes.reduce((total, o) => total + o.value, 0)
  return [
    ui.divider(),
    ui.row({ ...WRAP, key: "tame" }, [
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
    ]),
    tame.candidates === null
      ? null
      : ui.row({ ...WRAP, gap: 4 }, [
          ui.badge({ text: T("tame.candidates", { total: format.compact(tame.candidates) }), variant: "neutral" }),
          ui.text("→", MICRO),
          ...outcomes.map((o) =>
            ui.badge({ key: o.name, text: T(`tame.${o.name}`, { total: format.compact(o.value) }), variant: o.variant }),
          ),
        ]),
    sum > 0
      ? ui.row(
          { ...FULL, key: "funnel", h: 8, radius: 4, fill: "surface-3" },
          outcomes.map((o) =>
            ui.box({ key: `funnel-${o.name}`, w: `${(o.value / sum) * 100}%`, h: 8, fill: o.color, label: T(`tame.${o.name}`, { total: o.value }) }),
          ),
        )
      : null,
    tame.logicalBytes === null ? null : line(T("tame.size"), format.bytes(tame.logicalBytes)),
  ]
}

/** @param {any} model */
function memoryCard(model) {
  const { T, snapshot, layout } = model
  const memory = snapshot.memory
  if (memory.enabled !== true && !memory.error) return null
  const stat = (/** @type {string} */ key, /** @type {string} */ value) =>
    ui.col(TILE, { key }, [ui.text(T(`memory.${key}`), LABEL), ui.text(value, VALUE)])
  const hit = format.share(memory.recallHits, memory.recalls)
  return ui.col({ ...CARD, key: "memory" }, [
    heading(T("memory.title")),
    memory.error ? ui.text(T("memory.error", { error: memory.error }), BODY, { color: "status-danger" }) : null,
    ui.box({ ...FULL, cols: layout.kpiColumns, gap: 6 }, [
      stat("summaries", format.compact(memory.summaries)),
      stat("vaultRefs", format.compact(memory.vaultRefs)),
      stat("vaultChars", format.compact(memory.vaultChars)),
      stat("dbSize", format.bytes(memory.dbBytes)),
    ]),
    hit === null
      ? null
      : ui.col({ ...FULL, gap: 3 }, [
          line(T("memory.recallRate"), `${hit}% · ${format.compact(memory.recallHits)}/${format.compact(memory.recalls)}`),
          bar("recall-bar", hit, `${T("memory.recallRate")} ${hit}%`, "success"),
          line(T("memory.recallChars"), format.compact(memory.recallChars)),
        ]),
    memory.searches === null
      ? null
      : line(T("memory.searches"), `${format.compact(memory.searches)} · ${T("memory.results", { total: format.compact(memory.searchResults) })}`),
    ...tameSection(model),
  ])
}

/** @param {any} model */
function topTools(model) {
  const { T, snapshot } = model
  const tools = snapshot.context.diagnostics?.topTools ?? []
  if (!tools.length) return null
  const toolChars = snapshot.context.breakdown?.toolChars ?? 0
  const listed = tools.reduce((/** @type {number} */ sum, /** @type {any} */ t) => sum + t.chars, 0)
  const total = toolChars > 0 ? Math.max(toolChars, listed) : null
  return ui.col({ ...CARD, key: "top-tools" }, [
    heading(T("details.topTools")),
    ...tools.map((/** @type {any} */ tool, /** @type {number} */ i) => {
      const percent = format.share(tool.chars, total)
      return ui.col({ ...FULL, key: `tool-${i}`, gap: 3 }, [
        ui.row({ ...LINE, gap: 6 }, [
          ui.badge({ text: `#${i + 1}`, variant: i === 0 ? "accent" : "subtle", mono: true }),
          ui.box(FLEX, [ui.text(tool.name, { ...VALUE, truncate: true })]),
          percent === null ? null : ui.text(`${percent}%`, MICRO),
          ui.text(format.compact(tool.chars), VALUE),
        ]),
        percent === null ? null : bar(`tool-bar-${i}`, percent, `${tool.name} ${percent}%`),
      ])
    }),
  ])
}

/** @param {any} model */
function overhead(model) {
  const { T, snapshot } = model
  const context = snapshot.context
  const diagnostics = context.diagnostics
  const rows = /** @type {[string, string, number | null | undefined, number | null | undefined][]} */ ([
    ["system", "details.systemChars", context.breakdown?.systemChars ?? context.lastSystemChars, null],
    ["schema", "details.schemaChars", diagnostics?.toolSchemaChars, diagnostics?.toolCount],
    ["chat", "details.chatChars", context.breakdown?.chatChars, null],
    ["tools", "details.toolChars", context.breakdown?.toolChars, null],
  ]).filter((row) => typeof row[2] === "number")
  if (!rows.length) return null
  // Bars compare the rows with each other: schemas may overlap the other parts, so no share of a total is claimed.
  const max = Math.max(...rows.map((row) => /** @type {number} */ (row[2])))
  return ui.col({ ...CARD, key: "overhead" }, [
    heading(T("details.overhead")),
    ...rows.map(([key, name, chars, count]) => {
      const relative = format.share(chars, max)
      return ui.col({ ...FULL, key: `overhead-${key}`, gap: 3 }, [
        ui.row({ ...LINE, gap: 6 }, [
          ui.box(FLEX, [ui.text(T(name), LABEL)]),
          typeof count === "number" ? ui.badge({ text: T("details.toolCount", { total: count }), variant: "subtle" }) : null,
          ui.text(format.compact(chars), VALUE),
        ]),
        relative === null ? null : bar(`overhead-bar-${key}`, relative, `${T(name)} ${format.compact(chars)}`, "neutral"),
      ])
    }),
    ui.row({ ...WRAP, gap: 4 }, [
      context.charsPerToken === null
        ? null
        : ui.badge({ text: T("kpi.ratio", { value: context.charsPerToken.toFixed(1) }), variant: "subtle", mono: true }),
      context.media === true ? ui.badge({ text: T("details.media"), variant: "neutral", icon: "photo" }) : null,
    ]),
  ])
}

// Rune hides the disclosure chevron of a collapsible without children, so the body is passed even when closed.
/** @param {any} model */
const details = (model) =>
  ui.collapsible(
    { ...FULL, key: "details", title: model.T("details.title"), icon: "bullet-list", arrow: "end", open: model.detailsOpen, onToggle: model.onToggle },
    [grid("breakdown", model.layout, [topTools(model), overhead(model)]) ?? ui.text(model.T("details.empty"), HINT)],
  )

/** @param {any} model */
function capSettings(model) {
  const { T, snapshot, layout } = model
  const { contextWindowCap: cap, contextWindowRatioCap: ratio } = snapshot.engine
  const mode = model.capMode ?? (ratio === null ? "tokens" : "percent")
  const preset = (/** @type {number} */ value, /** @type {string} */ text, /** @type {boolean} */ active, /** @type {Record<string, any>} */ patch) =>
    ui.button({
      key: `cap-${value}`,
      text,
      size: "small",
      variant: active ? "primary" : "neutral",
      disabled: model.configuring,
      onPress: model.onCap(patch),
    })
  const presets =
    mode === "percent"
      ? RATIO_CAPS.map((value) => preset(value, format.percent(value), ratio === value, { contextWindowRatioCap: value }))
      : TOKEN_CAPS.map((value) =>
          preset(value, value ? format.compact(value) : T("settings.cap.full"), ratio === null && cap === value, {
            contextWindowCap: value,
            contextWindowRatioCap: null,
          }),
        )
  const full = model.fullLimit
  return ui.col({ ...FULL, key: "settings-cap", gap: 6 }, [
    ui.row(WRAP, [
      ui.box(FLEX, [ui.text(T("settings.cap.title"), LABEL)]),
      ui.segmented({
        key: "cap-mode",
        value: mode,
        items: CAP_MODES.map((id) => ({ id, label: T(`settings.cap.${id}`) })),
        showLabels: true,
        label: T("settings.cap.title"),
        onChange: model.onCapMode,
      }),
    ]),
    ui.box({ ...FULL, key: "cap-presets", cols: layout.compact ? 2 : 3, gap: 6 }, presets),
    mode === "percent" && ratio !== null && full > 0
      ? ui.text(`${format.percent(ratio)} × ${format.compact(full)} = ${format.compact(Math.floor(full * ratio))}`, { ...VALUE, key: "cap-preview" })
      : null,
  ])
}

/** @param {any} model */
function memorySettings(model) {
  const { T, snapshot } = model
  const { engine } = snapshot
  return ui.col({ ...FULL, key: "settings-memory", gap: 6 }, [
    ui.text(T("settings.memory.title"), LABEL),
    ui.row({ ...FULL, ...TILE, key: "tile-memoryEnabled", gap: 6, align: "center" }, [
      ui.box(FLEX, [ui.text(T("settings.memoryEnabled"), LABEL)]),
      ui.switch({
        key: "toggle-memoryEnabled",
        checked: engine.memoryEnabled === true,
        disabled: model.configuring,
        label: T("settings.memoryEnabled"),
        shrink: false,
        onChange: model.onSwitch("memoryEnabled"),
      }),
    ]),
    ui.col({ ...FULL, key: "settings-tame", gap: 6 }, [
      ui.text(T("settings.tame.title"), LABEL),
      ui.segmented({
        key: "tame-mode",
        value: engine.tameMode ?? "off",
        items: TAME_MODES.map((id) => ({ id, label: T(`settings.tame.${id}`) })),
        showLabels: true,
        label: T("settings.tame.title"),
        onChange: model.onTameMode,
      }),
    ]),
    engine.reloadRequired
      ? ui.col({ ...FULL, key: "settings-reload", gap: 4, role: "status" }, [
          ui.row({ gap: 0 }, [ui.badge({ key: "settings-reload-badge", text: T("settings.reloadBadge"), variant: "warning" })]),
          ui.text(T("settings.reloadHint"), HINT),
        ])
      : null,
  ])
}

/** @param {any} model */
function settingsContent(model) {
  const { T, snapshot } = model
  const { engine } = snapshot
  return ui.col({ ...CARD, key: "settings-body" }, [
    engine.hasOverrides
      ? ui.row({ ...LINE, key: "settings-overrides" }, [
          ui.box(FLEX, [ui.row({ gap: 0 }, [ui.badge({ text: T("settings.custom"), variant: "accent" })])]),
          ui.button({
            key: "settings-reset",
            text: T("settings.reset"),
            icon: "reset",
            size: "small",
            variant: "ghost",
            disabled: model.configuring,
            onPress: model.onReset,
          }),
        ])
      : null,
    ui.box(
      { ...FULL, key: "settings-toggles", cols: 2, gap: 6 },
      TOGGLES.map((field) =>
        ui.row({ ...TILE, key: `tile-${field}`, gap: 6, align: "center" }, [
          ui.box(FLEX, [ui.text(T(`settings.${field}`), LABEL)]),
          ui.switch({
            key: `toggle-${field}`,
            checked: engine[field] === true,
            disabled: model.configuring,
            label: T(`settings.${field}`),
            shrink: false,
            onChange: model.onSwitch(field),
          }),
        ]),
      ),
    ),
    memorySettings(model),
    ui.col({ ...FULL, key: "settings-subagents", gap: 6 }, [
      ui.text(T("settings.subagents.title"), LABEL),
      ui.segmented({
        key: "subagent-policy",
        value: engine.pruneSubagents ?? "emergency",
        items: SUBAGENT_MODES.map((id) => ({ id, label: T(`settings.subagents.${id}`) })),
        showLabels: true,
        label: T("settings.subagents.title"),
        onChange: model.onPolicy,
      }),
    ]),
    capSettings(model),
    ui.text(T("settings.hint"), HINT),
  ])
}

/** @param {any} model */
function settingsCard(model) {
  const { T, snapshot } = model
  const { reloadRequired, hasOverrides } = snapshot.engine
  return ui.collapsible(
    {
      ...FULL,
      key: "settings",
      title: T("settings.title"),
      icon: "settings-gear",
      arrow: "end",
      badge: reloadRequired ? T("settings.reloadBadge") : hasOverrides ? T("settings.custom") : undefined,
      open: model.settingsOpen,
      onToggle: model.onToggleSettings,
    },
    [settingsContent(model)],
  )
}

/** @param {any} model */
function body(model) {
  const { snapshot, layout } = model
  if (!model.sid) return [ui.box({ ...FULL, key: "empty", pad: 24, center: true }, [ui.text(model.T("state.noSession"), HINT)])]
  if (!snapshot) return [statusStrip(model), heroCard(model)]
  return [
    statusStrip(model),
    heroCard(model),
    kpis(model),
    grid("activity", layout, [pipelineCard(model), compactionCard(model)]),
    shellCard(model),
    memoryCard(model),
    details(model),
    settingsCard(model),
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

/**
 * The `session.header` control beside the host's context indicator.
 * @param {{ T: Translate, compact: boolean, visible: boolean, saved: number | null, onPress: UiHandler }} model
 */
function headerButton({ T, compact, visible, saved, onPress }) {
  const icon = "window-analytics"
  const help = T("command.toggle")
  if (compact) return ui.iconButton({ key: "trim-header", icon, label: T("panel.title"), help, onPress })
  const suffix = saved !== null && saved > 0 ? ` · -${format.compact(saved)}` : ""
  return ui.button({
    key: "trim-header",
    icon,
    text: `${T("panel.title")}${suffix}`,
    help,
    onPress,
    size: "small",
    variant: visible ? "neutral" : "ghost",
  })
}

module.exports = { VERSION, layoutFor, panel, headerButton }

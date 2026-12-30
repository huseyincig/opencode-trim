"use strict"

const plugin = require("@opencode/plugin")
const format = require("./format.js")
const views = require("./views.js")

const RPC = "opencode-trim-stats"
const PANEL = "trim"
const MAX_SESSIONS = 32
const EVENT_THROTTLE_SECONDS = 1

/**
 * @typedef {object} Entry
 * @property {any} snapshot
 * @property {number} receivedAt
 * @property {"idle" | "loading" | "ready" | "unavailable" | "error"} status
 * @property {number} generation
 * @property {boolean} inFlight
 * @property {boolean} dirty
 * @property {boolean} flushing
 * @property {string | null} notice
 * @property {number} noticeGeneration Snapshot requests up to this one predate the notice.
 * @property {{ drops: number | null, revision: number | null } | null} flushBaseline
 * @property {boolean} retryRequested
 * @property {boolean} configuring
 * @property {"tokens" | "percent" | null} capModeOverride the tab picked locally, ahead of the server's settings
 * @property {number | null} capModeSettle Snapshot requests after this one reflect the confirmed cap.
 */

/** @param {number | null | undefined} now @param {number | null | undefined} before */
const rose = (now, before) => typeof now === "number" && typeof before === "number" && now > before

/** @param {Entry} entry @param {number} generation the request that produced the current snapshot */
function settleNotice(entry, generation) {
  if (!entry.notice || generation <= entry.noticeGeneration) return
  const before = entry.flushBaseline
  const applied =
    rose(entry.snapshot.pruning.totalDrops, before?.drops) || rose(entry.snapshot.revision, before?.revision)
  if (entry.notice !== "flush.queued" || applied) entry.notice = null
}

/** @param {ServerResponse<any>} response */
const isUnregistered = (response) =>
  response.status === 404 ||
  (response.status === 400 &&
    /rpc[\s._-]*(method[\s._-]*)?(not[\s._-]*(found|registered)|unavailable)/i.test(
      `${response.json?.type} ${response.json?.message}`,
    ))

/** @param {ServerResponse<any>} response */
const output = (response) => response.json?.output ?? response.json

/** @param {Session | null} session @param {string} sid */
const isSubagent = (session, sid) =>
  Boolean(
    (typeof session?.parentId === "string" && session.parentId.trim()) ||
      (typeof sid === "string" && sid.startsWith("ses_aut_")),
  )

module.exports = plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions")
  const Server = ctx.GetService("Server")
  const Models = ctx.GetService("Models")
  const Layout = ctx.GetService("Layout")
  const I18n = ctx.GetService("I18n")
  const Toast = ctx.GetService("Toast")
  /** @type {DialogService | null} */
  let Dialog = null
  try {
    Dialog = ctx.GetService("Dialog")
  } catch {}
  const changed = ctx.CreateSignal()

  /** @type {Map<string, Entry>} */
  const entries = new Map()
  /** @type {TaskHandle | null} */
  let scheduled = null
  /** @type {TaskHandle | null} */
  let deferred = null
  /** @type {TaskHandle | null} */
  let freshness = null
  let freshnessBusy = false
  /** @type {Contribution} */
  let command
  let disposed = false
  let revision = 0
  let detailsOpen = true
  let settingsOpen = false
  // An update replaces the installed package for every session, so both guards span the whole plugin.
  let updateRequested = false
  let updating = false

  /** @type {I18nService["T"]} */
  const T = (key, args) => I18n.T(key, args)

  const redraw = () => {
    revision++
    changed.Fire()
  }

  // A session moved to another directory is answered by another plugin instance, so it gets its own entry.
  /** @param {{ serverId: string, id: string, directory: string }} session */
  const keyOf = (session) => `${session.serverId}\n${session.id}\n${session.directory}`

  /** @param {Session} session @returns {Entry} */
  const entryFor = (session) => {
    const key = keyOf(session)
    let entry = entries.get(key)
    if (!entry) {
      entry = {
        snapshot: null,
        receivedAt: 0,
        status: "idle",
        generation: 0,
        inFlight: false,
        dirty: false,
        flushing: false,
        notice: null,
        noticeGeneration: 0,
        flushBaseline: null,
        retryRequested: false,
        configuring: false,
        capModeOverride: null,
        capModeSettle: null,
      }
      entries.set(key, entry)
      const oldest = entries.keys().next().value
      if (entries.size > MAX_SESSIONS && oldest !== undefined) entries.delete(oldest)
    }
    return entry
  }

  /** @param {Session} session */
  const isRouted = (session) => {
    const routed = Sessions.Routed()
    return !!routed && keyOf(routed) === keyOf(session)
  }

  /** @param {Session} session */
  const isVisible = (session) => Layout.PanelState(PANEL, session.id) === "visible"

  /** @param {Session} session */
  const markDirty = (session) => {
    const entry = entries.get(keyOf(session))
    if (entry) entry.dirty = true
  }

  // One redraw at the routed snapshot's freshness boundary, so the stale marker appears without polling.
  function armFreshness() {
    freshness?.cancel()
    freshness = null
    const session = Sessions.Routed()
    if (disposed || !session) return
    freshnessBusy = !!session.busy
    const entry = entries.get(keyOf(session))
    if (!entry?.snapshot) return
    const boundary = entry.receivedAt + (freshnessBusy ? format.FRESH_RUNNING_MS : format.FRESH_IDLE_MS)
    const remaining = boundary - Date.now()
    if (remaining < 0) return
    freshness = task.delay((remaining + 1) / 1000, () => {
      freshness = null
      const routed = Sessions.Routed()
      if (routed && isVisible(routed)) redraw()
    })
  }

  /** @param {Session} session @param {"snapshot" | "flush" | "update" | "configure"} method */
  const call = (session, method, args = {}, timeout = 15) =>
    Server.RpcAsync(RPC, method, { sessionID: session.id, ...args }, { server: session.serverId, directory: session.directory, timeout })

  /** @param {Session} session @param {boolean} [forceRefresh] also re-check the registry for a newer version */
  async function fetchSnapshot(session, forceRefresh = false) {
    const entry = entryFor(session)
    const generation = ++entry.generation
    entry.inFlight = true
    entry.dirty = false
    if (!entry.snapshot) entry.status = "loading"
    redraw()

    /** @type {ServerResponse<any> | null} */
    let response = null
    try {
      response = await call(session, "snapshot", forceRefresh ? { refresh: true } : {})
    } catch {
      response = null
    }
    if (disposed || generation !== entry.generation) return
    entry.inFlight = false
    if (!isRouted(session)) {
      if (!entry.snapshot) entry.status = "idle"
      return
    }

    const retryRequested = entry.retryRequested
    entry.retryRequested = false
    const snapshot = response?.ok ? format.normalizeSnapshot(output(response)) : null
    if (snapshot && snapshot.sessionID === session.id) {
      entry.snapshot = snapshot
      entry.receivedAt = Date.now()
      entry.status = "ready"
      settleNotice(entry, generation)
      // Dropping the tab override any earlier would flash the previous settings' tab.
      if (entry.capModeSettle !== null && generation > entry.capModeSettle) {
        entry.capModeOverride = null
        entry.capModeSettle = null
      }
      armFreshness()
    } else if (response && isUnregistered(response)) {
      entry.snapshot = null
      entry.status = retryRequested ? "idle" : "unavailable"
      entry.notice = null
    } else {
      entry.status = "error"
    }
    redraw()
    if (entry.dirty) schedule()
  }

  // Background path: runs only while the panel is on screen, and never re-polls an unregistered RPC.
  function refreshIfVisible() {
    const session = Sessions.Routed()
    if (disposed || !session || !isVisible(session)) return
    const entry = entryFor(session)
    if (entry.status === "unavailable") return
    if (entry.inFlight) entry.dirty = true
    else void fetchSnapshot(session)
  }

  // Something changed server-side: refetch soon when on screen, otherwise remember that the cache is behind.
  function schedule() {
    const session = Sessions.Routed()
    if (disposed || !session) return
    if (!isVisible(session)) return markDirty(session)
    if (scheduled) return
    scheduled = task.delay(EVENT_THROTTLE_SECONDS, () => {
      scheduled = null
      const routed = Sessions.Routed()
      if (routed && !isVisible(routed)) markDirty(routed)
      else refreshIfVisible()
    })
  }

  // Deferred so the layout has applied the selection that triggered it; triggers in one batch share a request.
  function scheduleSoon() {
    if (disposed || deferred) return
    deferred = task.defer(() => {
      deferred = null
      refreshIfVisible()
    })
  }

  // An explicit request or a reconnect may find the RPC registered again.
  function retry() {
    const session = Sessions.Routed()
    if (disposed || !session) return
    const entry = entryFor(session)
    if (entry.status === "unavailable") entry.status = "idle"
    // A request already in flight may still be answered by the old, unregistered instance.
    if (entry.inFlight) entry.retryRequested = true
    scheduleSoon()
  }

  /** @param {string} sid */
  function refresh(sid) {
    const session = Sessions.Routed()
    if (!disposed && session?.id === sid) void fetchSnapshot(session, true)
  }

  /** @param {Entry} entry @param {{ updateAvailable: boolean, restartRequired?: boolean }} patch */
  function patchUpdate(entry, patch) {
    if (!entry.snapshot?.pluginUpdate) return
    entry.snapshot = { ...entry.snapshot, pluginUpdate: { ...entry.snapshot.pluginUpdate, ...patch } }
    // A snapshot still in flight predates this result and would bring the button back.
    entry.generation++
    entry.inFlight = false
  }

  /** @param {string} sid */
  async function updatePlugin(sid) {
    const session = Sessions.Routed()
    if (disposed || updateRequested || session?.id !== sid) return
    const entry = entries.get(keyOf(session))
    const update = entry?.snapshot?.pluginUpdate
    if (!entry || !update?.updateAvailable || update.installKind === "source") return
    const { current, latest } = update
    if (update.pinnedSpec) {
      Toast.Info(T("update.pinnedTitle"), T("update.pinnedBody", { spec: format.sanitizeToastText(update.pinnedSpec), latest }))
      return
    }
    // Installing is never done without an explicit confirmation.
    if (typeof Dialog?.ConfirmAsync !== "function") {
      Toast.Error(T("update.failedTitle"), T("update.noDialog"))
      return
    }

    updateRequested = true
    try {
      const accepted = await Dialog
        .ConfirmAsync({
          title: T("update.confirmTitle"),
          body: T("update.confirmBody", { current, latest }),
          confirmLabel: T("update.confirm"),
          cancelLabel: T("update.cancel"),
        })
        .catch(() => false)
      if (!accepted || disposed || !isRouted(session)) return

      updating = true
      redraw()
      /** @type {ServerResponse<any> | null} */
      let response = null
      try {
        response = await call(session, "update", { confirm: true }, 180)
      } catch {
        response = null
      }
      if (disposed || !isRouted(session)) return

      const result = response?.ok ? output(response) : null
      const message = format.sanitizeToastText(result?.message)
      if (result?.status === "in_progress") {
        Toast.Info(T("panel.title"), message)
      } else if (!result?.ok) {
        Toast.Error(T("update.failedTitle"), message || T("update.failedFallback"))
      } else if (result.status === "up_to_date" && !result.restartRequired) {
        patchUpdate(entry, { updateAvailable: false })
        Toast.Info(T("update.upToDate"))
      } else if (result.status === "updated" || result.restartRequired) {
        patchUpdate(entry, { updateAvailable: false, restartRequired: true })
        Toast.Success(T("update.successTitle"), T("update.reloadHelp"))
      } else {
        Toast.Info(T("panel.title"), message)
      }
    } finally {
      updateRequested = false
      updating = false
      if (!disposed) redraw()
    }
  }

  /** @param {string} sid */
  async function flush(sid) {
    const session = Sessions.Routed()
    if (disposed || session?.id !== sid) return
    const entry = entryFor(session)
    if (entry.flushing) return
    entry.flushing = true
    entry.notice = null
    const before = entry.snapshot
    entry.flushBaseline = before ? { drops: before.pruning.totalDrops, revision: before.revision } : null
    redraw()

    /** @type {ServerResponse<any> | null} */
    let response = null
    try {
      response = await call(session, "flush")
    } catch {
      response = null
    }
    if (disposed) return
    entry.flushing = false
    if (isRouted(session)) {
      const answer = response?.ok ? output(response) : null
      const result = answer?.sessionID === session.id ? answer : null
      entry.noticeGeneration = entry.generation
      if (result?.queued === true) {
        entry.notice = "flush.queued"
        Toast.Success(T("flush.queued"))
        schedule()
      } else if (result) {
        entry.notice = "flush.notQueued"
        Toast.Info(T("flush.notQueued"))
      } else {
        entry.notice = "flush.failed"
        Toast.Error(T("flush.failed"))
      }
    }
    redraw()
  }

  /** @param {string} sid @param {Record<string, unknown>} patch */
  async function configure(sid, patch) {
    const session = Sessions.Routed()
    if (disposed || session?.id !== sid) return
    const entry = entryFor(session)
    if (entry.configuring) return
    entry.configuring = true
    redraw()
    try {
      /** @type {ServerResponse<any> | null} */
      let response = null
      try {
        response = await call(session, "configure", patch)
      } catch {
        response = null
      }
      if (disposed) return
      const applied = !!response?.ok && output(response)?.ok === true
      if (applied && (patch.reset || "contextWindowCap" in patch || "contextWindowRatioCap" in patch)) {
        entry.capModeSettle = entry.generation
      }
      if (!isRouted(session)) return
      if (!applied) return void Toast.Error(T("settings.failed"))
      void fetchSnapshot(session)
      if (patch.reset) Toast.Success(T("settings.resetDone"))
    } finally {
      entry.configuring = false
      if (!disposed) redraw()
    }
  }

  /** @param {string} sid @param {unknown} mode */
  function pickTameMode(sid, mode) {
    const session = Sessions.Routed()
    if (disposed || session?.id !== sid) return
    if (mode !== "off" && mode !== "observe" && mode !== "active") return
    if (entries.get(keyOf(session))?.snapshot?.engine.tameMode === mode) return
    void configure(sid, { tameMode: mode })
  }

  /** @param {string} sid @param {"tokens" | "percent"} mode */
  function pickCapMode(sid, mode) {
    const session = Sessions.Routed()
    if (disposed || session?.id !== sid) return
    const entry = entryFor(session)
    entry.capModeOverride = mode
    entry.capModeSettle = null
    redraw()
  }

  /** @param {Session | null} session */
  function nativeUsage(session) {
    const usage = session?.usage
    const tokens = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0
    const provider = session?.usageProviderId ?? session?.providerId
    const model = session?.usageModelId ?? session?.modelId
    const limit = provider && model ? (Models.Get(provider, model)?.contextLimit ?? null) : null
    return { tokens: tokens > 0 ? tokens : null, limit }
  }

  /** @param {View} view @param {PanelProps} props */
  function render(view, props) {
    const sid = props.sessionId
    const session = sid ? Sessions.Get(sid) : null
    const entry = session ? entries.get(keyOf(session)) : undefined
    const snapshot = entry?.snapshot ?? null
    const native = nativeUsage(session)
    const behind = entry?.status === "error" || (!!entry?.dirty && !entry.inFlight)
    const stale = !!snapshot && (behind || format.isStale({ now: entry?.receivedAt }, Date.now(), session?.busy))
    const layout = views.layoutFor(props.width)
    const isSubsession = isSubagent(session, sid)
    const pruneDisabled = format.pruneDisabled(snapshot, isSubsession)
    const version = [
      sid,
      isSubsession,
      layout.compact,
      layout.hero,
      layout.grid,
      layout.kpiColumns,
      revision,
      changed.Version(),
      session?.version,
      native.tokens,
      native.limit,
      stale,
      updating,
      settingsOpen,
      entry?.configuring,
      entry?.capModeOverride,
      I18n.Locale().id,
    ].join("|")

    return view.Memo("trim", version, () => {
      const usage = format.contextUsage(snapshot, native, { subagent: isSubsession })
      const status = entry?.status ?? "idle"
      return views.panel({
        T,
        width: props.width,
        sid,
        snapshot,
        status,
        notice: entry?.notice ?? null,
        usage,
        health: format.health(usage.ratio, usage.over, snapshot?.engine.thresholds),
        stale,
        detailsOpen,
        updating,
        isSubsession,
        pruneDisabled,
        settingsOpen,
        configuring: !!entry?.configuring,
        capMode: entry?.capModeOverride ?? null,
        fullLimit: native.limit ?? snapshot?.context.limitTokens ?? null,
        flushDisabled:
          !sid || status === "unavailable" || !!entry?.flushing || snapshot?.engine.pruning === false || pruneDisabled,
        onUpdate: view.Handler(() => void updatePlugin(sid)),
        onRefresh: view.Handler(() => refresh(sid)),
        onFlush: view.Handler(() => void flush(sid)),
        onContext: view.Handler(() => {
          if (sid) Layout.OpenPanel("context:main", { sessionId: sid, transition: "default" })
        }),
        onToggle: view.Handler((event) => {
          detailsOpen = event.open ?? !detailsOpen
          redraw()
        }),
        onToggleSettings: view.Handler((event) => {
          settingsOpen = event.open ?? !settingsOpen
          redraw()
        }),
        onSwitch: (/** @type {string} */ field) =>
          view.Handler((event) => void configure(sid, { [field]: !!event.checked })),
        onTameMode: view.Handler((event) => pickTameMode(sid, event.value)),
        onPolicy: view.Handler((event) => void configure(sid, { pruneSubagents: event.value })),
        onCapMode: view.Handler((event) => pickCapMode(sid, event.value === "percent" ? "percent" : "tokens")),
        onCap: (/** @type {Record<string, unknown>} */ patch) => view.Handler(() => void configure(sid, patch)),
        onReset: view.Handler(() => void configure(sid, { reset: true })),
      })
    })
  }

  ctx.AddPanel({
    id: PANEL,
    title: T("panel.title"),
    description: T("panel.description"),
    icon: "window-analytics",
    width: 420,
    order: 36,
    mobile: { title: T("panel.title"), order: 45, kind: "drawer", icon: "window-analytics" },
    onFocus: retry,
    render,
  })

  function togglePanel() {
    Layout.TogglePanel(PANEL, { transition: "default" })
    redraw()
    scheduleSoon()
  }

  function addCommand() {
    command = ctx.AddCommand({
      id: "toggle",
      title: T("command.toggle"),
      description: T("command.toggleDesc"),
      keywords: "trim context pruning cache memory stats",
      section: "session",
      requiresSession: true,
      run: togglePanel,
    })
  }
  addCommand()

  ctx.AddSlot({
    id: "trim-header",
    at: "session.header",
    order: 20,
    render(view, props) {
      const sid = props.sessionId
      if (!sid) return null
      changed.Version()
      const session = Sessions.Get(sid)
      const serverId = props.server ?? session?.serverId
      const directory = props.directory ?? session?.directory
      const entry = serverId && directory ? entries.get(keyOf({ serverId, id: sid, directory })) : undefined
      return views.headerButton({
        T,
        compact: !!props.compact,
        visible: Layout.PanelState(PANEL, sid) === "visible",
        saved: entry?.snapshot ? format.savings(entry.snapshot).chars : null,
        onPress: view.Handler(() => {
          Layout.TogglePanel(PANEL, { sessionId: sid, transition: "default" })
          redraw()
          scheduleSoon()
        }),
      })
    },
  })

  // Only the command is replaced: withdrawing the panel would close an open tab.
  I18n.Changed.Connect(() => {
    if (disposed) return
    command.Withdraw()
    addCommand()
    redraw()
  })

  /** A queued flush has run once the session finishes a step. @param {string} serverId @param {string} sid */
  function clearQueued(serverId, sid) {
    let cleared = false
    for (const [key, entry] of entries) {
      if (entry.notice !== "flush.queued" || !key.startsWith(`${serverId}\n${sid}\n`)) continue
      entry.notice = null
      cleared = true
    }
    if (cleared) redraw()
  }

  Sessions.RoutedChanged.Connect(() => {
    if (disposed) return
    armFreshness()
    redraw()
    scheduleSoon()
  })
  Sessions.Changed.Connect((session) => {
    if (disposed || !session || session.id !== Sessions.Routed()?.id) return
    if (!!session.busy !== freshnessBusy) {
      armFreshness()
      redraw()
    }
    schedule()
  })
  // Without a server option only the window's active server is heard; the routed session may be on another.
  Server.OnEvent("session.", { server: "*" }).Connect((event) => {
    if (disposed) return
    if (event.type === "session.step.ended") clearQueued(event.serverId, event.data?.sessionID)
    const routed = Sessions.Routed()
    // Streaming deltas change nothing the snapshot reports.
    if (!routed || event.type.includes("delta")) return
    if (event.data?.sessionID === routed.id && event.serverId === routed.serverId) schedule()
  })
  Server.OnEvent("plugin.updated", { server: "*" }).Connect((event) => {
    if (event.serverId === Sessions.Routed()?.serverId) retry()
  })
  Server.Connected.Connect((connected) => {
    if (connected) retry()
  })
  Models.Changed.Connect(() => {
    if (!disposed) redraw()
  })

  ctx.Disposing.Connect(() => {
    disposed = true
    scheduled?.cancel()
    deferred?.cancel()
    freshness?.cancel()
    scheduled = null
    deferred = null
    freshness = null
    entries.clear()
  })

  scheduleSoon()
})

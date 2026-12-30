import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const gui = join(root, "gui-experimental")
const read = (name: string): string => readFileSync(join(gui, name), "utf8")

// The root package is ESM, so evaluate the plain CommonJS source in a bare wrapper (no require, no Node globals).
function load(name: string, modules: Record<string, any> = {}, task?: unknown): any {
  const module = { exports: {} as any }
  const require = (id: string) => {
    const found = modules[id === "@opencode/plugin" ? "plugin" : id === "@opencode/ui" ? "ui" : id]
    assert.ok(found, `unexpected require ${id}`)
    return found
  }
  const run = vm.compileFunction(read(name), ["module", "exports", "require", "task"], { filename: join(gui, name) })
  run(module, module.exports, require, task)
  return module.exports
}

// Cross-realm objects from vm fail deepStrictEqual on prototypes alone.
const plain = (value: unknown): any => JSON.parse(JSON.stringify(value))

test("manifest declares contract 1.23 with only the server-rpc capability", () => {
  const toml = read("plugin.toml")
  const field = (key: string): any => {
    const match = toml.match(new RegExp(`^${key}\\s*=\\s*(.+)$`, "m"))
    assert.ok(match, `missing ${key}`)
    return JSON.parse(match[1])
  }
  assert.equal(field("id"), "opencode-trim")
  assert.match(field("id"), /^[a-z0-9]+(-[a-z0-9]+)*$/)
  assert.equal(field("version"), JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version)
  assert.equal(field("contract"), "1.23")
  assert.equal(field("entry"), "init.js")
  assert.deepEqual(field("capabilities"), ["server-rpc"])
  assert.deepEqual(field("os"), ["windows", "macos", "linux"])
  assert.doesNotMatch(toml, /settings_search|\[\[stores\]\]/)
})

test("tsconfig extends the host gui-experimental config", () => {
  assert.deepEqual(JSON.parse(read("tsconfig.json")), {
    extends: "@opencode/plugin/gui-experimental/tsconfig.json",
    include: ["./**/*.js"],
  })
})

test("en and tr locales have identical keys and non-empty strings", () => {
  const en = JSON.parse(read("locales/en.json"))
  const tr = JSON.parse(read("locales/tr.json"))
  assert.deepEqual(Object.keys(tr).sort(), Object.keys(en).sort())
  for (const [name, table] of Object.entries({ en, tr })) {
    for (const [key, value] of Object.entries(table as Record<string, unknown>)) {
      assert.ok(typeof value === "string" && value.trim(), `${name}:${key}`)
    }
  }
  const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
  for (const key of Object.keys(en)) assert.deepEqual(placeholders(tr[key]), placeholders(en[key]), key)
})

test("sources stay free of Node, DOM, Electron, Vite and hardcoded hex colors", () => {
  const files = readdirSync(gui, { recursive: true, encoding: "utf8" }).filter((f) => /\.(js|json|toml)$/.test(f))
  assert.ok(files.includes("format.js"))
  for (const file of files) {
    const source = read(file)
    assert.doesNotMatch(source, /node:|\bdocument\.|\bwindow\.|electron|\bvite\b|innerHTML/i, file)
    assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b/i, file)
  }
  assert.ok(existsSync(join(gui, "format.js")))
})

test("unmeasured values render as a dash while real zero stays zero", () => {
  const f = load("format.js")
  for (const fn of [f.compact, f.percent, f.age]) {
    for (const unknown of [null, undefined, NaN, Infinity, "", "12", true]) assert.equal(fn(unknown), "—")
  }
  assert.equal(f.compact(0), "0")
  assert.equal(f.percent(0), "0%")
  assert.equal(f.age(0), "0s")
})

test("compact counts, percentages and ages", () => {
  const f = load("format.js")
  assert.deepEqual([950, 1500, 106_000, 999_700, 1_200_000].map(f.compact), ["950", "1.5k", "106k", "1M", "1.2M"])
  assert.equal(f.percent(0.654), "65%")
  assert.deepEqual([45_000, 12 * 60_000, 3 * 3_600_000, 2 * 86_400_000].map(f.age), ["45s", "12m", "3h", "2d"])
})

test("health follows engine thresholds and always carries a label and icon key", () => {
  const f = load("format.js")
  const at = (ratio: number | null, over = 0, thresholds?: any) => f.health(ratio, over, thresholds).state
  assert.equal(at(null), "idle")
  assert.equal(at(0.64), "healthy")
  assert.equal(at(0.65), "caution")
  assert.equal(at(0.85), "critical")
  assert.equal(at(0.2, 10), "critical")
  assert.equal(at(0.5, 0, { start: 0.4, force: 0.9 }), "caution")
  const variants = [null, 0.1, 0.7, 0.9].map((r) => f.health(r).variant)
  assert.deepEqual(variants, ["subtle", "success", "warning", "danger"])
  for (const r of [null, 0.1, 0.7, 0.9]) {
    const h = f.health(r)
    assert.equal(h.labelKey, `health.${h.state}`)
    assert.ok(h.icon)
  }
})

test("composition shares sum to 100 and stay unknown without chars", () => {
  const f = load("format.js")
  const shares = f.shares({ systemChars: 1, chatChars: 1, toolChars: 1 })
  assert.equal(shares.sys + shares.chat + shares.tools, 100)
  assert.deepEqual(plain(f.shares({ systemChars: 50, chatChars: 30, toolChars: 20 })), { sys: 50, chat: 30, tools: 20 })
  assert.equal(f.shares({ systemChars: 0, chatChars: 0, toolChars: 0 }), null)
  assert.equal(f.shares(null), null)
})

test("staleness uses the running and idle freshness windows", () => {
  const f = load("format.js")
  assert.equal(f.FRESH_RUNNING_MS, 15_000)
  assert.equal(f.FRESH_IDLE_MS, 300_000)
  const snap = { now: 1_000_000 }
  assert.equal(f.isStale(snap, 1_015_000, true), false)
  assert.equal(f.isStale(snap, 1_015_001, true), true)
  assert.equal(f.isStale(snap, 1_300_000, false), false)
  assert.equal(f.isStale(snap, 1_300_001, false), true)
  assert.equal(f.isStale(null, 1, false), true)
  assert.equal(f.isStale({}, 1, false), true)
})

test("context usage prefers native tokens and caps the limit at usable", () => {
  const f = load("format.js")
  const snap = f.normalizeSnapshot({ context: { known: true, estimatedTokens: 50_000, limitTokens: 200_000, usableTokens: 160_000 } })
  assert.deepEqual(plain(f.contextUsage(snap)), { used: 50_000, estimated: true, limit: 160_000, full: 200_000, capped: true, ratio: 0.3125, over: 0 })
  assert.equal(f.contextUsage(snap, { tokens: 170_000 }).over, 10_000)
  assert.equal(f.contextUsage(snap, { tokens: 170_000 }).estimated, false)
  // RPC unavailable: native usage and model limit still describe the context.
  const native = f.contextUsage(null, { tokens: 40_000, limit: 100_000 })
  assert.equal(native.ratio, 0.4)
  assert.equal(native.capped, false)
  const empty = f.contextUsage(null)
  assert.deepEqual([empty.used, empty.limit, empty.ratio], [null, null, null])
})

test("normalizeSnapshot keeps unknowns null and bounds untrusted fields", () => {
  const f = load("format.js")
  assert.equal(f.normalizeSnapshot(null), null)
  assert.equal(f.normalizeSnapshot([]), null)
  const empty = f.normalizeSnapshot({})
  assert.equal(empty.pruning.totalDrops, null)
  assert.equal(empty.context.breakdown, null)
  assert.equal(empty.memory.tame, null)
  assert.equal(empty.memory.error, null)
  const snap = f.normalizeSnapshot({
    context: { diagnostics: { topTools: Array.from({ length: 9 }, () => ({ name: "x".repeat(80), chars: 5 })) } },
    memory: { error: { secret: "path" }, tame: { enabled: true, mode: "bogus", health: "degraded" } },
  })
  assert.equal(snap.context.diagnostics.topTools.length, 3)
  assert.equal(snap.context.diagnostics.topTools[0].name.length, 24)
  assert.equal(snap.memory.error, "error")
  assert.equal(snap.memory.tame.mode, "off")
  assert.equal(snap.memory.tame.active, null)
})

test("saved totals and calibrated tokens stay unknown until measured", () => {
  const f = load("format.js")
  assert.deepEqual(plain(f.savings(f.normalizeSnapshot({}))), { chars: null, tokens: null, charsPerToken: 3, calibrated: false })
  const zero = f.savings(f.normalizeSnapshot({ shell: { known: true, savedChars: 0 } }))
  assert.equal(zero.chars, 0)
  const saved = f.savings(f.normalizeSnapshot({
    context: Object.fromEntries([["charsPerToken", 4]]),
    shell: { known: true, savedChars: 1000 },
    pruning: { known: true, removedChars: 100, totalRemovedChars: 3000 },
    memory: { sessionSavedChars: 2000 },
  }))
  assert.deepEqual(plain(saved), { chars: 4000, tokens: 1000, charsPerToken: 4, calibrated: true })
})

test("entry and local modules exist and the version matches the package", () => {
  for (const file of ["init.js", "views.js", "format.js"]) assert.ok(existsSync(join(gui, file)), file)
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
  assert.equal(load("views.js", { ui: makeUi(), "./format.js": load("format.js") }).VERSION, version)
})

test("sources require only host modules and local files, with no external references", () => {
  for (const file of ["init.js", "views.js", "format.js"]) {
    const source = read(file)
    const ids = [...source.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1])
    for (const id of ids) assert.match(id, /^(@opencode\/(plugin|ui)|\.\/(format|views)\.js)$/, `${file}: ${id}`)
    assert.doesNotMatch(source, /https?:\/\/|github\.com/i, file)
  }
})

test("locales use the host {{name}} placeholder form", () => {
  for (const file of ["locales/en.json", "locales/tr.json"]) {
    assert.doesNotMatch(read(file), /(^|[^{])\{\w+\}([^}]|$)/m, file)
  }
})

test("every health icon is a built-in host icon", () => {
  const dts = readFileSync(join(root, "node_modules/@opencode/plugin/gui-experimental/opencode.d.ts"), "utf8")
  const start = dts.indexOf("type BuiltinIconName =")
  const builtins = new Set([...dts.slice(start, dts.indexOf(";", start)).matchAll(/"([^"]+)"/g)].map((m) => m[1]))
  const f = load("format.js")
  for (const ratio of [null, 0.1, 0.7, 0.9]) assert.ok(builtins.has(f.health(ratio).icon), f.health(ratio).icon)
})

test("registers one panel, one session command and one session header slot", () => {
  const h = host()
  assert.equal(h.panels.length, 1)
  const { render, onFocus, ...panel } = h.panels[0]
  assert.deepEqual(panel, {
    id: "trim",
    title: "Trim",
    description: EN["panel.description"],
    icon: "window-analytics",
    width: 420,
    order: 36,
    mobile: { title: "Trim", order: 45, kind: "drawer", icon: "window-analytics" },
  })
  assert.equal(h.commands.length, 1)
  const { run, ...command } = h.commands[0]
  assert.equal(command.id, "toggle")
  assert.equal(command.section, "session")
  assert.equal(command.requiresSession, true)
  run()
  assert.deepEqual(h.toggled, [["trim", { transition: "default" }]])
  assert.equal(h.slots.length, 1)
  const { render: draw, ...slot } = h.slots[0]
  assert.deepEqual(slot, { id: "trim-header", at: "session.header", order: 20 })
  assert.doesNotMatch(read("init.js"), /AddTitlebarItem/)
})

test("no RPC runs while the panel is closed, listed or selected but hidden", async () => {
  for (const state of ["closed", "listed", "selected"]) {
    const h = host({ state })
    h.signals.routed.fire(h.session)
    h.signals.connected.fire(true)
    h.signals.event.fire(event("session.updated"))
    h.signals.changed.fire(h.session)
    h.panels[0].onFocus({ sessionId: "s1" })
    await h.tick()
    assert.equal(h.calls.length, 0, state)
  }
})

test("render is pure: no RPC, no redraw requests, stable memo, single placement", async () => {
  const h = host()
  const first = h.render()
  h.render()
  assert.equal(h.calls.length, 0)
  assert.equal(h.fired(), 0)
  assert.equal(h.builds(), 1)
  const seen = new Set<object>()
  walk(first, (node) => {
    assert.ok(!seen.has(node), `node placed twice: ${node.type}`)
    seen.add(node)
  })
})

test("hydrates from the snapshot RPC and adapts to compact, narrow and wide panes", async () => {
  const h = host()
  h.signals.routed.fire(h.session)
  await h.tick()
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].args, [
    "opencode-trim-stats",
    "snapshot",
    { sessionID: "s1" },
    { server: "local", directory: "/work", timeout: 15 },
  ])
  assert.match(texts(h.render()), /Loading/)
  await h.reply(0, ok(snapshot()))
  for (const width of [340, 420, 519, 520, 560, 679, 680, 900]) {
    const tree = h.render(width)
    const text = texts(tree)
    for (const part of ["Trim", "v0.15.4", "Healthy", "50k / 160k", "31%", "full limit 200k", "Stable", "Summaries"]) {
      assert.ok(text.includes(part), `${width}: ${part}`)
    }
    assert.doesNotMatch(text, /[a-z]+\.[a-z]+[A-Z]|\{\{|undefined|NaN|\[object/, String(width))
    assert.equal(find(tree, "kpis").props.cols, width >= 560 ? 4 : 2)
    assert.equal(find(tree, "columns"), null, "one vertical flow at every width")
    assert.deepEqual(
      find(tree, "scroll").children.map((c: any) => c.props.key),
      ["context", "kpis", "activity", "memory", "details", "settings"],
    )
    assert.equal(find(tree, "hero").type, width >= 520 ? "row" : "col")
    assert.equal(find(tree, "activity").props.cols, width >= 680 ? 2 : undefined)
    assert.equal(find(tree, "breakdown").props.cols, width >= 680 ? 2 : undefined)
    if (width >= 680) {
      assert.equal(find(tree, "activity").props.align, "stretch")
      assert.equal(find(tree, "breakdown").props.align, "stretch")
    }
    assert.equal(find(tree, "refresh").type, width < 380 ? "iconButton" : "button")
    assert.equal(find(tree, "scroll").props.scrollY, true)
    assert.equal(tree.props.clip, true)
    assert.equal(tree.props.minW, 0)
    const bar = find(tree, "composition")
    assert.deepEqual(plain(bar.children.map((c: any) => c.props.w)), ["20%", "30%", "50%"])
    assert.deepEqual(plain(bar.children.map((c: any) => c.props.fill)), ["status-danger", "status-info", "status-success"])
  }
})

test("the host's native usage wins over the plugin estimate", async () => {
  const h = host({ usage: NATIVE })
  h.signals.routed.fire(h.session)
  await h.tick()
  await h.reply(0, ok(snapshot()))
  const text = texts(h.render())
  assert.match(text, /40k \/ 160k/)
  assert.doesNotMatch(text, /Estimated/)
})

test("details are open by default and keep their body and chevron when collapsed", async () => {
  const h = await hydrated()
  let details = find(h.render(), "details")
  assert.equal(details.props.open, true)
  assert.deepEqual([details.props.arrow, details.props.icon], ["end", "bullet-list"])
  assert.match(texts(details), /grep/)
  details.props.onToggle({ open: false })
  details = find(h.render(), "details")
  assert.equal(details.props.open, false)
  assert.deepEqual([details.props.arrow, details.props.icon], ["end", "bullet-list"])
  // Rune hides the disclosure chevron of a collapsible without children.
  assert.equal(details.children.length, 1)
  assert.match(texts(details), /grep/)
})

test("session events are coalesced, filtered to the routed session and never poll deltas", async () => {
  const h = await hydrated()
  h.signals.event.fire(event("session.updated", "other"))
  h.signals.event.fire(event("session.text.delta"))
  await h.tick()
  assert.equal(h.calls.length, 1)
  for (let i = 0; i < 5; i++) h.signals.event.fire(event("session.step.ended"))
  h.signals.changed.fire(h.session)
  await h.tick()
  assert.equal(h.calls.length, 2)
  h.signals.event.fire(event("session.step.ended"))
  await h.tick()
  assert.equal(h.calls.length, 2, "waits for the request in flight")
  await h.reply(1, ok(snapshot()))
  await h.tick()
  assert.equal(h.calls.length, 3, "then runs once more")
})

test("an older response never overwrites a newer one", async () => {
  const h = await hydrated()
  find(h.render(), "refresh").props.onPress()
  find(h.render(), "refresh").props.onPress()
  await h.reply(2, ok(snapshot({ context: { known: true, estimatedTokens: 90_000, usableTokens: 160_000 } })))
  await h.reply(1, ok(snapshot({ context: { known: true, estimatedTokens: 10_000, usableTokens: 160_000 } })))
  assert.match(texts(h.render()), /90k \/ 160k/)
  assert.doesNotMatch(texts(h.render()), /10k \/ 160k/)
})

test("a response that lands after a session switch is dropped", async () => {
  const h = host()
  h.signals.routed.fire(h.session)
  await h.tick()
  h.route({ ...h.session, id: "s2" })
  await h.reply(0, ok(snapshot()))
  h.route(h.session)
  assert.doesNotMatch(texts(h.render()), /50k/)
})

test("flush queues pruning once, toasts the result and disables itself in flight", async () => {
  const h = await hydrated()
  find(h.render(), "flush").props.onPress()
  assert.equal(find(h.render(), "flush").props.disabled, true)
  assert.deepEqual(h.calls[1].args.slice(0, 3), ["opencode-trim-stats", "flush", { sessionID: "s1" }])
  await h.reply(1, ok({ queued: true, sessionID: "s1" }))
  assert.deepEqual(h.toasts, [["Success", EN["flush.queued"]]])
  assert.equal(find(h.render(), "flush").props.disabled, false)

  await h.tick()
  find(h.render(), "flush").props.onPress()
  await h.reply(h.calls.length - 1, { ok: false, status: 500, text: "" })
  assert.deepEqual(h.toasts[1], ["Error", EN["flush.failed"]])
})

test("flush is disabled when pruning is off", async () => {
  const h = await hydrated(snapshot({ engine: { pruning: false } }))
  assert.equal(find(h.render(), "flush").props.disabled, true)
  assert.equal(find(h.render(), "flush").props.help, EN["flush.disabled"])
})

test("a 400 that is not about the RPC registration stays a transient error", async () => {
  const h = host()
  h.signals.routed.fire(h.session)
  await h.tick()
  await h.reply(0, { ok: false, status: 400, text: "", json: { type: "session.not_found", message: "Session not found" } })
  assert.ok(texts(h.render()).includes(EN["state.rpcError"]))
})

test("an unregistered RPC falls back to native usage and stops background polling", async () => {
  for (const failure of [
    { ok: false, status: 404, text: "" },
    { ok: false, status: 400, text: "", json: { type: "rpc.not_found", message: "RPC not found" } },
  ]) {
    const h = host({ usage: NATIVE, limit: 100_000 })
    h.signals.routed.fire(h.session)
    await h.tick()
    await h.reply(0, failure)
    const tree = h.render()
    const text = texts(tree)
    assert.ok(text.includes(EN["state.rpcUnavailable"]))
    assert.ok(text.includes("40k / 100k"))
    assert.ok(text.includes("40%"))
    assert.equal(find(tree, "flush").props.disabled, true)
    assert.equal(find(tree, "kpis"), null)
    h.signals.event.fire(event("session.updated"))
    await h.tick()
    assert.equal(h.calls.length, 1)
    find(tree, "refresh").props.onPress()
    assert.equal(h.calls.length, 2, "manual refresh retries")
  }
})

test("a transient failure keeps the last snapshot and reports the error", async () => {
  const h = await hydrated()
  find(h.render(), "refresh").props.onPress()
  h.calls[1].reject(new Error("offline"))
  await settle()
  const text = texts(h.render())
  assert.ok(text.includes(EN["state.rpcError"]))
  assert.ok(text.includes("50k / 160k"))
})

test("an old snapshot is marked stale", async (t) => {
  const h = await hydrated()
  assert.doesNotMatch(texts(h.render()), /Stale/)
  const later = Date.now() + 300_001
  t.mock.method(Date, "now", () => later)
  assert.match(texts(h.render()), /Stale/)
})

test("without a routed session the panel shows an honest empty state", () => {
  const h = host()
  h.route(null)
  const text = texts(h.render(420, ""))
  assert.ok(text.includes(EN["state.noSession"]))
  assert.equal(h.calls.length, 0)
})

test("disposal cancels scheduled work and ignores late responses", async () => {
  const h = await hydrated()
  find(h.render(), "flush").props.onPress()
  h.signals.event.fire(event("session.updated"))
  const redraws = h.fired()
  h.signals.disposing.fire("reload")
  await h.reply(1, ok({ queued: true, sessionID: "s1" }))
  await h.tick()
  h.signals.routed.fire(h.session)
  await h.tick()
  assert.equal(h.calls.length, 2)
  assert.equal(h.toasts.length, 0)
  assert.equal(h.fired(), redraws)
})

// ---- Notices, reload recovery, identity, freshness and locale -----------------------------------

const refreshWith = async (h: any, data: unknown) => {
  find(h.render(), "refresh").props.onPress()
  await h.reply(h.calls.length - 1, ok(data))
}
const flushWith = async (h: any, response: unknown) => {
  find(h.render(), "flush").props.onPress()
  await h.reply(h.calls.length - 1, response)
}
const shows = (h: any, key: string) => texts(h.render()).includes(EN[key])
const QUEUED = { ok: true, status: 200, text: "", json: { output: { queued: true, sessionID: "s1" } } }
const drops = (totalDrops: number, revision = 1) =>
  snapshot({ revision, pruning: { known: true, totalDrops, totalRemovedChars: 6000 } })

test("failed and not-queued flush notices clear on the next successful refresh", async () => {
  for (const [response, key] of [
    [{ ok: false, status: 500, text: "" }, "flush.failed"],
    [ok({ queued: false, sessionID: "s1" }), "flush.notQueued"],
  ] as const) {
    const h = await hydrated()
    find(h.render(), "refresh").props.onPress()
    await flushWith(h, response)
    await h.reply(1, ok(snapshot()))
    assert.ok(shows(h, key), `${key}: a snapshot requested before the flush keeps it`)
    find(h.render(), "refresh").props.onPress()
    h.calls[h.calls.length - 1].reject(new Error("offline"))
    await settle()
    assert.ok(shows(h, key), `${key}: a failed refresh keeps it`)
    await refreshWith(h, snapshot())
    assert.ok(!shows(h, key), key)
  }
})

test("the queued notice clears once prune drops or the revision advance", async () => {
  for (const advanced of [drops(3), drops(2, 2)]) {
    const h = await hydrated(drops(2))
    await flushWith(h, QUEUED)
    await refreshWith(h, drops(2))
    assert.ok(shows(h, "flush.queued"))
    await refreshWith(h, advanced)
    assert.ok(!shows(h, "flush.queued"))
  }
})

test("the queued notice clears on the next step of its own session", async () => {
  const h = await hydrated()
  await flushWith(h, QUEUED)
  h.signals.event.fire(event("session.step.ended", "other"))
  h.signals.event.fire({ ...event("session.step.ended"), serverId: "remote" })
  assert.ok(shows(h, "flush.queued"))
  h.show("closed")
  h.signals.event.fire(event("session.step.ended"))
  assert.ok(!shows(h, "flush.queued"))
})

test("a server plugin reload recovers an unavailable panel, only while visible", async () => {
  const h = host()
  h.signals.routed.fire(h.session)
  await h.tick()
  await h.reply(0, { ok: false, status: 404, text: "" })
  h.signals.plugins.fire({ type: "plugin.updated", serverId: "remote", data: {} })
  await h.tick()
  assert.equal(h.calls.length, 1, "another server")
  h.show("closed")
  h.signals.plugins.fire({ type: "plugin.updated", serverId: "local", data: {} })
  await h.tick()
  assert.equal(h.calls.length, 1, "hidden")
  h.show("visible")
  h.signals.plugins.fire({ type: "plugin.updated", serverId: "local", data: {} })
  await h.tick()
  assert.equal(h.calls.length, 2)
  await h.reply(1, ok(snapshot()))
  assert.ok(!shows(h, "state.rpcUnavailable"))
  assert.match(texts(h.render()), /50k/)
})

test("a reload that lands during a request still recovers", async () => {
  const h = host()
  h.signals.routed.fire(h.session)
  await h.tick()
  h.signals.plugins.fire({ type: "plugin.updated", serverId: "local", data: {} })
  await h.tick()
  await h.reply(0, { ok: false, status: 404, text: "" })
  await h.tick()
  assert.equal(h.calls.length, 2)
})

test("events are followed on every server, not only the active one", () => {
  const h = host()
  assert.deepEqual(plain(h.subscriptions), [
    ["session.", { server: "*" }],
    ["plugin.updated", { server: "*" }],
  ])
})

test("a directory move rejects the old directory's snapshot and cache", async () => {
  const h = await hydrated()
  find(h.render(), "refresh").props.onPress()
  h.route({ ...h.session, directory: "/moved" })
  assert.doesNotMatch(texts(h.render()), /50k/, "no cached stats from the old directory")
  await h.tick()
  assert.equal(h.calls[2].args[3].directory, "/moved")
  await h.reply(1, ok(snapshot({ context: { known: true, estimatedTokens: 90_000 } })))
  assert.doesNotMatch(texts(h.render()), /90k|50k/)
})

test("a flush answered after a directory move is ignored", async () => {
  const h = await hydrated()
  find(h.render(), "flush").props.onPress()
  h.route({ ...h.session, directory: "/moved" })
  await h.reply(1, QUEUED)
  assert.equal(h.toasts.length, 0)
  assert.ok(!shows(h, "flush.queued"))
})

test("responses must name the requested session", async () => {
  for (const sessionID of [null, undefined, "s2"]) {
    const h = host()
    h.signals.routed.fire(h.session)
    await h.tick()
    await h.reply(0, ok(snapshot({ sessionID })))
    assert.ok(shows(h, "state.rpcError"), String(sessionID))
    assert.doesNotMatch(texts(h.render()), /50k/)

    const flushed = await hydrated()
    await flushWith(flushed, ok({ queued: true, sessionID }))
    assert.deepEqual(flushed.toasts, [["Error", EN["flush.failed"]]], String(sessionID))
  }
})

test("one freshness redraw is scheduled and follows the busy state", async (t) => {
  let now = 5_000_000
  t.mock.method(Date, "now", () => now)
  const h = await hydrated()
  assert.deepEqual(h.timers(), [300.001])
  h.session.busy = true
  h.signals.changed.fire(h.session)
  assert.deepEqual(h.timers(), [15.001])
  await h.tick()

  now += 15_001
  const before = h.fired()
  h.elapse()
  assert.equal(h.fired(), before + 1)
  assert.match(texts(h.render()), /Stale/)
  assert.deepEqual(h.timers(), [])
})

test("the freshness redraw is skipped while hidden and cancelled on disposal", async () => {
  const h = await hydrated()
  h.show("listed")
  let before = h.fired()
  h.elapse()
  assert.equal(h.fired(), before)

  const disposed = await hydrated()
  disposed.signals.disposing.fire("reload")
  assert.deepEqual(disposed.timers(), [])
})

test("an event missed while hidden marks the data stale until the panel refetches", async () => {
  for (const missed of ["while hidden", "just before hiding"]) {
    const h = await hydrated()
    if (missed === "while hidden") h.show("listed")
    h.signals.event.fire(event("session.step.ended"))
    h.show("listed")
    await h.tick()
    assert.equal(h.calls.length, 1, missed)
    h.show("visible")
    assert.match(texts(h.render()), /Stale/, missed)
    h.panels[0].onFocus({ sessionId: "s1" })
    await h.tick()
    assert.equal(h.calls.length, 2, missed)
    await h.reply(1, ok(snapshot()))
    assert.doesNotMatch(texts(h.render()), /Stale/, missed)
  }
})

test("a locale switch re-registers the command and leaves the panel alone", async () => {
  const h = await hydrated()
  const panel = h.panels[0]
  h.setLocale("tr")
  const TR = JSON.parse(read("locales/tr.json"))
  assert.equal(h.commands.length, 1)
  assert.equal(h.commands[0].title, TR["command.toggle"])
  assert.equal(h.commands[0].description, TR["command.toggleDesc"])
  assert.equal(h.panels.length, 1)
  assert.equal(h.panels[0], panel)
  assert.match(texts(h.render()), /Bağlam/)

  h.signals.disposing.fire("reload")
  h.setLocale("en")
  assert.equal(h.commands[0].title, TR["command.toggle"])
})

// ---- Sub-sessions ------------------------------------------------------------------------------

const SUB_SESSIONS = [
  ["parent", { parentId: "root" }],
  ["automation", { id: "ses_aut_1" }],
] as const

async function subSession(identity: Record<string, string>, engine: Record<string, unknown> = {}) {
  const h = host({ usage: NATIVE })
  Object.assign(h.session, identity)
  h.signals.routed.fire(h.session)
  await h.tick()
  await h.reply(0, ok(snapshot({ sessionID: h.session.id, engine: { ...snapshot().engine, ...engine } })))
  return h
}

const engineStates = (tree: any) =>
  Object.fromEntries(find(tree, "engine").children.map((c: any) => [c.props.key, c.props.variant]))

test("normalizeSnapshot accepts only known sub-session pruning modes", () => {
  const f = load("format.js")
  const mode = (pruneSubagents: unknown) => f.normalizeSnapshot({ engine: { pruneSubagents } }).engine.pruneSubagents
  for (const known of ["never", "emergency", "always"]) assert.equal(mode(known), known)
  for (const unknown of [undefined, null, "", "sometimes", true, 1]) assert.equal(mode(unknown), null, String(unknown))
})

test("context usage in a sub-session measures against the full uncapped limit", () => {
  const f = load("format.js")
  const snap = (pruneSubagents?: string) =>
    f.normalizeSnapshot({
      engine: { pruneSubagents },
      context: { known: true, estimatedTokens: 250_000, limitTokens: 1_000_000, usableTokens: 160_000 },
    })
  const native = { tokens: 250_000, limit: 1_000_000 }
  const full = { used: 250_000, estimated: false, limit: 1_000_000, full: 1_000_000, capped: false, ratio: 0.25, over: 0 }
  for (const mode of [undefined, "never", "emergency"]) {
    assert.deepEqual(plain(f.contextUsage(snap(mode), native, { subagent: true })), full, String(mode))
  }
  for (const root of [f.contextUsage(snap(), native), f.contextUsage(snap(), native, { subagent: false })]) {
    assert.deepEqual([root.limit, root.capped, root.over], [160_000, true, 90_000])
  }
  assert.equal(f.contextUsage(snap("always"), native, { subagent: true }).limit, 160_000)
  const off = f.normalizeSnapshot({
    engine: { pruneSubagents: "always", pruning: false },
    context: { known: true, limitTokens: 1_000_000, usableTokens: 160_000 },
  })
  assert.equal(f.contextUsage(off, native, { subagent: true }).limit, 1_000_000)
  assert.equal(f.contextUsage(off, native).limit, 160_000)
  assert.equal(f.contextUsage(snap(), undefined, { subagent: true }).limit, 1_000_000)
  assert.equal(f.contextUsage(snap(), { tokens: 1_200_000, limit: 1_000_000 }, { subagent: true }).over, 200_000)
  const unknown = f.contextUsage(null, undefined, { subagent: true })
  assert.deepEqual([unknown.limit, unknown.full, unknown.ratio, unknown.over], [null, null, null, 0])
})

const SUB_SESSION_MODES = [
  {
    mode: undefined,
    badge: { en: "Sub-session · guarded", tr: "Alt oturum · korumalı" },
    notice: {
      en: "Pruning runs only in emergencies (≥94%); auto-compaction is off.",
      tr: "Alt oturumlarda budama yalnızca acil durumda (≥%94) çalışır; otomatik sıkıştırma kapalıdır.",
    },
  },
  {
    mode: "emergency" as const,
    badge: { en: "Sub-session · guarded", tr: "Alt oturum · korumalı" },
    notice: {
      en: "Pruning runs only in emergencies (≥94%); auto-compaction is off.",
      tr: "Alt oturumlarda budama yalnızca acil durumda (≥%94) çalışır; otomatik sıkıştırma kapalıdır.",
    },
  },
  {
    mode: "never",
    badge: { en: "Disabled in sub-sessions", tr: "Alt oturumlarda çalışmaz" },
    notice: {
      en: "Context pruning and auto-compaction do not run in sub-sessions.",
      tr: "Alt oturumlarda bağlam budama ve otomatik sıkıştırma çalışmaz.",
    },
  },
] as const

test("a sub-session words its pruning mode honestly and shows the full model limit", async () => {
  const dts = readFileSync(join(root, "node_modules/@opencode/plugin/gui-experimental/opencode.d.ts"), "utf8")
  const start = dts.indexOf("type BuiltinIconName =")
  const builtins = new Set([...dts.slice(start, dts.indexOf(";", start)).matchAll(/"([^"]+)"/g)].map((m) => m[1]))
  const cases = SUB_SESSIONS.flatMap(([name, identity]) => SUB_SESSION_MODES.map((m) => ({ name, identity, ...m })))
  for (const { name, identity, mode, badge: wording, notice } of cases) {
    for (const locale of ["en", "tr"] as const) {
      const table = JSON.parse(read(`locales/${locale}.json`))
      const h = await subSession(identity, { pruneSubagents: mode })
      if (locale === "tr") h.setLocale("tr")
      for (const width of [360, 900]) {
        const tree = h.render(width)
        const text = texts(tree)
        const badge = find(tree, "subagent")
        assert.equal(badge.props.text, wording[locale], `${name} ${mode}`)
        assert.equal(badge.props.variant, "neutral")
        assert.equal(badge.props.icon, "info")
        assert.ok(builtins.has(badge.props.icon))
        assert.equal(find(tree, "health"), null)
        const card = texts(find(tree, "context"))
        assert.ok(card.includes("40k / 200k"), name)
        assert.ok(card.includes(notice[locale]), `${name} ${mode}`)
        assert.doesNotMatch(text, /160k/)
        for (const key of ["context.autoCompactOn", "context.autoCompactOff", "context.thresholds"]) {
          assert.ok(!card.includes(table[key]), key)
        }
        assert.equal(find(tree, "thresholds"), null)
        for (const key of ["context-ring", "composition", "cache"]) assert.ok(find(tree, key), key)
        assert.equal(find(tree, "flush").props.disabled, true)
        assert.equal(find(tree, "flush").props.help, table["flush.subagent"])
        const states = engineStates(tree)
        assert.equal(states.prune, "neutral")
        assert.equal(states.autoCompact, "neutral")
        assert.equal(states.vault, "success")
        assert.equal(states.tame, "success")
      }
    }
  }
})

test("a sub-session that always prunes keeps the capped view but never claims auto-compaction", async () => {
  for (const [name, identity] of SUB_SESSIONS) {
    const h = await subSession(identity, { pruneSubagents: "always" })
    const tree = h.render()
    assert.equal(find(tree, "subagent"), null, name)
    assert.equal(find(tree, "health").props.text, EN["health.healthy"])
    const card = texts(find(tree, "context"))
    assert.ok(card.includes("40k / 160k"), name)
    assert.ok(card.includes(EN["context.autoCompactOff"]), name)
    assert.ok(!card.includes(EN["context.autoCompactOn"]), name)
    assert.ok(find(tree, "thresholds"))
    assert.equal(find(tree, "flush").props.disabled, false)
    assert.equal(engineStates(tree).prune, "success")
    assert.equal(engineStates(tree).autoCompact, "neutral")
  }
})

test("a sub-session with pruning switched off says disabled in every mode", async () => {
  for (const pruneSubagents of ["always", "emergency", "never", undefined]) {
    for (const locale of ["en", "tr"] as const) {
      const table = JSON.parse(read(`locales/${locale}.json`))
      const h = await subSession({ parentId: "root" }, { pruneSubagents, pruning: false })
      if (locale === "tr") h.setLocale("tr")
      const tree = h.render()
      assert.equal(find(tree, "subagent").props.text, table["badge.subagent"], String(pruneSubagents))
      assert.equal(find(tree, "health"), null)
      const card = texts(find(tree, "context"))
      assert.ok(card.includes(table["context.subagentNotice"]), String(pruneSubagents))
      assert.ok(card.includes("40k / 200k"), String(pruneSubagents))
      assert.equal(find(tree, "thresholds"), null)
      assert.equal(find(tree, "flush").props.disabled, true)
      assert.equal(find(tree, "flush").props.help, table["flush.disabled"])
      assert.equal(engineStates(tree).prune, "neutral")
      assert.equal(engineStates(tree).autoCompact, "neutral")
    }
  }
})

test("the emergency notice names the configured critical threshold", async () => {
  for (const [critical, pct] of [[0.85, 85], [0.945, 95], [undefined, 94]] as const) {
    const h = await subSession({ parentId: "root" }, { thresholds: { start: 0.65, force: 0.8, critical } })
    assert.ok(texts(find(h.render(), "context")).includes(`(≥${pct}%)`), String(critical))
    h.setLocale("tr")
    assert.ok(texts(find(h.render(), "context")).includes(`(≥%${pct})`), String(critical))
  }
})

test("root sessions keep the capped view", async () => {
  const cases = [
    await subSession({}),
    await subSession({ parentId: "  " }),
  ]
  for (const h of cases) {
    const tree = h.render()
    assert.equal(find(tree, "subagent"), null)
    assert.equal(find(tree, "health").props.text, EN["health.healthy"])
    assert.ok(texts(tree).includes("40k / 160k"))
    assert.ok(texts(tree).includes(EN["context.autoCompactOn"]))
    assert.ok(find(tree, "thresholds"))
    assert.equal(find(tree, "flush").props.disabled, false)
    assert.equal(find(tree, "flush").props.help, EN["action.flushTooltip"])
    assert.equal(engineStates(tree).prune, "success")
    assert.equal(engineStates(tree).autoCompact, "success")
  }
})

test("the panel is rebuilt when the session turns out to be a sub-session", async () => {
  const h = await subSession({})
  assert.equal(find(h.render(), "subagent"), null)
  Object.assign(h.session, { parentId: "root" })
  assert.ok(find(h.render(), "subagent"))
})

// ---- Settings card ------------------------------------------------------------------------------

const settingsEngine = (overrides: Record<string, unknown> = {}) => ({
  ...snapshot().engine,
  shell: true,
  toolFiltering: false,
  pruneSubagents: "emergency",
  contextWindowCap: 250_000,
  contextWindowRatioCap: null,
  hasOverrides: false,
  ...overrides,
})
const openSettings = (h: any) => find(h.render(), "settings").props.onToggle({ open: true })
const settings = async (engine: Record<string, unknown> = {}) => {
  const h = await hydrated(snapshot({ engine: settingsEngine(engine) }))
  openSettings(h)
  return h
}
const node = (h: any, key: string, width?: number) => find(h.render(width), key)
const configureCalls = (h: any) => h.calls.filter((c: any) => c.args[1] === "configure")
const configured = (extra: Record<string, unknown> = {}) =>
  ok({ ok: true, persisted: true, hasOverrides: true, settings: {}, ...extra })
const patches = (h: any) => configureCalls(h).map((c: any) => plain(c.args[2]))
const presets = (h: any) => node(h, "cap-presets").children
const activePresets = (h: any) => presets(h).filter((c: any) => c.props.variant === "primary").map((c: any) => c.props.text)

test("normalizeSnapshot bounds the context cap settings", () => {
  const f = load("format.js")
  const engine = (raw: Record<string, unknown>) => f.normalizeSnapshot({ engine: raw }).engine
  for (const cap of [0, 250_000]) assert.equal(engine({ contextWindowCap: cap }).contextWindowCap, cap)
  for (const cap of [undefined, null, -1, 1.5, NaN, Infinity, "250k"]) {
    assert.equal(engine({ contextWindowCap: cap }).contextWindowCap, null, String(cap))
  }
  for (const ratio of [0.05, 0.5, 1]) assert.equal(engine({ contextWindowRatioCap: ratio }).contextWindowRatioCap, ratio)
  for (const ratio of [undefined, null, 0, 0.04, 1.01, "0.5"]) {
    assert.equal(engine({ contextWindowRatioCap: ratio }).contextWindowRatioCap, null, String(ratio))
  }
  assert.equal(engine({ hasOverrides: true }).hasOverrides, true)
  assert.equal(engine({ hasOverrides: "yes" }).hasOverrides, null)
})

test("the settings card sits at the bottom, collapsed by default with its body and chevron", async () => {
  const h = await hydrated(snapshot({ engine: settingsEngine() }))
  const scroll = node(h, "scroll")
  assert.equal(scroll.children.at(-1).props.key, "settings")
  let card = node(h, "settings")
  assert.equal(card.type, "collapsible")
  assert.equal(card.props.title, EN["settings.title"])
  assert.equal(card.props.open, false)
  assert.deepEqual([card.props.arrow, card.props.icon, card.props.badge], ["end", "settings-gear", undefined])
  assert.equal(card.children.length, 1)
  card.props.onToggle({ open: true })
  card = node(h, "settings")
  assert.equal(card.props.open, true)
  assert.deepEqual([card.props.arrow, card.props.icon], ["end", "settings-gear"])
  assert.ok(texts(card).includes(EN["settings.hint"]))
  card.props.onToggle({ open: false })
  card = node(h, "settings")
  assert.equal(card.props.open, false)
  assert.equal(card.children.length, 1)
})

test("the settings header badge flags a pending restart or custom settings while collapsed", async () => {
  const cases = [
    [{ reloadRequired: true }, "settings.reloadBadge"],
    [{ hasOverrides: true }, "settings.custom"],
    [{ reloadRequired: true, hasOverrides: true }, "settings.reloadBadge"],
  ] as const
  for (const [engine, key] of cases) {
    const h = await hydrated(snapshot({ engine: settingsEngine(engine) }))
    for (const [locale, strings] of [["en", EN], ["tr", TR]] as const) {
      h.setLocale(locale)
      const card = node(h, "settings")
      assert.equal(card.props.open, false)
      assert.equal(card.props.badge, strings[key], `${locale}: ${key}`)
    }
  }
})

test("normalizeSnapshot defaults and bounds the memory, TAME and reload settings", () => {
  const f = load("format.js")
  const engine = (raw: Record<string, unknown>) => f.normalizeSnapshot({ engine: raw }).engine
  const empty = engine({})
  assert.deepEqual([empty.memoryEnabled, empty.tameMode, empty.reloadRequired], [false, "off", false])
  assert.equal(engine({ memoryEnabled: true }).memoryEnabled, true)
  assert.equal(engine({ reloadRequired: true }).reloadRequired, true)
  for (const value of [false, "true", 1, null]) {
    assert.equal(engine({ memoryEnabled: value }).memoryEnabled, false, String(value))
    assert.equal(engine({ reloadRequired: value }).reloadRequired, false, String(value))
  }
  for (const mode of ["off", "observe", "active"]) assert.equal(engine({ tameMode: mode }).tameMode, mode)
  for (const mode of [undefined, null, "", "ACTIVE", "on", true]) {
    assert.equal(engine({ tameMode: mode }).tameMode, "off", String(mode))
  }
})

test("the Memory / Vault switch sits below the engine toggles and configures memoryEnabled", async () => {
  for (const enabled of [false, true]) {
    const h = await settings({ memoryEnabled: enabled })
    const keys = node(h, "settings-body").children.map((c: any) => c.props.key)
    assert.equal(keys.indexOf("settings-memory"), keys.indexOf("settings-toggles") + 1)
    assert.ok(keys.indexOf("settings-memory") < keys.indexOf("settings-subagents"))
    assert.ok(texts(node(h, "tile-memoryEnabled")).includes(EN["settings.memoryEnabled"]))
    const toggle = node(h, "toggle-memoryEnabled")
    assert.deepEqual(
      [toggle.type, toggle.props.checked, toggle.props.disabled, toggle.props.label],
      ["switch", enabled, false, EN["settings.memoryEnabled"]],
    )
    toggle.props.onChange({ checked: !enabled })
    assert.deepEqual(patches(h), [{ sessionID: "s1", memoryEnabled: !enabled }])
    assert.equal(node(h, "toggle-memoryEnabled").props.disabled, true)
    await h.reply(1, configured({ reloadRequired: true }))
    assert.equal(h.calls[2].args[1], "snapshot")
    await h.reply(2, ok(snapshot({ engine: settingsEngine({ memoryEnabled: !enabled, reloadRequired: true }) })))
    assert.equal(node(h, "toggle-memoryEnabled").props.checked, !enabled)
    assert.ok(node(h, "settings-reload"))
  }
})

test("the TAME segmented control configures each mode and ignores no-op or concurrent picks", async () => {
  const unknown = await settings()
  assert.equal(node(unknown, "tame-mode").props.value, "off")

  for (const [from, to] of [["off", "observe"], ["observe", "active"], ["active", "off"]]) {
    const h = await settings({ tameMode: from })
    const control = node(h, "tame-mode")
    assert.equal(control.type, "segmented")
    assert.equal(control.props.value, from)
    assert.equal(control.props.showLabels, true)
    assert.deepEqual(plain(control.props.items), [
      { id: "off", label: EN["settings.tame.off"] },
      { id: "observe", label: EN["settings.tame.observe"] },
      { id: "active", label: EN["settings.tame.active"] },
    ])
    control.props.onChange({ value: from })
    control.props.onChange({ value: "bogus" })
    assert.equal(configureCalls(h).length, 0)
    control.props.onChange({ value: to })
    node(h, "tame-mode").props.onChange({ value: to })
    assert.deepEqual(patches(h), [{ sessionID: "s1", tameMode: to }])
    await h.reply(1, configured({ reloadRequired: true }))
    await h.reply(2, ok(snapshot({ engine: settingsEngine({ tameMode: to }) })))
    assert.equal(node(h, "tame-mode").props.value, to)
  }
})

test("a pending reload is announced inside the Memory & TAME block in both locales", async () => {
  const expected = {
    en: ["Reload plugin", "Memory / Vault and TAME changes take effect after toggling the plugin off and on, or restarting OpenCode."],
    tr: ["Eklentiyi yenile", "Bellek / Vault ve TAME değişiklikleri eklenti kapatılıp açıldığında veya OpenCode yeniden başlatıldığında devreye girer."],
  }
  for (const strings of [EN, TR]) {
    for (const key of ["settings.reloadBadge", "settings.reloadHint"]) assert.doesNotMatch(strings[key], /Ctrl\+R/i, key)
  }
  for (const locale of ["en", "tr"] as const) {
    const h = await settings({ reloadRequired: true })
    if (locale === "tr") h.setLocale("tr")
    const block = node(h, "settings-memory")
    const notice = find(block, "settings-reload")
    const badge = find(notice, "settings-reload-badge")
    assert.deepEqual([badge.type, badge.props.text, badge.props.variant], ["badge", expected[locale][0], "warning"])
    assert.ok(texts(notice).includes(expected[locale][1]))

    const quiet = await settings({ reloadRequired: false })
    if (locale === "tr") quiet.setLocale("tr")
    assert.equal(node(quiet, "settings-reload"), null)
    const text = texts(node(quiet, "settings"))
    for (const part of expected[locale]) assert.ok(!text.includes(part), `${locale}: ${part}`)
  }
})

test("the toggle grid shows four switches in two columns", async () => {
  const h = await settings()
  for (const width of [340, 900]) {
    const grid = node(h, "settings-toggles", width)
    assert.equal(grid.props.cols, 2)
    assert.equal(grid.children.length, 4)
  }
  const fields = ["shell", "toolFiltering", "pruning", "autoCompact"]
  assert.deepEqual(
    fields.map((f) => [node(h, `toggle-${f}`).type, node(h, `toggle-${f}`).props.checked, node(h, `toggle-${f}`).props.label]),
    [
      ["switch", true, EN["settings.shell"]],
      ["switch", false, EN["settings.toolFiltering"]],
      ["switch", true, EN["settings.pruning"]],
      ["switch", true, EN["settings.autoCompact"]],
    ],
  )
})

test("a switch configures once, locks the controls and refreshes the panel without a toast", async () => {
  for (const field of ["shell", "toolFiltering", "pruning", "autoCompact"]) {
    const h = await settings()
    node(h, `toggle-${field}`).props.onChange({ checked: false })
    node(h, `toggle-${field}`).props.onChange({ checked: true })
    assert.equal(configureCalls(h).length, 1, "one change at a time")
    assert.deepEqual(plain(h.calls[1].args), [
      "opencode-trim-stats",
      "configure",
      { sessionID: "s1", [field]: false },
      { server: "local", directory: "/work", timeout: 15 },
    ])
    assert.equal(node(h, `toggle-${field}`).props.disabled, true)
    await h.reply(1, configured())
    assert.equal(h.calls[2].args[1], "snapshot")
    assert.equal(node(h, `toggle-${field}`).props.disabled, false)
    await h.reply(2, ok(snapshot({ engine: settingsEngine({ [field]: false }) })))
    assert.equal(node(h, `toggle-${field}`).props.checked, false)
    assert.deepEqual(h.toasts, [])
  }
})

test("the sub-session policy is a labelled segmented control", async () => {
  const h = await settings({ pruneSubagents: "never" })
  const control = node(h, "subagent-policy")
  assert.equal(control.type, "segmented")
  assert.equal(control.props.value, "never")
  assert.equal(control.props.showLabels, true)
  assert.deepEqual(plain(control.props.items), [
    { id: "emergency", label: EN["settings.subagents.emergency"] },
    { id: "never", label: EN["settings.subagents.never"] },
    { id: "always", label: EN["settings.subagents.always"] },
  ])
  control.props.onChange({ value: "always" })
  assert.deepEqual(patches(h), [{ sessionID: "s1", pruneSubagents: "always" }])
  const unknown = await settings({ pruneSubagents: undefined })
  assert.equal(node(unknown, "subagent-policy").props.value, "emergency")
})

test("fixed context presets highlight the active cap and clear the ratio", async () => {
  const h = await settings()
  assert.equal(node(h, "cap-mode").props.value, "tokens")
  assert.equal(node(h, "cap-mode").props.showLabels, true)
  assert.equal(node(h, "cap-presets", 340).props.cols, 2)
  assert.equal(node(h, "cap-presets", 420).props.cols, 3)
  assert.deepEqual(presets(h).map((c: any) => c.props.text), ["120k", "180k", "250k", "400k", "600k", "850k", EN["settings.cap.full"]])
  assert.deepEqual(activePresets(h), ["250k"])
  assert.equal(node(h, "cap-preview"), null)
  presets(h)[6].props.onPress()
  assert.deepEqual(patches(h), [{ sessionID: "s1", contextWindowCap: 0, contextWindowRatioCap: null }])
  assert.ok(presets(h).every((c: any) => c.props.disabled))
  assert.deepEqual(activePresets(await settings({ contextWindowCap: 0 })), [EN["settings.cap.full"]])
})

test("the Model % tab reveals its presets before a ratio is picked and previews the limit", async () => {
  const h = host({ limit: 1_000_000 })
  h.signals.routed.fire(h.session)
  await h.tick()
  await h.reply(0, ok(snapshot({ engine: settingsEngine() })))
  openSettings(h)
  node(h, "cap-mode").props.onChange({ value: "percent" })
  assert.equal(node(h, "cap-mode").props.value, "percent")
  assert.deepEqual(presets(h).map((c: any) => c.props.text), ["25%", "33%", "45%", "60%", "75%", "85%", "95%"])
  assert.deepEqual(activePresets(h), [])
  assert.equal(node(h, "cap-preview"), null)
  assert.equal(configureCalls(h).length, 0, "switching tabs changes nothing on the server")

  presets(h)[1].props.onPress()
  assert.deepEqual(patches(h), [{ sessionID: "s1", contextWindowRatioCap: 0.33 }])
  await h.reply(1, configured())
  assert.equal(node(h, "cap-mode").props.value, "percent", "no flash back while the refresh is pending")
  await h.reply(2, ok(snapshot({ engine: settingsEngine({ contextWindowRatioCap: 0.33 }) })))
  assert.equal(node(h, "cap-mode").props.value, "percent")
  assert.deepEqual(activePresets(h), ["33%"])
  assert.equal(node(h, "cap-preview").content, "33% × 1M = 330k")

  node(h, "cap-mode").props.onChange({ value: "tokens" })
  assert.equal(presets(h).length, 7)
  assert.deepEqual(activePresets(h), [], "a ratio overrides the fixed cap")
  assert.equal(node(h, "cap-preview"), null)
})

test("the smallest ratio the server accepts opens the Model % tab", async () => {
  const lowest = await settings({ contextWindowRatioCap: 0.05 })
  assert.equal(node(lowest, "cap-mode").props.value, "percent")
  assert.equal(node(lowest, "cap-preview").content, "5% × 200k = 10k")
  const ignored = await settings({ contextWindowRatioCap: 0.04 })
  assert.equal(node(ignored, "cap-mode").props.value, "tokens")
  assert.equal(node(ignored, "cap-preview"), null)
})

test("the tab override is dropped once a fixed cap change is confirmed", async () => {
  const h = await settings({ contextWindowRatioCap: 0.5 })
  assert.equal(node(h, "cap-mode").props.value, "percent")
  node(h, "cap-mode").props.onChange({ value: "tokens" })
  presets(h)[0].props.onPress()
  await h.reply(1, configured())
  await h.reply(2, ok(snapshot({ engine: settingsEngine({ contextWindowCap: 120_000 }) })))
  assert.deepEqual(activePresets(h), ["120k"])
  await refreshWith(h, snapshot({ engine: settingsEngine({ contextWindowRatioCap: 0.75 }) }))
  assert.equal(node(h, "cap-mode").props.value, "percent", "follows the server again")
})

test("Reset appears only with overrides, restores the defaults and says so", async () => {
  const plainCard = await settings()
  assert.equal(node(plainCard, "settings-reset"), null)
  assert.ok(!texts(node(plainCard, "settings")).includes(EN["settings.custom"]))

  const h = await settings({ hasOverrides: true })
  assert.ok(texts(node(h, "settings")).includes(EN["settings.custom"]))
  const reset = node(h, "settings-reset")
  assert.deepEqual([reset.type, reset.props.text, reset.props.icon, reset.props.variant], ["button", EN["settings.reset"], "reset", "ghost"])
  node(h, "cap-mode").props.onChange({ value: "percent" })
  reset.props.onPress()
  assert.deepEqual(patches(h), [{ sessionID: "s1", reset: true }])
  await h.reply(1, configured({ hasOverrides: false }))
  await h.reply(2, ok(snapshot({ engine: settingsEngine() })))
  assert.equal(node(h, "cap-mode").props.value, "tokens")
  assert.equal(node(h, "settings-reset"), null)
  assert.deepEqual(h.toasts, [["Success", EN["settings.resetDone"]]])
})

test("a failed configure reports an error and unlocks the controls", async () => {
  const failures = [{ ok: false, status: 500, text: "" }, ok({ ok: false }), null]
  for (const response of failures) {
    const h = await settings()
    node(h, "toggle-shell").props.onChange({ checked: false })
    if (response) await h.reply(1, response)
    else {
      h.calls[1].reject(new Error("timeout"))
      await settle()
    }
    assert.deepEqual(h.toasts, [["Error", EN["settings.failed"]]])
    assert.equal(h.calls.length, 2, "nothing to refresh")
    assert.equal(node(h, "toggle-shell").props.disabled, false)
    assert.equal(node(h, "toggle-shell").props.checked, true)
  }
})

test("a configure answered after a route change or disposal stays quiet", async () => {
  const moved = await settings()
  node(moved, "toggle-shell").props.onChange({ checked: false })
  moved.route({ ...moved.session, directory: "/moved" })
  await moved.reply(1, { ok: false, status: 500, text: "" })
  assert.equal(moved.toasts.length, 0)

  const disposed = await settings({ hasOverrides: true })
  const toggle = node(disposed, "toggle-shell")
  node(disposed, "settings-reset").props.onPress()
  disposed.signals.disposing.fire("reload")
  const redraws = disposed.fired()
  await disposed.reply(1, configured())
  toggle.props.onChange({ checked: false })
  assert.equal(disposed.calls.length, 2)
  assert.equal(disposed.toasts.length, 0)
  assert.equal(disposed.fired(), redraws)
})

test("the settings card is translated in both tabs and locales", async () => {
  for (const locale of ["en", "tr"] as const) {
    const h = await settings({ hasOverrides: true, contextWindowRatioCap: 0.5 })
    if (locale === "tr") h.setLocale("tr")
    const percentTab = texts(node(h, "settings", 340))
    node(h, "cap-mode").props.onChange({ value: "tokens" })
    for (const text of [percentTab, texts(node(h, "settings", 340))]) {
      assert.doesNotMatch(text, /settings\.(?!json)[a-z]|\{\{|undefined|NaN|\[object/, locale)
    }
  }
})

// ---- Mock Rune host ----------------------------------------------------------------------------

const EN: Record<string, string> = JSON.parse(read("locales/en.json"))
const TR: Record<string, string> = JSON.parse(read("locales/tr.json"))
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const ok = (output: unknown) => ({ ok: true, status: 200, text: "", json: { output } })
const event = (type: string, sessionID = "s1") => ({ type, serverId: "local", data: { sessionID } })
const NATIVE = { input: 30_000, output: 500, reasoning: 0, cacheRead: 9_000, cacheWrite: 1_000 }

function makeUi(): any {
  return new Proxy(
    {},
    {
      get: (_, type: string) => (first: any, second?: any, third?: any) => {
        if (type === "text") return { type, props: second ?? {}, children: [], content: first }
        if (type === "icon") return { type, props: second ?? {}, children: [], name: first }
        // Containers also take (style, props, children).
        const styled = second !== undefined && !Array.isArray(second)
        const props = styled ? { ...first, ...second } : (first ?? {})
        return { type, props, children: ((styled ? third : second) ?? []).filter(Boolean) }
      },
    },
  )
}

function walk(node: any, visit: (node: any) => void): void {
  if (!node) return
  visit(node)
  for (const child of node.children) walk(child, visit)
}

function texts(tree: any): string {
  const out: string[] = []
  walk(tree, (node) => {
    const items = (node.props.items ?? []).map((item: any) => item.label)
    for (const value of [node.content, node.props.text, node.props.title, node.props.label, ...items]) {
      if (typeof value === "string" || typeof value === "number") out.push(String(value))
    }
  })
  return out.join("\n")
}

function find(tree: any, key: string): any {
  let found: any = null
  walk(tree, (node) => {
    if (node.props.key === key) found = node
  })
  return found
}

function signal() {
  const listeners = new Set<(...args: any[]) => void>()
  return {
    Connect(callback: (...args: any[]) => void) {
      listeners.add(callback)
      return { Disconnect: () => void listeners.delete(callback) }
    },
    fire(...args: any[]) {
      for (const listener of [...listeners]) listener(...args)
    },
  }
}

function snapshot(overrides: Record<string, any> = {}) {
  return {
    now: 1_000_000,
    sessionID: "s1",
    since: 400_000,
    revision: 1,
    engine: { enabled: true, pruning: true, autoCompact: true, thresholds: { start: 0.65, force: 0.85, critical: 0.94 } },
    context: {
      known: true,
      estimatedTokens: 50_000,
      usableTokens: 160_000,
      limitTokens: 200_000,
      breakdown: { systemChars: 20, chatChars: 30, toolChars: 50 },
      diagnostics: { toolSchemaChars: 900, toolCount: 4, topTools: [{ name: "grep", chars: 800 }] },
    },
    shell: { known: true, savedChars: 3000 },
    pruning: { known: true, totalRemovedChars: 6000 },
    cache: { policy: "stable", hitRate: 0.8 },
    compaction: { known: true, autoEvents: 1, manualEvents: 0, totalReducedTokens: 5000, lastAt: 280_000 },
    memory: {
      enabled: true,
      active: true,
      error: null,
      summaries: 3,
      vaultRefs: 2,
      dbBytes: 2048,
      tame: { enabled: true, mode: "active", health: "degraded", active: 2, gapUnknown: true, streamConnected: false },
    },
    ...overrides,
  }
}

function host({
  state = "visible",
  usage = null,
  limit = 200_000,
  dialog = true,
}: { state?: string; usage?: Record<string, number> | null; limit?: number; dialog?: boolean } = {}) {
  const confirms: Array<{ spec: any; resolve: (v: unknown) => void; reject: (e: unknown) => void }> = []
  const toast = (kind: string) => (title: string, body?: string) =>
    void toasts.push(body === undefined ? [kind, title] : [kind, title, body])
  const session = {
    id: "s1",
    serverId: "local",
    directory: "/work",
    busy: false,
    version: 1,
    providerId: "p",
    modelId: "m",
    usage: usage ?? undefined,
  }
  let routed: any = session
  const signals = {
    routed: signal(),
    changed: signal(),
    models: signal(),
    connected: signal(),
    event: signal(),
    plugins: signal(),
    locale: signal(),
    disposing: signal(),
  }
  const subscriptions: any[] = []
  let table = EN
  let localeId = "en"
  const panels: any[] = []
  const commands: any[] = []
  const slots: any[] = []
  const opened: any[] = []
  const toggled: any[] = []
  const toasts: any[] = []
  const calls: Array<{ args: any[]; resolve: (v: unknown) => void; reject: (e: unknown) => void }> = []
  let queue: Array<{ run: () => void; seconds: number; cancelled: boolean }> = []
  let fired = 0
  const schedule = (run: () => void, seconds = 0) => {
    const entry = { run, seconds, cancelled: false }
    queue.push(entry)
    return { cancel: () => void (entry.cancelled = true) }
  }
  // Short work (defer and the event throttle) runs on tick; long timers only when elapsed.
  const drain = (due: (seconds: number) => boolean) => {
    const ready = queue.filter((e) => due(e.seconds))
    queue = queue.filter((e) => !due(e.seconds))
    for (const entry of ready) if (!entry.cancelled) entry.run()
  }
  const services: Record<string, any> = {
    Sessions: {
      Get: (id: string) => (routed?.id === id ? routed : id === session.id ? session : null),
      Routed: () => routed,
      RoutedChanged: signals.routed,
      Changed: signals.changed,
    },
    Server: {
      RpcAsync: (...args: any[]) =>
        new Promise((resolve, reject) => void calls.push({ args, resolve, reject })),
      OnEvent: (prefix: string, options: unknown) => {
        subscriptions.push([prefix, options])
        return prefix === "session." ? signals.event : signals.plugins
      },
      Connected: signals.connected,
    },
    Models: { Get: () => ({ contextLimit: limit }), Changed: signals.models },
    Layout: {
      PanelState: () => state,
      TogglePanel: (...args: any[]) => void toggled.push(args),
      OpenPanel: (...args: any[]) => void opened.push(args),
    },
    I18n: {
      T: (key: string, args: Record<string, unknown> = {}) =>
        (table[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(args[name] ?? "")),
      Locale: () => ({ id: localeId }),
      Changed: signals.locale,
    },
    Toast: { Success: toast("Success"), Info: toast("Info"), Error: toast("Error") },
  }
  if (dialog) {
    services.Dialog = {
      ConfirmAsync: (spec: any) => new Promise((resolve, reject) => void confirms.push({ spec, resolve, reject })),
    }
  }
  const ctx = {
    GetService: (name: string) => {
      assert.ok(services[name], `unexpected service ${name}`)
      return services[name]
    },
    AddPanel: (spec: any) => void panels.push(spec),
    AddSlot: (spec: any) => void slots.push(spec),
    AddCommand: (spec: any) => {
      commands.push(spec)
      return { Withdraw: () => void commands.splice(commands.indexOf(spec), 1), Refresh: () => {} }
    },
    CreateSignal: () => ({ Fire: () => void fired++, Version: () => fired }),
    Disposing: signals.disposing,
  }
  const format = load("format.js")
  const ui = makeUi()
  const views = load("views.js", { ui, "./format.js": format })
  const task = {
    defer: (run: () => void) => schedule(run),
    delay: (seconds: number, run: () => void) => schedule(run, seconds),
  }
  load(
    "init.js",
    { plugin: { defineWindow: (setup: (c: unknown) => void) => ({ setup }) }, "./format.js": format, "./views.js": views },
    task,
  ).setup(ctx)

  const memo = new Map<string, { version: unknown; node: unknown }>()
  let builds = 0
  const view = {
    Memo(key: string, version: unknown, build: () => unknown) {
      const hit = memo.get(key)
      if (hit && hit.version === version) return hit.node
      builds++
      const node = build()
      memo.set(key, { version, node })
      return node
    },
    Handler: (callback: unknown) => callback,
  }
  return {
    session,
    signals,
    panels,
    commands,
    slots,
    opened,
    header: (props: Record<string, unknown> = {}): any =>
      slots[0].render(view, { sessionId: "s1", directory: "/work", server: "local", active: true, compact: false, ...props }),
    toggled,
    toasts,
    calls,
    confirms,
    async confirm(value: unknown, index = confirms.length - 1) {
      assert.ok(confirms[index], `no confirm ${index}`)
      confirms[index].resolve(value)
      await settle()
    },
    fired: () => fired,
    builds: () => builds,
    route(next: any) {
      routed = next
      signals.routed.fire(next ?? undefined)
    },
    render: (width = 420, sessionId: string = routed?.id ?? ""): any =>
      panels[0].render(view, { sessionId, directory: "/work", width, height: 800, active: true, placement: "side" }),
    async tick() {
      drain((seconds) => seconds <= 1)
      await settle()
    },
    elapse: () => drain((seconds) => seconds > 1),
    timers: () => queue.filter((e) => !e.cancelled && e.seconds > 1).map((e) => e.seconds),
    subscriptions,
    show: (next: string) => void (state = next),
    setLocale(id: "en" | "tr") {
      localeId = id
      table = JSON.parse(read(`locales/${id}.json`))
      signals.locale.fire({ id })
    },
    async reply(index: number, response: unknown) {
      assert.ok(calls[index], `no call ${index}`)
      calls[index].resolve(response)
      await settle()
    },
  }
}

async function hydrated(data: unknown = snapshot()) {
  const h = host()
  h.signals.routed.fire(h.session)
  await h.tick()
  await h.reply(0, ok(data))
  return h
}

// ---- Session header slot ------------------------------------------------------------------------

test("the header slot draws nothing without a session and never calls the server", async () => {
  const h = host({ state: "closed" })
  assert.equal(h.header({ sessionId: undefined }), null)
  h.header()
  h.header({ compact: true })
  await h.tick()
  assert.equal(h.calls.length, 0)
  assert.equal(h.fired(), 0)
})

test("the header button shows real cached savings only, per session identity", async () => {
  const cold = host()
  assert.equal(cold.header().props.text, "Trim")
  const h = await hydrated()
  const button = h.header()
  assert.equal(button.type, "button")
  assert.equal(button.props.text, "Trim · -9k")
  assert.equal(button.props.variant, "neutral")
  assert.equal(button.props.size, "small")
  assert.equal(button.props.icon, "window-analytics")
  assert.equal(button.props.help, EN["command.toggle"])
  assert.equal(h.header({ directory: "/elsewhere" }).props.text, "Trim")
  assert.equal(h.header({ server: "remote" }).props.text, "Trim")
  h.show("closed")
  assert.equal(h.header().props.variant, "ghost")
  const zero = await hydrated(snapshot({ shell: {}, pruning: { known: true, totalRemovedChars: 0 }, memory: {} }))
  assert.equal(zero.header().props.text, "Trim")
})

test("the compact header is an icon button and both forms toggle the panel for their session", async () => {
  const h = host({ state: "closed" })
  h.signals.routed.fire(h.session)
  await h.tick()
  const compact = h.header({ compact: true })
  assert.equal(compact.type, "iconButton")
  assert.equal(compact.props.icon, "window-analytics")
  assert.equal(compact.props.label, EN["panel.title"])
  assert.equal(compact.props.help, EN["command.toggle"])
  const before = h.fired()
  h.show("visible")
  compact.props.onPress()
  h.header().props.onPress()
  assert.deepEqual(plain(h.toggled), Array(2).fill(["trim", { sessionId: "s1", transition: "default" }]))
  assert.ok(h.fired() > before)
  await h.tick()
  assert.equal(h.calls.length, 1)
})

// ---- Context link, telemetry and visual blocks -------------------------------------------------

test("the context button opens the host context panel and needs a session", async () => {
  const h = await hydrated()
  const button = find(h.render(), "open-context")
  assert.equal(button.props.text, EN["action.context"])
  assert.equal(button.props.disabled, false)
  button.props.onPress()
  assert.deepEqual(plain(h.opened), [["context:main", { sessionId: "s1", transition: "default" }]])
})

test("normalizeSnapshot preserves every emitted telemetry field and bounds live shell items", () => {
  const f = load("format.js")
  const raw = rich()
  const snap = f.normalizeSnapshot(raw)
  for (const section of ["engine", "shell", "filtering", "pruning", "compaction", "memory"] as const) {
    for (const key of Object.keys(raw[section])) assert.ok(key in snap[section], `${section}.${key}`)
  }
  for (const key of Object.keys(raw.memory.tame)) assert.ok(key in snap.memory.tame, `tame.${key}`)
  assert.equal(snap.context.source, "event-model")
  assert.equal(snap.context.media, true)
  assert.equal(snap.shell.activeItems.length, 3)
  assert.deepEqual(plain(snap.shell.activeItems[1]), { label: "shell", elapsedMs: 0, state: "running", duplicate: false })
  assert.equal(snap.pruning.lastReason, "subagent-protected")
  const empty = f.normalizeSnapshot({})
  assert.deepEqual([empty.shell.active, empty.shell.activeItems.length, empty.memory.recalls, empty.context.media], [null, 0, null, null])
})

test("the hero card draws the context ring, threshold pills and prompt cache", async () => {
  const h = await hydrated()
  const card = find(h.render(), "context")
  const ring = find(card, "context-ring")
  assert.equal(ring.type, "progressCircle")
  assert.equal(ring.props.percentage, 31)
  assert.equal(ring.props.progress, "status-success")
  const used = find(card, "context-used")
  assert.equal(used.type, "metric")
  assert.deepEqual([used.props.value, used.props.tabular, used.props.animate], [50_000, true, true])
  assert.deepEqual(find(card, "thresholds").children.slice(1).map((c: any) => c.props.text), ["65%", "85%", "94%"])
  assert.equal(find(card, "cache-ring").props.percentage, 80)
  assert.match(texts(find(card, "cache")), /Stable/)
  const unmeasured = await hydrated(snapshot({ context: {}, cache: {} }))
  assert.equal(find(unmeasured.render(), "context-ring"), null)
  assert.equal(find(unmeasured.render(), "cache-ring"), null)
})

test("KPI tiles animate measured numbers and show a dash for unmeasured ones", async () => {
  const h = await hydrated(rich())
  const kpis = find(h.render(), "kpis")
  assert.deepEqual(kpis.children.map((c: any) => c.props.key), ["saved", "drops", "compactions", "session"])
  assert.equal(find(kpis, "drops").children[1].props.value, 7)
  assert.match(texts(find(kpis, "drops")), /Subagent protected/)
  const empty = await hydrated({ sessionID: "s1" })
  for (const tile of find(empty.render(), "kpis").children) assert.equal(tile.children[1].type, "text")
})

test("the pipeline card splits savings by stage and reports engine status", async () => {
  const h = await hydrated(rich())
  const card = find(h.render(), "pipeline")
  assert.deepEqual(
    ["shell", "filter", "prune"].map((k) => find(card, `bar-${k}`).props.value),
    [25, 25, 50],
  )
  assert.match(texts(find(card, "stage-shell")), /10 runs/)
  assert.match(texts(find(card, "stage-prune")), /7 drops/)
  const pills = find(card, "engine").children
  assert.deepEqual(pills.map((p: any) => p.props.key), ["shell", "filter", "prune", "autoCompact", "vault", "tame"])
  assert.equal(pills[1].props.variant, "neutral")
  assert.equal(pills[1].props.label, "Filter: Off")
  assert.equal(pills[0].props.variant, "success")

  const persisted = await hydrated({
    sessionID: "s1",
    memory: { sessionShellSavedChars: 100, sessionFilterSavedChars: 100, sessionPruneSavedChars: 200 },
  })
  assert.equal(find(persisted.render(), "bar-prune").props.value, 50)
})

test("compaction, live shell and memory cards appear only with real data", async () => {
  const h = await hydrated(rich())
  const tree = h.render()
  const compaction = texts(find(tree, "compaction"))
  for (const part of ["80k → 20k", "−75%", "2 auto", "1 manual", "1 failed", "Effective"]) {
    assert.ok(compaction.includes(part), part)
  }
  assert.equal(find(tree, "compaction-bar").props.value, 25)
  const shell = texts(find(tree, "shell-activity"))
  for (const part of ["npm test", "1m", "Stale", "Duplicate"]) assert.ok(shell.includes(part), part)
  assert.equal(find(tree, "recall-bar").props.value, 75)
  const memory = texts(find(tree, "memory"))
  for (const part of ["10 candidates", "6 accepted", "2 rejected", "1 linked", "1 conflicts", "4.1kB"]) {
    assert.ok(memory.includes(part), part)
  }
  assert.deepEqual(find(tree, "funnel").children.map((c: any) => c.props.w), ["60%", "20%", "10%", "10%"])

  const quiet = await hydrated(snapshot({ compaction: {}, memory: {} }))
  for (const key of ["compaction", "shell-activity", "memory"]) assert.equal(find(quiet.render(), key), null, key)
  const running = await hydrated(snapshot({ compaction: { running: true } }))
  assert.match(texts(find(running.render(), "compaction")), /Running/)
})

test("details rank tool consumers and compare context overhead visually", async () => {
  const h = await hydrated(rich())
  const details = find(h.render(), "details")
  assert.equal(find(details, "tool-bar-0").props.value, 80)
  assert.equal(find(details, "tool-bar-1").props.value, 20)
  const tools = texts(find(details, "top-tools"))
  for (const part of ["#1", "grep", "80%", "#2", "read"]) assert.ok(tools.includes(part), part)
  for (const key of ["system", "schema", "chat", "tools"]) assert.ok(find(details, `overhead-${key}`), key)
  const overhead = texts(find(details, "overhead"))
  for (const part of ["4 tools", "3.5 chars/tok", "Media"]) assert.ok(overhead.includes(part), part)
  const empty = await hydrated({ sessionID: "s1" })
  assert.ok(texts(find(empty.render(), "details")).includes(EN["details.empty"]))
})

test("every rendered icon is a built-in host icon and no label leaks a key in either locale", async () => {
  const dts = readFileSync(join(root, "node_modules/@opencode/plugin/gui-experimental/opencode.d.ts"), "utf8")
  const start = dts.indexOf("type BuiltinIconName =")
  const builtins = new Set([...dts.slice(start, dts.indexOf(";", start)).matchAll(/"([^"]+)"/g)].map((m) => m[1]))
  for (const file of ["init.js", "views.js", "format.js"]) {
    for (const match of read(file).matchAll(/icon(?: = |: )"([^"]+)"/g)) assert.ok(builtins.has(match[1]), match[1])
  }
  const variants = [
    rich(),
    withUpdate(),
    withUpdate({ updateAvailable: false, restartRequired: true }),
    snapshot({ engine: { pruning: false }, cache: { policy: "off" } }),
    rich({ compaction: { known: true, running: true, verification: "grew" }, cache: { policy: "bust", hitRate: 0 } }),
    rich({ compaction: { known: true, verification: "under-reduced" }, memory: { enabled: true, error: "locked" } }),
  ]
  for (const locale of ["en", "tr"] as const) {
    for (const data of variants) {
      const h = await hydrated(data)
      if (locale === "tr") h.setLocale("tr")
      for (const tree of [h.render(360), h.render(900), h.header(), h.header({ compact: true })]) {
        walk(tree, (node) => {
          for (const icon of [node.props.icon, node.type === "icon" ? node.name : undefined]) {
            if (icon !== undefined) assert.ok(builtins.has(icon), String(icon))
          }
          if (node.type === "metric") assert.ok(Number.isFinite(node.props.value))
          if (node.type === "progressCircle") assert.ok(node.props.percentage >= 0 && node.props.percentage <= 100)
        })
        assert.doesNotMatch(
          texts(tree),
          /\b(action|badge|cache|compaction|context|details|engine|kpi|memory|pipeline|reason|shell|subsession|tame|update|verification)\.[a-z]|\{\{|undefined|NaN|\[object/,
          locale,
        )
      }
    }
  }
})

function rich(overrides: Record<string, any> = {}): any {
  return snapshot({
    engine: {
      enabled: true, shell: true, toolFiltering: false, pruning: true, compactionInputPruning: true, autoCompact: true,
      thresholds: { start: 0.65, force: 0.85, critical: 0.94 },
    },
    context: {
      known: true, estimatedTokens: 50_000, usableTokens: 160_000, limitTokens: 200_000, source: "event-model", media: true,
      ["charsPerToken"]: 3.5,
      breakdown: { systemChars: 2000, chatChars: 3000, toolChars: 1000 },
      diagnostics: { toolSchemaChars: 900, toolCount: 4, topTools: [{ name: "grep", chars: 800 }, { name: "read", chars: 200 }] },
    },
    shell: {
      known: true, runs: 10, changed: 4, savedChars: 1000, active: 2, stale: 1, duplicateRunning: 1, failed: 1,
      activeItems: [
        { label: "npm test", elapsedMs: 65_000, state: "stale", duplicate: true },
        {},
        { label: "make", elapsedMs: 5, state: "running" },
        { label: "extra" },
      ],
    },
    filtering: { known: true, runs: 3, changed: 1, savedChars: 1000 },
    pruning: {
      known: true, calls: 5, drops: 2, removedChars: 500, totalDrops: 7, totalRemovedChars: 2000,
      lastReason: "subagent-protected", lastAt: 900_000, allowNewDrops: true,
    },
    compaction: {
      known: true, running: false, autoEvents: 2, manualEvents: 1, failedEvents: 1, lastAt: 280_000, lastReason: "auto",
      beforeTokens: 80_000, afterTokens: 20_000, reducedTokens: 60_000, totalReducedTokens: 60_000, reducedRatio: 0.75,
      afterRatio: 0.1, verification: "effective",
    },
    memory: {
      enabled: true, active: true, error: null, summaries: 3, searches: 2, searchResults: 5, recalls: 4, recallHits: 3,
      recallMisses: 1, recallChars: 1200, vaultRefs: 2, vaultChars: 900, sessionVaultRefs: 1, sessionVaultChars: 400,
      sessionShellSavedChars: 0, sessionFilterSavedChars: 0, sessionPruneSavedChars: 0, sessionPruneDrops: 0,
      sessionCompactions: 1, sessionCompactionReducedTokens: 100, sessionLastCompactionAt: 100, sessionFirstAt: 400_000,
      dbBytes: 2048,
      tame: {
        enabled: true, mode: "active", health: "healthy", active: 2, candidates: 10, accepted: 6, rejected: 2, linked: 1,
        conflicts: 1, logicalBytes: 4100, gapUnknown: false, budgetBlocked: true, promptHookRegistered: true,
        streamConnected: true,
      },
    },
    ...overrides,
  })
}

// ---- Plugin update button and reload badge -------------------------------------------------------

const PLUGIN_UPDATE = { current: "0.15.0", latest: "0.16.0", updateAvailable: true, installKind: "npm" }
function withUpdate(overrides: Record<string, unknown> = {}) {
  return snapshot({ pluginUpdate: { ...PLUGIN_UPDATE, ...overrides } })
}
const updateCalls = (h: any) => h.calls.filter((c: any) => c.args[1] === "update")
const pressUpdate = async (h: any) => {
  find(h.render(), "update").props.onPress()
  await settle()
}
const confirmed = async () => {
  const h = await hydrated(withUpdate())
  await pressUpdate(h)
  await h.confirm(true)
  return h
}

test("normalizeSnapshot validates and bounds the plugin update block", () => {
  const f = load("format.js")
  const block = (pluginUpdate: unknown) => plain(f.normalizeSnapshot({ pluginUpdate })).pluginUpdate
  assert.deepEqual(block({ ...PLUGIN_UPDATE, checkedAt: "2026-12-30T00:00:00Z" }), {
    current: "0.15.0",
    latest: "0.16.0",
    updateAvailable: true,
    installKind: "npm",
    pinnedSpec: null,
    restartRequired: false,
    checkedAt: "2026-12-30T00:00:00Z",
  })
  assert.equal(block({ ...PLUGIN_UPDATE, installKind: "source" }).updateAvailable, false)
  assert.equal(block({ ...PLUGIN_UPDATE, latest: undefined }).updateAvailable, false)
  assert.equal(block({ ...PLUGIN_UPDATE, restartRequired: true }).updateAvailable, false)
  assert.equal(block({ ...PLUGIN_UPDATE, updateAvailable: "yes" }).updateAvailable, false)
  const long = block({ ...PLUGIN_UPDATE, latest: "9".repeat(500), pinnedSpec: "p".repeat(500) })
  assert.ok(long.latest.length <= 32 && long.pinnedSpec.length <= 80)
  for (const invalid of [undefined, null, [], "x", {}, { ...PLUGIN_UPDATE, current: "" }, { ...PLUGIN_UPDATE, installKind: "zip" }]) {
    assert.equal(block(invalid), null, JSON.stringify(invalid))
  }
})

test("sanitizeToastText strips escapes and control characters and caps the length", () => {
  const f = load("format.js")
  const esc = String.fromCharCode(27)
  const bel = String.fromCharCode(7)
  const dirty = `${esc}[31mKurulum${esc}[0m\r\n\tbaşarısız ${esc}]0;title${bel}${String.fromCharCode(0, 0x9b, 0x202e)}oldu `
  assert.equal(f.sanitizeToastText(dirty), "Kurulum başarısız oldu")
  assert.equal(f.sanitizeToastText("x".repeat(1000)).length, 240)
  for (const value of [undefined, null, 5, {}]) assert.equal(f.sanitizeToastText(value), "")
})

test("the panel header offers the update beside the title and wraps instead of clipping", async () => {
  const h = await hydrated(withUpdate())
  const narrow = find(h.render(360), "update")
  assert.equal(narrow.type, "button")
  assert.equal(narrow.props.text, "v0.16.0")
  const wide = find(h.render(420), "update")
  assert.equal(wide.props.text, "Update v0.16.0")
  assert.deepEqual(
    [wide.props.icon, wide.props.size, wide.props.variant, wide.props.shrink, wide.props.loading, wide.props.disabled],
    ["download", "small", "primary", false, false, false],
  )
  assert.equal(wide.props.help, "Update Trim from v0.15.0 to v0.16.0")
  assert.equal(wide.props.label, wide.props.help)
  for (const width of [340, 360, 420, 900]) {
    const header = find(h.render(width), "header")
    assert.equal(header.props.wrap, true)
    assert.deepEqual(header.children.map((c: any) => c.props.key), ["header-lead", "header-actions"])
    assert.ok(find(find(header, "header-lead"), "update"))
    assert.ok(find(find(header, "header-actions"), "health"))
  }
  const long = await hydrated(withUpdate({ latest: "0.16.0-beta.20261230" }))
  assert.ok(find(long.render(360), "update").props.text.length <= 14)
})

test("the header shows a reload badge after an install and nothing when there is no update", async () => {
  const pending = await hydrated(withUpdate({ restartRequired: true }))
  const badge = find(pending.render(), "update-reload")
  assert.equal(badge.type, "badge")
  assert.deepEqual(
    [badge.props.text, badge.props.help, badge.props.variant, badge.props.icon],
    [EN["update.reloadBadge"], EN["update.reloadHelp"], "success", "refresh"],
  )
  assert.equal(find(pending.render(), "update"), null)
  for (const data of [snapshot(), withUpdate({ updateAvailable: false }), withUpdate({ installKind: "source" })]) {
    const tree = (await hydrated(data)).render()
    assert.equal(find(tree, "update"), null)
    assert.equal(find(tree, "update-reload"), null)
  }
})

test("only the manual Refresh button forces a registry re-check", async () => {
  const h = await hydrated()
  assert.deepEqual(plain(h.calls[0].args[2]), { sessionID: "s1" })
  find(h.render(), "refresh").props.onPress()
  assert.deepEqual(plain(h.calls[1].args[2]), { sessionID: "s1", refresh: true })
  await h.reply(1, ok(snapshot()))
  h.signals.event.fire(event("session.step.ended"))
  await h.tick()
  assert.deepEqual(plain(h.calls[2].args[2]), { sessionID: "s1" })
})

test("a pinned install explains the pin and never calls update", async () => {
  const h = await hydrated(withUpdate({ pinnedSpec: "opencode-trim@0.15.0" }))
  await pressUpdate(h)
  assert.equal(h.confirms.length, 0)
  assert.equal(updateCalls(h).length, 0)
  assert.equal(h.toasts.length, 1)
  assert.deepEqual(h.toasts[0].slice(0, 2), ["Info", EN["update.pinnedTitle"]])
  assert.match(h.toasts[0][2], /opencode-trim@0\.15\.0.*0\.16\.0/)
})

test("cancelling, a failing dialog or a missing dialog service never installs", async () => {
  const h = await hydrated(withUpdate())
  await pressUpdate(h)
  await pressUpdate(h)
  assert.equal(h.confirms.length, 1, "one dialog at a time")
  assert.deepEqual(plain(h.confirms[0].spec), {
    title: EN["update.confirmTitle"],
    body: EN["update.confirmBody"].replace("{{current}}", "0.15.0").replace("{{latest}}", "0.16.0"),
    confirmLabel: EN["update.confirm"],
    cancelLabel: EN["update.cancel"],
  })
  await h.confirm(false)
  await pressUpdate(h)
  h.confirms[1].reject(new Error("closed"))
  await settle()
  assert.equal(updateCalls(h).length, 0)
  assert.equal(find(h.render(), "update").props.loading, false)

  const bare = host({ dialog: false })
  bare.signals.routed.fire(bare.session)
  await bare.tick()
  await bare.reply(0, ok(withUpdate()))
  await pressUpdate(bare)
  assert.equal(updateCalls(bare).length, 0)
  assert.deepEqual(bare.toasts, [["Error", EN["update.failedTitle"], EN["update.noDialog"]]])
})

test("a route or directory change while the dialog is open aborts the install", async () => {
  const h = await hydrated(withUpdate())
  await pressUpdate(h)
  h.route({ ...h.session, directory: "/moved" })
  await h.confirm(true)
  assert.equal(updateCalls(h).length, 0)
})

test("a confirmed update installs once, shows progress and ends on the reload badge", async () => {
  const h = await confirmed()
  assert.equal(updateCalls(h).length, 1)
  assert.deepEqual(plain(h.calls[1].args), [
    "opencode-trim-stats",
    "update",
    { sessionID: "s1", confirm: true },
    { server: "local", directory: "/work", timeout: 180 },
  ])
  const button = find(h.render(), "update")
  assert.deepEqual([button.props.loading, button.props.disabled], [true, true])
  await pressUpdate(h)
  assert.equal(h.confirms.length, 1)
  assert.equal(updateCalls(h).length, 1)

  find(h.render(), "refresh").props.onPress()
  await h.reply(1, ok({ ok: true, status: "updated", restartRequired: true, message: "done" }))
  assert.ok(find(h.render(), "update-reload"))
  assert.equal(find(h.render(), "update"), null)
  assert.deepEqual(h.toasts, [["Success", EN["update.successTitle"], EN["update.reloadHelp"]]])
  await h.reply(2, ok(withUpdate()))
  assert.ok(find(h.render(), "update-reload"), "a snapshot requested before the install cannot bring the button back")
})

test("update outcomes are reported with sanitized text and the button recovers", async () => {
  const message = `${String.fromCharCode(27)}[31mnpm failed\nretry`
  for (const [response, toast] of [
    [ok({ ok: false, status: "failed", message }), ["Error", EN["update.failedTitle"], "npm failed retry"]],
    [ok({ ok: false, status: "in_progress", message }), ["Info", EN["panel.title"], "npm failed retry"]],
    [{ ok: false, status: 500, text: "" }, ["Error", EN["update.failedTitle"], EN["update.failedFallback"]]],
    [null, ["Error", EN["update.failedTitle"], EN["update.failedFallback"]]],
  ] as const) {
    const h = await confirmed()
    if (response) await h.reply(1, response)
    else {
      h.calls[1].reject(new Error("timeout"))
      await settle()
    }
    assert.deepEqual(h.toasts, [toast])
    const button = find(h.render(), "update")
    assert.deepEqual([button.props.loading, button.props.disabled], [false, false])
  }

  const current = await confirmed()
  await current.reply(1, { ok: true, status: 200, text: "", json: { output: { ok: true, status: "up_to_date", message: "" } } })
  assert.equal(find(current.render(), "update"), null)
  assert.equal(find(current.render(), "update-reload"), null)
  assert.deepEqual(current.toasts, [["Info", EN["update.upToDate"]]])
})

test("an update answered after a route change or disposal stays quiet", async () => {
  const moved = await confirmed()
  moved.route({ ...moved.session, directory: "/moved" })
  await moved.reply(1, ok({ ok: true, status: "updated", message: "" }))
  assert.equal(moved.toasts.length, 0)

  const disposed = await confirmed()
  disposed.signals.disposing.fire("reload")
  const redraws = disposed.fired()
  await disposed.reply(1, ok({ ok: true, status: "updated", message: "" }))
  assert.equal(disposed.toasts.length, 0)
  assert.equal(disposed.fired(), redraws)
})

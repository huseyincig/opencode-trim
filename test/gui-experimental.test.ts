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

test("registers one panel, one session command and one titlebar toggle", () => {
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
  for (const width of [340, 420, 900]) {
    const tree = h.render(width)
    const text = texts(tree)
    for (const part of ["Trim", "v0.15.0", "Healthy", "50k / 160k", "31%", "full limit 200k", "Stable", "Summaries"]) {
      assert.ok(text.includes(part), `${width}: ${part}`)
    }
    assert.doesNotMatch(text, /[a-z]+\.[a-z]+[A-Z]|\{\{|undefined|NaN|\[object/, String(width))
    assert.equal(find(tree, "kpis").props.cols, width >= 540 ? 4 : 2)
    assert.equal(find(tree, "columns") !== null, width >= 860)
    assert.equal(find(tree, "refresh").type, width < 380 ? "iconButton" : "button")
    assert.equal(find(tree, "scroll").props.scrollY, true)
    assert.equal(tree.props.clip, true)
    assert.equal(tree.props.minW, 0)
    const bar = find(tree, "composition")
    assert.deepEqual(plain(bar.children.map((c: any) => c.props.w)), ["20%", "30%", "50%"])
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

test("details are built only when expanded", async () => {
  const h = await hydrated()
  let details = find(h.render(), "details")
  assert.equal(details.props.open, false)
  assert.equal(details.children.length, 0)
  details.props.onToggle({ open: true })
  details = find(h.render(), "details")
  assert.equal(details.props.open, true)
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

// ---- Mock Rune host ----------------------------------------------------------------------------

const EN: Record<string, string> = JSON.parse(read("locales/en.json"))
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
    for (const value of [node.content, node.props.text, node.props.title, node.props.label]) {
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
}: { state?: string; usage?: Record<string, number> | null; limit?: number } = {}) {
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
  const titlebarItems: any[] = []
  let titlebarRefreshes = 0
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
    },
    I18n: {
      T: (key: string, args: Record<string, unknown> = {}) =>
        (table[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(args[name] ?? "")),
      Locale: () => ({ id: localeId }),
      Changed: signals.locale,
    },
    Toast: {
      Success: (title: string) => void toasts.push(["Success", title]),
      Info: (title: string) => void toasts.push(["Info", title]),
      Error: (title: string) => void toasts.push(["Error", title]),
    },
  }
  const ctx = {
    GetService: (name: string) => {
      assert.ok(services[name], `unexpected service ${name}`)
      return services[name]
    },
    AddPanel: (spec: any) => void panels.push(spec),
    AddTitlebarItem: (spec: any) => {
      titlebarItems.push(spec)
      return { Withdraw: () => void titlebarItems.splice(titlebarItems.indexOf(spec), 1), Refresh: () => void titlebarRefreshes++ }
    },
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
    titlebarItems,
    titlebarRefreshes: () => titlebarRefreshes,
    toggled,
    toasts,
    calls,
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

test("titlebar toggle item shows for a routed session, reflects panel visibility, localizes and toggles the panel", async () => {
  const h = host()
  assert.equal(h.titlebarItems.length, 1)
  const item = h.titlebarItems[0]
  assert.equal(item.id, "trim-toggle")
  assert.equal(item.alwaysInTitlebar, true)

  // Hidden when no session is routed so Home/Settings chrome stays uncluttered.
  h.route(null)
  assert.equal(item.show(), null)

  // Visible with pressed=true when routed session has panel visible.
  h.route(h.session)
  h.show("visible")
  assert.deepEqual(plain(item.show()), {
    label: EN["panel.title"],
    title: EN["command.toggle"],
    icon: "window-analytics",
    pressed: true,
  })

  // Reflects closed state and toggles panel on click.
  h.show("closed")
  assert.equal(item.show().pressed, false)
  const beforeRefreshes = h.titlebarRefreshes()
  item.run()
  assert.deepEqual(plain(h.toggled), [["trim", { transition: "default" }]])
  assert.ok(h.titlebarRefreshes() > beforeRefreshes)

  // Re-localizes tooltip on I18n.Changed.
  h.setLocale("tr")
  assert.equal(item.show().title, JSON.parse(read("locales/tr.json"))["command.toggle"])
})

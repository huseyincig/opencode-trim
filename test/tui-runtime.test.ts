// Runtime coverage for the optional TUI plugin compiled artifact.
// Loads dist/tui.js the same way Node does (host runtime detection, then the
// standalone Solid build). @opentui/solid is replaced with a headless stub so
// the component tree can mount inside a real solid-js reactive root without a
// TTY or the OpenTUI native renderer. solid-js itself is NOT mocked: the
// effects, signals and memos that drive fetchNow run for real.
import test, { after } from "node:test"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const SOLID_STUB = `
export const memo = (fn) => fn;
export const effect = (fn) => fn({});
export const createComponent = (Component, props) => Component(props);
export const createElement = (tag) => ({ tag, props: {}, children: [] });
export const createTextNode = (value) => ({ tag: "#text", text: String(value ?? "") });
export const insertNode = (parent, node) => { if (parent && Array.isArray(parent.children)) parent.children.push(node); };
export const insert = () => {};
export const setProp = (node, name, value) => { if (node && node.props) node.props[name] = value; return value; };
`

const stubDir = mkdtempSync(join(tmpdir(), "opencode-trim-tui-runtime-"))
const stubPath = join(stubDir, "opentui-solid-stub.mjs")
writeFileSync(stubPath, SOLID_STUB)
const SOLID_STUB_URL = pathToFileURL(stubPath).href
after(() => {
  rmSync(stubDir, { recursive: true, force: true })
})

const SOLID_CLIENT_URL = new URL("../node_modules/solid-js/dist/solid.js", import.meta.url).href

// Registered before dist/tui.js is imported so the standalone build resolves the
// headless JSX runtime AND the client reactive solid-js runtime (not Node's SSR
// server.js where createEffect is a no-op).
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@opentui/solid") return { url: SOLID_STUB_URL, shortCircuit: true }
    if (specifier === "solid-js") return { url: SOLID_CLIENT_URL, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const TUI_URL = new URL("../dist/tui.js", import.meta.url).href
let cachedTui: Promise<any> | undefined
let cachedSolid: Promise<any> | undefined
function loadTui(): Promise<any> {
  if (!cachedTui) cachedTui = import(TUI_URL)
  return cachedTui
}
function loadSolid(): Promise<any> {
  if (!cachedSolid) cachedSolid = import("solid-js")
  return cachedSolid
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function settle(rounds: number = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) await tick()
}

const SESSION_ID = "ses_runtime"

function makeSnapshot(overrides: Record<string, any> = {}): any {
  return {
    version: 1,
    now: Date.now(),
    sessionID: SESSION_ID,
    context: {
      known: true,
      estimatedTokens: 12_000,
      usableTokens: 200_000,
      limitTokens: 200_000,
      breakdown: { systemChars: 4_000, chatChars: 8_000, toolChars: 12_000 },
    },
    shell: { known: true, runs: 3, savedChars: 2_048 },
    filtering: { known: true, runs: 2, savedChars: 512 },
    pruning: { known: true, calls: 5, drops: 4, removedChars: 4_096 },
    compaction: { known: true, autoEvents: 1, manualEvents: 0, lastAt: Date.now() - 120_000, lastReason: "auto" },
    memory: { enabled: true, active: true, summaries: 2, searches: 3, dbBytes: 4_096 },
    ...overrides,
  }
}

const MESSAGES = [
  {
    type: "assistant",
    id: "msg_1",
    status: "completed",
    tokens: { input: 1_000, cache: { read: 500, write: 0 } },
    parts: [{ type: "text", text: "hello" }],
  },
]

function createHarness(config: { options?: any } = {}) {
  const behavior: { snapshot: any; session: any; messages: any; modelList: any } = {
    snapshot: makeSnapshot(),
    session: { time: { created: 1_700_000_000_000 }, model: { providerID: "prov", id: "model" } },
    messages: MESSAGES,
    modelList: [{ providerID: "prov", id: "model", limit: { context: 200_000 } }],
  }
  const calls: any = {
    snapshot: [],
    flush: [],
    alerts: [],
    toasts: [],
    dataSubscribed: [],
    rpcSubscribed: [],
    slotClaims: [],
    messageList: 0,
    messageSync: 0,
    modelList: 0,
    modelSync: 0,
    storageKey: null,
    rpcId: null,
  }
  const storeState: any = { mode: "default", expanded: false }
  const dataHandlers = new Map<string, Set<(event: any) => void>>()
  const rpcHandlers = new Map<string, Set<(event: any) => void>>()

  const subscribe = (map: Map<string, Set<(event: any) => void>>, type: string, handler: (event: any) => void) => {
    let set = map.get(type)
    if (!set) {
      set = new Set()
      map.set(type, set)
    }
    set.add(handler)
    return () => {
      set.delete(handler)
    }
  }
  const activeCount = (map: Map<string, Set<(event: any) => void>>) => {
    let total = 0
    for (const set of map.values()) total += set.size
    return total
  }
  const emitData = (type: string, event: any) => {
    const set = dataHandlers.get(type)
    if (!set) return
    for (const handler of [...set]) handler(event)
  }

  const rpc = {
    async snapshot(input: any, opts: any) {
      calls.snapshot.push({ input, opts })
      return typeof behavior.snapshot === "function" ? behavior.snapshot(input, opts) : behavior.snapshot
    },
    async flush(input: any, opts: any) {
      calls.flush.push({ input, opts })
      return { queued: true, sessionID: input?.sessionID }
    },
    events: {
      on(type: string, handler: (event: any) => void) {
        calls.rpcSubscribed.push(type)
        return subscribe(rpcHandlers, type, handler)
      },
    },
  }

  let slotClaim: any
  let slotDisposed = false
  let keymapLayer: any
  let keymapDisposed = false

  const context: any = {
    options: config.options,
    location: { directory: "/tmp/opencode-trim-runtime" },
    theme: {},
    storage: {
      store(key: string, options: any) {
        calls.storageKey = key
        const update = async (mutation: (draft: any) => void) => {
          mutation(storeState)
        }
        return [storeState, update]
      },
    },
    client: {
      rpc(def: any) {
        calls.rpcId = def?.id
        return rpc
      },
    },
    data: {
      on(type: string, handler: (event: any) => void) {
        calls.dataSubscribed.push(type)
        return subscribe(dataHandlers, type, handler)
      },
      session: {
        status: () => "idle",
        get: async () => behavior.session,
        message: {
          list: async () => {
            calls.messageList += 1
            return behavior.messages
          },
          sync: async () => {
            calls.messageSync += 1
          },
        },
      },
      location: {
        model: {
          list: async () => {
            calls.modelList += 1
            return behavior.modelList
          },
          sync: async () => {
            calls.modelSync += 1
          },
        },
      },
    },
    ui: {
      slot(claim: any) {
        slotClaim = claim
        calls.slotClaims.push(claim)
        return () => {
          slotDisposed = true
        }
      },
      toast: {
        show(toast: any) {
          calls.toasts.push(toast)
        },
      },
      dialog: {
        async alert(alert: any) {
          calls.alerts.push(alert)
        },
      },
    },
    keymap: {
      layer(factory: () => any) {
        keymapLayer = factory()
        return () => {
          keymapDisposed = true
        }
      },
    },
  }

  return {
    behavior,
    calls,
    storeState,
    context,
    emitData,
    get slotClaim() {
      return slotClaim
    },
    get keymapLayer() {
      return keymapLayer
    },
    get slotDisposed() {
      return slotDisposed
    },
    get keymapDisposed() {
      return keymapDisposed
    },
    activeDataHandlers: () => activeCount(dataHandlers),
    activeRpcHandlers: () => activeCount(rpcHandlers),
    dataTypes: () => [...dataHandlers.keys()],
    rpcTypes: () => [...rpcHandlers.keys()],
  }
}

async function boot(harness: ReturnType<typeof createHarness>) {
  const mod = await loadTui()
  const dispose = mod.default.setup(harness.context)
  return dispose
}

async function mount(harness: ReturnType<typeof createHarness>, sessionID: string = SESSION_ID): Promise<() => void> {
  assert.ok(harness.slotClaim, "slot must be registered before render")
  const { createRoot } = await loadSolid()
  let disposeRoot: (() => void) | undefined
  createRoot((dispose: () => void) => {
    disposeRoot = dispose
    harness.slotClaim.render({ sessionID })
  })
  assert.ok(disposeRoot, "solid root must be created")
  return disposeRoot!
}

test("setup registers sidebar slot, /trim command, keymap layer, storage and event subscriptions", async () => {
  const harness = createHarness()
  const dispose = await boot(harness)
  assert.equal(typeof dispose, "function")

  assert.equal(harness.calls.storageKey, "opencode-trim.tui")
  assert.equal(harness.calls.rpcId, "opencode-trim-stats")
  assert.equal(harness.calls.slotClaims.length, 1)
  assert.equal(harness.slotClaim.append, "sidebar.content")
  assert.equal(harness.slotClaim.prepend, undefined)
  assert.equal(harness.slotClaim.replace, undefined)
  assert.equal(typeof harness.slotClaim.render, "function")

  const layer = harness.keymapLayer
  assert.ok(layer, "keymap layer factory must be invoked")
  assert.equal(layer.mode, "global")
  assert.equal(layer.priority, 10)
  assert.equal(layer.commands.length, 1)
  const command = layer.commands[0]
  assert.equal(command.id, "opencode-trim.status")
  assert.equal(command.palette, true)
  assert.deepEqual(command.slash, { name: "trim", arguments: true })
  assert.equal(typeof command.enabled, "function")
  assert.equal(command.enabled(), true)
  assert.equal(typeof command.run, "function")

  const disposeRoot = await mount(harness)
  await settle()

  assert.deepEqual(harness.calls.rpcSubscribed, ["changed"])
  for (const type of ["plugin.updated", "model.updated", "provider.updated"]) {
    assert.ok(harness.calls.dataSubscribed.includes(type), `missing subscription ${type}`)
  }
  for (const type of [
    "session.compaction.started",
    "session.compaction.ended",
    "session.compaction.failed",
    "session.step.ended",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.moved",
    "session.revert.committed",
  ]) {
    assert.ok(harness.calls.dataSubscribed.includes(type), `missing subscription ${type}`)
  }

  disposeRoot()
  dispose()
  assert.equal(harness.slotDisposed, true)
  assert.equal(harness.keymapDisposed, true)
  assert.equal(harness.activeDataHandlers(), 0)
  assert.equal(harness.activeRpcHandlers(), 0)
})

test("options.tui.enabled === false opts out without registering anything", async () => {
  const harness = createHarness({ options: { tui: { enabled: false } } })
  const dispose = await boot(harness)
  assert.equal(dispose, undefined)
  assert.equal(harness.calls.slotClaims.length, 0)
  assert.equal(harness.keymapLayer, undefined)
  assert.equal(harness.calls.storageKey, null)
  assert.equal(harness.calls.rpcId, null)
})

test("fetchNow probes the RPC then syncs messages and session metadata on a valid snapshot", async () => {
  const harness = createHarness()
  await boot(harness)
  const disposeRoot = await mount(harness)
  await settle()

  assert.equal(harness.calls.snapshot.length, 1)
  assert.deepEqual(harness.calls.snapshot[0].input, { sessionID: SESSION_ID })
  assert.deepEqual(harness.calls.snapshot[0].opts, { location: harness.context.location })
  assert.ok(harness.calls.messageList >= 1, "messages.list must run once visible")
  assert.equal(harness.calls.messageSync, 0, "native tokens are present so no sync is needed")
  assert.ok(harness.calls.modelList >= 1, "session model limit lookup must run")
  assert.equal(harness.calls.alerts.length, 0)
  assert.equal(harness.activeDataHandlers() > 0, true)
  assert.equal(harness.activeRpcHandlers(), 1)

  disposeRoot()
  assert.equal(harness.activeDataHandlers(), 0)
  assert.equal(harness.activeRpcHandlers(), 0)
})

test("RPC error stays silent, then plugin.updated resets retries and refetches", async () => {
  const harness = createHarness()
  harness.behavior.snapshot = () => {
    throw Object.assign(new Error("rpc.unavailable"), { type: "rpc.unavailable" })
  }
  await boot(harness)
  const disposeRoot = await mount(harness)
  await settle()

  assert.equal(harness.calls.snapshot.length, 1)
  assert.equal(harness.calls.messageList, 0, "unavailable RPC must not trigger message sync")
  assert.equal(harness.calls.alerts.length, 0)

  harness.behavior.snapshot = makeSnapshot()
  harness.emitData("plugin.updated", {})
  await delay(220)
  await settle()
  assert.equal(harness.calls.snapshot.length, 2)
  assert.ok(harness.calls.messageList >= 1)

  disposeRoot()
})

test("malformed payload is rejected without syncing, then model/provider reloads recover", async () => {
  const harness = createHarness()
  harness.behavior.snapshot = { sessionID: "ses_someone_else" }
  await boot(harness)
  const disposeRoot = await mount(harness)
  await settle()

  assert.equal(harness.calls.snapshot.length, 1)
  assert.equal(harness.calls.messageList, 0, "mismatched session payload must not sync")

  harness.behavior.snapshot = makeSnapshot()
  harness.emitData("model.updated", {})
  await delay(220)
  await settle()
  assert.equal(harness.calls.snapshot.length, 2)
  assert.ok(harness.calls.messageList >= 1)

  harness.emitData("provider.updated", {})
  await delay(220)
  await settle()
  assert.equal(harness.calls.snapshot.length, 3)

  disposeRoot()
})

test("stale snapshot still fetches, and session events refresh only the matching session", async () => {
  const harness = createHarness()
  harness.behavior.snapshot = makeSnapshot({ now: Date.now() - 10 * 60_000 })
  await boot(harness)
  const disposeRoot = await mount(harness)
  await settle()

  assert.equal(harness.calls.snapshot.length, 1)
  assert.ok(harness.calls.messageList >= 1, "stale but usable snapshot still syncs")

  harness.behavior.snapshot = makeSnapshot()
  harness.emitData("session.execution.succeeded", { sessionID: SESSION_ID })
  await delay(220)
  await settle()
  assert.equal(harness.calls.snapshot.length, 2)

  const beforeForeign = harness.calls.snapshot.length
  harness.emitData("session.execution.succeeded", { sessionID: "ses_other" })
  await delay(220)
  await settle()
  assert.equal(harness.calls.snapshot.length, beforeForeign, "foreign session events must be ignored")

  disposeRoot()
})

test("/trim variants transition view mode, open the report and flush the active session", async () => {
  const { TRIM_VERSION } = await import("../src/tui-model.ts")
  const harness = createHarness()
  await boot(harness)
  const disposeRoot = await mount(harness)
  await settle()
  const command = harness.keymapLayer.commands[0]

  const lastToast = () => harness.calls.toasts[harness.calls.toasts.length - 1]

  await command.run("minimal")
  assert.equal(harness.storeState.mode, "collapsed")
  assert.equal(lastToast().message, "Sidebar set to minimal")

  await command.run("normal")
  assert.equal(harness.storeState.mode, "default")
  assert.equal(lastToast().message, "Sidebar set to normal")

  await command.run("detail")
  assert.equal(harness.storeState.mode, "expanded")
  assert.equal(lastToast().message, "Sidebar set to detail")

  await command.run("toggle")
  assert.equal(harness.storeState.mode, "collapsed")
  assert.equal(lastToast().message, "Sidebar set to collapsed")

  await command.run("toggle")
  assert.equal(harness.storeState.mode, "default")
  assert.equal(lastToast().message, "Sidebar set to default")

  const beforeReport = harness.calls.snapshot.length
  await command.run("unsupported")
  assert.equal(harness.calls.alerts.length, 1)
  assert.equal(harness.calls.alerts[0].title, "Trim v" + TRIM_VERSION)
  assert.ok(harness.calls.alerts[0].message.startsWith("Trim v" + TRIM_VERSION))
  assert.equal(harness.calls.snapshot.length, beforeReport + 1, "report refreshes the snapshot")

  await command.run()
  assert.equal(harness.calls.alerts.length, 2, "default argument also opens the report")

  assert.equal(harness.calls.flush.length, 0)
  await command.run("flush")
  assert.equal(harness.calls.flush.length, 1)
  assert.deepEqual(harness.calls.flush[0].input, { sessionID: SESSION_ID })
  assert.equal(lastToast().message, "Flush queued - pruning will run on next turn")

  disposeRoot()
})

test("/trim flush without an active session reports and does not call the RPC", async () => {
  const harness = createHarness()
  await boot(harness)
  const command = harness.keymapLayer.commands[0]

  await command.run("flush")
  assert.equal(harness.calls.flush.length, 0)
  const lastToast = harness.calls.toasts[harness.calls.toasts.length - 1]
  assert.equal(lastToast.message, "No active session to flush")
})

test("dispose tears down registrations and later events are ignored", async () => {
  const harness = createHarness()
  const dispose = await boot(harness)
  const disposeRoot = await mount(harness)
  await settle()

  assert.ok(harness.activeDataHandlers() > 0)
  assert.equal(harness.activeRpcHandlers(), 1)

  disposeRoot()
  dispose()
  assert.equal(harness.slotDisposed, true)
  assert.equal(harness.keymapDisposed, true)
  assert.equal(harness.activeDataHandlers(), 0)
  assert.equal(harness.activeRpcHandlers(), 0)

  const frozen = harness.calls.snapshot.length
  harness.emitData("plugin.updated", {})
  harness.emitData("model.updated", {})
  harness.emitData("provider.updated", {})
  harness.emitData("session.execution.succeeded", { sessionID: SESSION_ID })
  await delay(250)
  await settle()
  assert.equal(harness.calls.snapshot.length, frozen, "no fetch may run after disposal")
})

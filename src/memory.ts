import { createHash } from 'node:crypto';
import { openMemoryStore, MAX_TEXT_CHARS } from './memory-store.ts';
import type { TameOptions } from './memory/types.ts';
import {
  EXPAND_TOOL_NAME,
  TOOL_NAME,
  agentOf,
  callHook,
  canonDir,
  contextTokens,
  defaultDbPath,
  estimateContext,
  locationState,
  memoryDbBytes,
  obj,
  payload,
  pick,
  sessionOf,
  validReg,
} from './memory-helpers.ts';
import { buildExpandToolSpec, buildHistorySearchToolSpec } from './memory-tools.ts';
import { createTameRuntime } from './memory/runtime.ts';

export { TOOL_NAME, EXPAND_TOOL_NAME, defaultDbPath, memoryDbBytes };

const EVENT_TYPES = Object.freeze(['session.compaction.started', 'session.compaction.ended', 'session.compaction.failed']);
const MAX_PENDING = 64;

function createVaultAdapter(store: any, project: string) {
  return {
    store(refId: string, entry: any, sessionID?: string): boolean {
      const target = entry?.input?.path ?? entry?.input?.filePath ?? entry?.input?.command ?? entry?.input?.pattern ?? '';
      return store.saveVault({
        project,
        session_id: typeof sessionID === 'string' && sessionID ? sessionID : null,
        ref_id: refId,
        tool: entry?.name ?? 'tool',
        target: typeof target === 'string' ? target : '',
        text: entry?.original ?? '',
        tokens: Math.max(1, Math.ceil((entry?.length ?? 0) / 3)),
        ...(typeof entry?.completeness === 'string' ? { completeness: entry.completeness } : {}),
      }).saved;
    },
    has(refId: string): boolean {
      return store.hasVault(project, refId);
    },
  };
}
function createPruneDecisionsAdapter(store: any, project: string) {
  return {
    load(sessionID: string): string[] { return store.loadPruneDecisions(project, sessionID); },
    save(sessionID: string, ids: Iterable<string>): void { store.savePruneDecisions(project, sessionID, ids); },
    clear(sessionID: string): void { store.clearPruneDecisions(project, sessionID); },
  };
}
function createSessionStatsAdapter(store: any, project: string) {
  return {
    addToolSaved(sessionID: string, kind: 'shell' | 'filtering', chars: number): void { store.addSessionToolSaved(project, sessionID, kind, chars); },
    updatePruneActive(sessionID: string, chars: number, drops: number): void { store.updateSessionPruneActive(project, sessionID, chars, drops); },
    bankCompactionPrune(sessionID: string): void { store.bankSessionCompactionPrune(project, sessionID); },
    updateSystemChars(sessionID: string, systemChars: number): void { store.updateSessionSystemChars(project, sessionID, systemChars); },
  };
}

interface MemoryPaths {
  readonly project: string;
  readonly localDir: string;
  readonly dbPath: string;
}

interface MemoryRuntimeState {
  readonly ctx: any;
  readonly project: string;
  readonly localDir: string;
  readonly mem: any;
  readonly store: any;
  readonly hooks: any;
  readonly isAgentAllowed: (holder: any) => boolean;
  readonly tameOpts: TameOptions | undefined;
  readonly tameNamespace: string;
  readonly tame: ReturnType<typeof createTameRuntime>;
  readonly abort: AbortController;
  readonly regs: Array<{ dispose: () => any }>;
  readonly pending: Map<any, any>;
  readonly awaitingAfter: Map<any, any>;
  readonly frozenRecentWork: Map<string, string | null>;
  readonly purgeSessionLocal: (sid: string) => void;
}

function resolveMemoryPaths(ctx: any, mem: any): MemoryPaths {
  const project = canonDir(ctx?.location?.directory);
  if (!project) throw new Error('opencode-trim memory: ctx.location.directory must be an absolute path');
  return { project, localDir: project, dbPath: mem.dbPath ?? defaultDbPath() };
}

async function createMemoryTools(state: MemoryRuntimeState): Promise<void> {
  const { ctx, regs, project, localDir, mem, store, hooks, isAgentAllowed, tameOpts, tameNamespace, tame } = state;

  // Fail-closed gate first so the tools are never exposed without it.
  regs.push(validReg(await ctx.tool.hook('execute.before', (event: any) => {
    if (event?.tool !== TOOL_NAME && event?.tool !== EXPAND_TOOL_NAME) return;
    const ls = locationState(event, localDir);
    if (ls === 'foreign') return;
    if (ls === 'ambiguous' || ls === 'conflict') throw new Error(`${event.tool} is not available for ambiguous location`);
    if (!isAgentAllowed(event)) throw new Error(`${event.tool} is not available to this agent`);
  })));

  const toolDeps = {
    project,
    localDir,
    mem,
    store,
    hooks,
    isAgentAllowed,
    tameOpts,
    tameNamespace,
    getTameStore: tame.getStore,
    markTameDegraded: tame.markDegraded,
  };
  regs.push(validReg(await ctx.tool.transform((editor: any) => {
    editor.add(buildExpandToolSpec(toolDeps));
    editor.add(buildHistorySearchToolSpec(toolDeps));
  })));
}

async function resolveChildSession(state: MemoryRuntimeState, event: any, sid: string): Promise<boolean> {
  let isChild = sid.startsWith('ses_aut_') || Boolean(event?.parentID || event?.parentId || event?.parent_id || event?.session?.parentID || event?.session?.parentId || event?.session?.parent_id);
  if (!isChild && typeof state.ctx?.session?.get === 'function') {
    try {
      const info = await state.ctx.session.get({ sessionID: sid });
      if (
        !obj(info) ||
        info.parentID || info.parentId || info.parent_id ||
        info.data?.parentID || info.data?.parentId || info.data?.parent_id ||
        info.session?.parentID || info.session?.parentId || info.session?.parent_id
      ) isChild = true;
    } catch {
      isChild = true;
    }
  } else if (!isChild) {
    isChild = true;
  }
  return isChild;
}

async function applyRecentWorkBlock(state: MemoryRuntimeState, event: any, sid: string): Promise<void> {
  if (state.mem.recentWork !== true || !state.isAgentAllowed(event) || !Array.isArray(event?.system)) return;
  if (event?.kind === 'compaction' || event?.kind === 'title' || event?.kind === 'generate') return;
  let block = state.frozenRecentWork.get(sid);
  if (block !== undefined) {
    state.frozenRecentWork.delete(sid);
    state.frozenRecentWork.set(sid, block);
  } else {
    const isChild = await resolveChildSession(state, event, sid);
    const nextBlock: string | null = isChild ? null : (state.store.recentWork({ project: state.project, limit: 5 }) ?? null);
    block = nextBlock;
    if (state.frozenRecentWork.size >= 128) state.frozenRecentWork.delete(state.frozenRecentWork.keys().next().value as string);
    state.frozenRecentWork.set(sid, nextBlock);
  }
  if (!block) return;
  const already = event.system.some((p: any) => (typeof p === 'string' ? p : obj(p) ? p.text : undefined) === block);
  if (!already) {
    event.system.push({ type: 'text', text: block });
  }
}

async function registerContextHook(state: MemoryRuntimeState): Promise<void> {
  state.regs.push(validReg(await state.ctx.session.hook('context', async (event: any) => {
    try {
      const sid = event?.sessionID;
      if (typeof sid !== 'string' || !sid) return;
      const ls = locationState(event, state.localDir);
      if (ls !== 'local' && ls !== 'absent') return;
      await applyRecentWorkBlock(state, event, sid);
      if (event?.kind === 'compaction' || event?.kind === 'title' || event?.kind === 'generate') return;
      const wait = state.awaitingAfter.get(sid);
      if (!wait) return;
      state.awaitingAfter.delete(sid);
      const tokens = estimateContext(event);
      if (tokens !== undefined) state.store.updateContextAfter(state.project, wait.event_id, tokens);
    } catch { /* never break the host */ }
  })));
}

async function handleCompactionStarted(state: MemoryRuntimeState, sid: string): Promise<void> {
  const before = await contextTokens(state.ctx, sid);
  state.pending.delete(sid);
  if (state.pending.size >= MAX_PENDING) state.pending.delete(state.pending.keys().next().value);
  state.pending.set(sid, before);
}

function handleCompactionFailed(state: MemoryRuntimeState, sid: string): void {
  state.pending.delete(sid);
  callHook(state.hooks?.onCompactionFailed, sid);
}

function handleCompactionEnded(state: MemoryRuntimeState, e: any, p: any, sid: string): void {
  const before = state.pending.get(sid);
  state.pending.delete(sid);
  callHook(state.hooks?.onCompactionEnded, sid);
  const text = p.text;
  if (typeof text !== 'string' || !text.trim() || p.native || text.length > MAX_TEXT_CHARS) return;
  const id = pick(p.eventID, p.id, e.id);
  const event_id = typeof id === 'string' && id ? id
    : `${sid}:${createHash('sha256').update(text).digest('hex').slice(0, 32)}`;
  const model = obj(p.model) ? pick(p.model.id, p.model.modelID) : p.model;
  const { inserted } = state.store.archive({
    event_id, project: state.project, session_id: sid, model, reason: p.reason,
    created_at: Date.now(), text, tokens: { tokens: p.tokens, cost: p.cost },
    context_before_tokens: before, context_after_tokens: null,
  });
  if (inserted) {
    state.awaitingAfter.delete(sid);
    if (state.awaitingAfter.size >= MAX_PENDING) state.awaitingAfter.delete(state.awaitingAfter.keys().next().value);
    state.awaitingAfter.set(sid, { event_id, sessionID: sid });
  }
  state.store.prune(state.project);
}

function createCompactionEventHandler(state: MemoryRuntimeState): (e: any) => Promise<void> {
  return async (e: any) => {
    const type = e?.type;
    await state.tame.handleEvent(e);
    if (!EVENT_TYPES.includes(type)) return;
    const ls = locationState(e, state.localDir);
    if (type === 'session.compaction.failed' ? (ls !== 'local' && ls !== 'absent') : ls !== 'local') return;
    const sid = sessionOf(e);
    if (!sid) return;
    const p = payload(e);
    if (type === 'session.compaction.started') {
      await handleCompactionStarted(state, sid);
    } else if (type === 'session.compaction.failed') {
      handleCompactionFailed(state, sid);
    } else {
      handleCompactionEnded(state, e, p, sid);
    }
  };
}

function waitAbortable(signal: AbortSignal, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    const onAbort = () => { clearTimeout(t); resolve(false); };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    }, ms);
    if (typeof (t as any).unref === 'function') (t as any).unref();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function startReconnectSupervisor(state: MemoryRuntimeState, handle: (e: any) => Promise<void>, initialSub: any, subTypes: string[]): void {
  const { ctx, abort, tame } = state;
  (async () => {
    let currentSub: any = initialSub;
    let attempt = 0;
    const MAX_RECONNECT_ATTEMPTS = 8;
    while (!abort.signal.aborted) {
      try {
        for await (const e of currentSub) {
          if (abort.signal.aborted) break;
          attempt = 0;
          try { await handle(e); } catch { /* never break the host */ }
        }
      } catch { /* stream threw; fall through to bounded reconnect */ }
      if (abort.signal.aborted) break;
      tame.setStreamState({ connected: false, gapUnknown: true, lastErrorCode: 'STREAM_EOF' });
      if (attempt >= MAX_RECONNECT_ATTEMPTS) break;
      const delayMs = Math.min(15_000, 100 * (2 ** attempt));
      attempt += 1;
      const shouldRetry = await waitAbortable(abort.signal, delayMs);
      if (!shouldRetry || abort.signal.aborted) break;
      try {
        currentSub = await ctx.event.subscribe({ signal: abort.signal, types: subTypes });
        tame.setStreamState({ connected: true });
      } catch {
        tame.setStreamState({ connected: false, gapUnknown: true, lastErrorCode: 'STREAM_RECONNECT_FAILED' });
        currentSub = { async *[Symbol.asyncIterator]() {} };
      }
    }
  })();
}

async function wireMemoryEvents(state: MemoryRuntimeState): Promise<void> {
  const { ctx, abort, tame } = state;
  await registerContextHook(state);
  await tame.registerHooks();

  const subTypes = tame.hasCapture() ? [...new Set([...EVENT_TYPES, ...tame.subscribedEvents()])] : [...EVENT_TYPES];
  const initialSub = await ctx.event.subscribe({ signal: abort.signal, types: subTypes });
  tame.setStreamState({ connected: true });
  const handle = createCompactionEventHandler(state);
  startReconnectSupervisor(state, handle, initialSub, subTypes);
}

function createForgetSession(state: MemoryRuntimeState): (sid: unknown) => void {
  return (sid: unknown): void => {
    if (typeof sid !== 'string' || !sid) return;
    state.purgeSessionLocal(sid);
    state.tame.forgetSession(sid);
  };
}

function createMemoryCleanup(state: MemoryRuntimeState, lifecycle: { disposed: boolean }): () => Promise<void> {
  return async () => {
    if (lifecycle.disposed) return;
    lifecycle.disposed = true;
    state.abort.abort();
    await state.tame.dispose();
    const pendingDisposals: Promise<any>[] = [];
    for (const r of state.regs.reverse()) {
      try { pendingDisposals.push(Promise.resolve(r.dispose())); } catch { /* keep disposing the rest */ }
    }
    await Promise.allSettled(pendingDisposals);
    state.pending.clear();
    state.awaitingAfter.clear();
    state.frozenRecentWork.clear();
    state.tame.closeStore();
    callHook(state.hooks?.onClose, { project: state.project });
    try { state.store.close(); } catch {}
  };
}

/**
 * Compaction-summary memory + optional TAME selective memory runtime.
 * Only called when memory.enabled; owns its DB, event subscription, tools and hooks, and returns an idempotent cleanup.
 */
export async function setupMemory(ctx: any, opts: any, hooks?: any): Promise<() => Promise<void>> {
  const mem = opts?.memory;
  if (!mem?.enabled) return async () => {};
  const { project, localDir, dbPath } = resolveMemoryPaths(ctx, mem);
  const allow = new Set(mem.agentAllowlist);
  const deny = new Set(mem.agentDenylist);
  const store = openMemoryStore({ dbPath, retentionDays: mem.retentionDays, project });
  const abort = new AbortController();
  const regs: Array<{ dispose: () => any }> = [];
  const lifecycle = { disposed: false };

  const pending = new Map();
  const awaitingAfter = new Map();
  const frozenRecentWork = new Map<string, string | null>();
  const purgeSessionLocal = (sid: string): void => {
    pending.delete(sid);
    awaitingAfter.delete(sid);
    frozenRecentWork.delete(sid);
  };

  const isAgentAllowed = (holder: any): boolean => {
    const agent = agentOf(holder);
    if (deny.size && (!agent || deny.has(agent))) return false;
    if (allow.size && (!agent || !allow.has(agent))) return false;
    return true;
  };

  const tameOpts: TameOptions | undefined = mem.tame?.enabled === true ? mem.tame : undefined;
  const tameNamespace = `proj:${project}`;
  const tame = createTameRuntime({
    ctx,
    project,
    localDir,
    tameOpts,
    tameNamespace,
    sharedDb: tameOpts ? store.getDatabase() : null,
    hasAgentPolicy: allow.size > 0 || deny.size > 0,
    isAgentAllowed,
    onSessionPurged: purgeSessionLocal,
    regs,
    isDisposed: () => lifecycle.disposed,
  });

  const state: MemoryRuntimeState = {
    ctx, project, localDir, mem, store, hooks, isAgentAllowed, tameOpts, tameNamespace, tame,
    abort, regs, pending, awaitingAfter, frozenRecentWork, purgeSessionLocal,
  };
  const cleanup = createMemoryCleanup(state, lifecycle);
  const forgetSession = createForgetSession(state);

  try {
    const vault = createVaultAdapter(store, project);
    const pruneDecisions = createPruneDecisionsAdapter(store, project);
    const sessionStats = createSessionStatsAdapter(store, project);

    callHook(hooks?.onReady, { project, store, dbPath, vault, pruneDecisions, sessionStats, forgetSession, getTameStats: tame.getStats });

    await createMemoryTools(state);
    await wireMemoryEvents(state);
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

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

/**
 * Compaction-summary memory + optional TAME selective memory runtime.
 * Only called when memory.enabled; owns its DB, event subscription, tools and hooks, and returns an idempotent cleanup.
 */
export async function setupMemory(ctx: any, opts: any, hooks?: any): Promise<() => Promise<void>> {
  const mem = opts?.memory;
  if (!mem?.enabled) return async () => {};
  const rawProject = ctx?.location?.directory;
  const project = canonDir(rawProject);
  if (!project) throw new Error('opencode-trim memory: ctx.location.directory must be an absolute path');
  const localDir = project;
  const allow = new Set(mem.agentAllowlist);
  const deny = new Set(mem.agentDenylist);
  const dbPath = mem.dbPath ?? defaultDbPath();
  const store = openMemoryStore({ dbPath, retentionDays: mem.retentionDays, project });
  const abort = new AbortController();
  const regs: Array<{ dispose: () => any }> = [];
  let disposed = false;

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
    isDisposed: () => disposed,
  });

  const cleanup = async () => {
    if (disposed) return;
    disposed = true;
    abort.abort();
    await tame.dispose();
    const pendingDisposals: Promise<any>[] = [];
    for (const r of regs.reverse()) {
      try { pendingDisposals.push(Promise.resolve(r.dispose())); } catch { /* keep disposing the rest */ }
    }
    await Promise.allSettled(pendingDisposals);
    pending.clear();
    awaitingAfter.clear();
    frozenRecentWork.clear();
    tame.closeStore();
    callHook(hooks?.onClose, { project });
    try { store.close(); } catch {}
  };

  const forgetSession = (sid: unknown): void => {
    if (typeof sid !== 'string' || !sid) return;
    purgeSessionLocal(sid);
    tame.forgetSession(sid);
  };

  try {
    const vault = {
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
    const pruneDecisions = {
      load(sessionID: string): string[] { return store.loadPruneDecisions(project, sessionID); },
      save(sessionID: string, ids: Iterable<string>): void { store.savePruneDecisions(project, sessionID, ids); },
      clear(sessionID: string): void { store.clearPruneDecisions(project, sessionID); },
    };
    const sessionStats = {
      addToolSaved(sessionID: string, kind: 'shell' | 'filtering', chars: number): void { store.addSessionToolSaved(project, sessionID, kind, chars); },
      updatePruneActive(sessionID: string, chars: number, drops: number): void { store.updateSessionPruneActive(project, sessionID, chars, drops); },
      bankCompactionPrune(sessionID: string): void { store.bankSessionCompactionPrune(project, sessionID); },
      updateSystemChars(sessionID: string, systemChars: number): void { store.updateSessionSystemChars(project, sessionID, systemChars); },
    };

    callHook(hooks?.onReady, { project, store, dbPath, vault, pruneDecisions, sessionStats, forgetSession, getTameStats: tame.getStats });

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

    regs.push(validReg(await ctx.session.hook('context', async (event: any) => {
      try {
        const sid = event?.sessionID;
        if (typeof sid !== 'string' || !sid) return;
        const ls = locationState(event, localDir);
        if (ls !== 'local' && ls !== 'absent') return;
        if (
          mem.recentWork === true &&
          isAgentAllowed(event) &&
          Array.isArray(event?.system) &&
          event?.kind !== 'compaction' &&
          event?.kind !== 'title' &&
          event?.kind !== 'generate'
        ) {
          let block = frozenRecentWork.get(sid);
          if (block !== undefined) {
            frozenRecentWork.delete(sid);
            frozenRecentWork.set(sid, block);
          } else {
            let isChild = sid.startsWith('ses_aut_') || Boolean(event?.parentID || event?.parentId || event?.parent_id || event?.session?.parentID || event?.session?.parentId || event?.session?.parent_id);
            if (!isChild && typeof ctx?.session?.get === 'function') {
              try {
                const info = await ctx.session.get({ sessionID: sid });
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
            block = isChild ? null : store.recentWork({ project, limit: 5 });
            if (frozenRecentWork.size >= 128) frozenRecentWork.delete(frozenRecentWork.keys().next().value as string);
            frozenRecentWork.set(sid, block);
          }
          if (block) {
            const already = event.system.some((p: any) => (typeof p === 'string' ? p : obj(p) ? p.text : undefined) === block);
            if (!already) {
              event.system.push({ type: 'text', text: block });
            }
          }
        }
        if (event?.kind === 'compaction' || event?.kind === 'title' || event?.kind === 'generate') return;
        const wait = awaitingAfter.get(sid);
        if (!wait) return;
        awaitingAfter.delete(sid);
        const tokens = estimateContext(event);
        if (tokens !== undefined) store.updateContextAfter(project, wait.event_id, tokens);
      } catch { /* never break the host */ }
    })));

    await tame.registerHooks();

    const subTypes = tame.hasCapture() ? [...new Set([...EVENT_TYPES, ...tame.subscribedEvents()])] : [...EVENT_TYPES];
    const initialSub = await ctx.event.subscribe({ signal: abort.signal, types: subTypes });
    tame.setStreamState({ connected: true });
    const handle = async (e: any) => {
      const type = e?.type;
      await tame.handleEvent(e);
      if (!EVENT_TYPES.includes(type)) return;
      const ls = locationState(e, localDir);
      if (type === 'session.compaction.failed' ? (ls !== 'local' && ls !== 'absent') : ls !== 'local') return;
      const sid = sessionOf(e);
      if (!sid) return;
      const p = payload(e);
      if (type === 'session.compaction.started') {
        const before = await contextTokens(ctx, sid);
        pending.delete(sid);
        if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
        pending.set(sid, before);
      } else if (type === 'session.compaction.failed') {
        pending.delete(sid);
        callHook(hooks?.onCompactionFailed, sid);
      } else {
        const before = pending.get(sid);
        pending.delete(sid);
        callHook(hooks?.onCompactionEnded, sid);
        const text = p.text;
        if (typeof text !== 'string' || !text.trim() || p.native || text.length > MAX_TEXT_CHARS) return;
        const id = pick(p.eventID, p.id, e.id);
        const event_id = typeof id === 'string' && id ? id
          : `${sid}:${createHash('sha256').update(text).digest('hex').slice(0, 32)}`;
        const model = obj(p.model) ? pick(p.model.id, p.model.modelID) : p.model;
        const { inserted } = store.archive({
          event_id, project, session_id: sid, model, reason: p.reason,
          created_at: Date.now(), text, tokens: { tokens: p.tokens, cost: p.cost },
          context_before_tokens: before, context_after_tokens: null,
        });
        if (inserted) {
          awaitingAfter.delete(sid);
          if (awaitingAfter.size >= MAX_PENDING) awaitingAfter.delete(awaitingAfter.keys().next().value);
          awaitingAfter.set(sid, { event_id, sessionID: sid });
        }
        store.prune(project);
      }
    };
    const waitAbortable = (ms: number): Promise<boolean> =>
      new Promise((resolve) => {
        if (abort.signal.aborted) { resolve(false); return; }
        const onAbort = () => { clearTimeout(t); resolve(false); };
        const t = setTimeout(() => {
          abort.signal.removeEventListener('abort', onAbort);
          resolve(!abort.signal.aborted);
        }, ms);
        if (typeof (t as any).unref === 'function') (t as any).unref();
        abort.signal.addEventListener('abort', onAbort, { once: true });
      });

    // Bounded reconnect supervisor (T05/T21): on unexpected stream EOF/error while not disposed,
    // mark gapUnknown + degraded and retry with exponential backoff (cancellable via abort.signal).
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
        const shouldRetry = await waitAbortable(delayMs);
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
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

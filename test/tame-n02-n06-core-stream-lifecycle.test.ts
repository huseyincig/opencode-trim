import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTrim } from '../src/plugin.ts';

test('N02: core Trim event stream reconnects after EOF/throw with bounded backoff, invalidates stale native baseline, resumes step/compaction tracking, and stops cleanly on dispose', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-n02-reconn-'));
  try {
    let subscribeCalls = 0;
    let pushSecond!: (ev: any) => void;
    let endSecond!: () => void;
    let rpcHandlers: any;

    const ctx: any = {
      location: { directory: dir },
      options: { memory: { enabled: false }, tui: { enabled: true } },
      tool: {
        hook: async () => ({ dispose() {} }),
        transform: async () => ({ dispose() {} }),
      },
      session: {
        hook: async () => ({ dispose() {} }),
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dir } }),
      },
      rpc: {
        register: async (_name: string, handlers: any) => {
          rpcHandlers = handlers;
          return { dispose() {} };
        },
      },
      event: {
        subscribe: async ({ signal }: any) => {
          subscribeCalls += 1;
          if (subscribeCalls === 1) {
            // Stream #1 delivers one step.ended then ends unexpectedly (EOF)
            return {
              async *[Symbol.asyncIterator]() {
                yield {
                  type: 'session.step.ended',
                  location: { directory: dir },
                  data: {
                    sessionID: 'ses_rec',
                    assistantMessageID: 'm1',
                    tokens: { input: 10000, cache: { read: 5000, write: 1000 } },
                  },
                };
              },
            };
          }
          if (subscribeCalls === 2) {
            // Transient reconnect error
            throw new Error('transient disconnect');
          }
          // Stream #3 succeeds and stays open until aborted
          return {
            async *[Symbol.asyncIterator]() {
              while (!signal?.aborted) {
                const ev = await new Promise<any>((resolve) => {
                  pushSecond = resolve;
                  endSecond = () => resolve(null);
                  signal?.addEventListener('abort', () => resolve(null), { once: true });
                });
                if (!ev) return;
                yield ev;
              }
            },
          };
        },
      },
    };

    const dispose = await setupTrim(ctx);

    // Wait for EOF on stream #1 -> backoff retry #2 (fails) -> backoff retry #3 (succeeds)
    const deadline = Date.now() + 2500;
    while (subscribeCalls < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(subscribeCalls >= 3, `core event stream must reconnect after EOF/error, got subscribeCalls=${subscribeCalls}`);

    // Send compaction.ended on reconnected stream #3 and confirm stats track it!
    await new Promise((r) => setTimeout(r, 20));
    pushSecond({
      type: 'session.compaction.ended',
      location: { directory: dir },
      data: { sessionID: 'ses_rec', reason: 'manual' },
    });
    await new Promise((r) => setTimeout(r, 40));
    const snap = await rpcHandlers.snapshot({ sessionID: 'ses_rec' });
    assert.ok(
      (snap?.compaction?.manualEvents ?? 0) >= 1,
      `reconnected core stream must resume tracking compaction events, got ${JSON.stringify(snap?.compaction)}`,
    );

    const callsBeforeDispose = subscribeCalls;
    endSecond?.();
    await dispose();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(subscribeCalls, callsBeforeDispose, 'dispose must stop all future reconnect attempts');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('N06: core event pump invalidates ephemeral prune/dedupe/directive state on cross-project session.moved and session.revert.committed without touching unrelated sessions or hard-deleting memory', async () => {
  const dirA = mkdtempSync(join(tmpdir(), 'trim-n06-projA-'));
  const dirB = mkdtempSync(join(tmpdir(), 'trim-n06-projB-'));
  try {
    let pushEv!: (ev: any) => void;
    const contextHooks: Array<(ev: any) => Promise<void>> = [];
    const afterHooks: Array<(ev: any) => Promise<void>> = [];
    let rpcHandlers: any;

    const ctx: any = {
      location: { directory: dirA },
      options: {
        memory: { enabled: false },
        tui: { enabled: true },
        toolFiltering: true,
        dedupeWindow: 10,
        minOutputChars: 200,
      },
      tool: {
        hook: async (name: string, fn: any) => {
          if (name === 'execute.after') afterHooks.push(fn);
          return { dispose() {} };
        },
        transform: async () => ({ dispose() {} }),
      },
      session: {
        hook: async (name: string, fn: any) => {
          if (name === 'context') contextHooks.push(fn);
          return { dispose() {} };
        },
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dirA } }),
      },
      rpc: {
        register: async (_name: string, handlers: any) => {
          rpcHandlers = handlers;
          return { dispose() {} };
        },
      },
      event: {
        subscribe: async ({ signal }: any) => ({
          async *[Symbol.asyncIterator]() {
            while (!signal?.aborted) {
              const ev = await new Promise<any>((resolve) => {
                pushEv = resolve;
                signal?.addEventListener('abort', () => resolve(null), { once: true });
              });
              if (!ev) return;
              yield ev;
            }
          },
        }),
      },
    };

    const dispose = await setupTrim(ctx);

    // 1. Trigger duplicate tool output in ses_rev -> second identical run gets deduplicated
    const bigPayload = Array.from({ length: 24 }, (_, i) => `item number ${i} regular catalog output alpha beta gamma`).join('\n');
    const makeAfterEv = (sid: string, callID: string) => ({
      sessionID: sid,
      callID,
      tool: 'grep',
      status: 'completed',
      location: { directory: dirA },
      input: { pattern: 'foo' },
      result: { content: [{ type: 'text', text: bigPayload }] },
    });
    const ev1 = makeAfterEv('ses_rev', 'c1');
    for (const h of afterHooks) await h(ev1);
    const ev2 = makeAfterEv('ses_rev', 'c2');
    for (const h of afterHooks) await h(ev2);
    assert.match(ev2.result.content[0].text, /byte-identical/i, 'before revert, duplicate output is deduplicated');

    // Also prime unrelated session ses_other so we confirm isolation
    const evOther1 = makeAfterEv('ses_other', 'co1');
    for (const h of afterHooks) await h(evOther1);

    // 2. Emit session.revert.committed for ses_rev -> ephemeral dedupe ring for ses_rev MUST reset!
    pushEv({
      type: 'session.revert.committed',
      location: { directory: dirA },
      data: { sessionID: 'ses_rev', to: 'msg_0' },
    });
    await new Promise((r) => setTimeout(r, 40));

    const ev3 = makeAfterEv('ses_rev', 'c3');
    for (const h of afterHooks) await h(ev3);
    assert.equal(ev3.result.content[0].text, bigPayload, 'after session.revert.committed, stale dedupe state must be cleared');

    // Unrelated session ses_other MUST keep its dedupe state intact!
    const evOther2 = makeAfterEv('ses_other', 'co2');
    for (const h of afterHooks) await h(evOther2);
    assert.match(evOther2.result.content[0].text, /byte-identical/i, 'unrelated session must NOT be affected by ses_rev revert');

    // 3. Same-directory session.moved (no-op) must NOT reset dedupe state
    pushEv({
      type: 'session.moved',
      location: { directory: dirA },
      data: { sessionID: 'ses_rev', projectID: dirA, location: { directory: dirA }, subpath: 'sub' },
    });
    await new Promise((r) => setTimeout(r, 40));
    const ev4 = makeAfterEv('ses_rev', 'c4');
    for (const h of afterHooks) await h(ev4);
    assert.match(ev4.result.content[0].text, /byte-identical/i, 'same-directory move must NOT unnecessarily clear ephemeral state');

    // 4. Cross-directory session.moved (dirA -> dirB) MUST clear ephemeral state for ses_rev!
    pushEv({
      type: 'session.moved',
      location: { directory: dirA },
      data: { sessionID: 'ses_rev', projectID: dirB, location: { directory: dirB } },
    });
    await new Promise((r) => setTimeout(r, 40));
    const ev5 = makeAfterEv('ses_rev', 'c5');
    for (const h of afterHooks) await h(ev5);
    assert.equal(ev5.result.content[0].text, bigPayload, 'cross-directory session.moved must clear stale ephemeral state');

    assert.ok(rpcHandlers);
    await dispose();
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

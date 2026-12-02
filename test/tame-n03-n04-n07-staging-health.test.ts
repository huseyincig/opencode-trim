import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTameCapture } from '../src/memory/capture.ts';
import { createTameRuntime } from '../src/memory/runtime.ts';
import { openMemoryStore } from '../src/memory-store.ts';
import { TAME_DEFAULTS, type CaptureEnvelope } from '../src/memory/types.ts';

test('N03 & N04: activeExecution and step/exec staging stay strictly bounded, sweep TTL across BOTH maps, count capacity/TTL assistant drops once without losing completed tool evidence, and do not false-alarm on execution.failed', async () => {
  const received: CaptureEnvelope[] = [];
  const capture = createTameCapture({
    namespace: 'proj:/repo',
    projectID: '/repo',
    isChildSession: async () => false,
    onEnvelope: (e) => { received.push(e); },
  });

  // 1. N04: Flood 120 execution.started events with NO terminal events -> activeExecution MUST stay bounded (<= 64)!
  for (let i = 0; i < 120; i++) {
    await capture.handleEvent({
      id: `evt_flood_exec_${i}`,
      type: 'session.execution.started',
      created: 1_770_000_000_000 + i * 100,
      data: { sessionID: `ses_flood_${i}` },
    });
  }
  const stFlood = capture.stats() as any;
  assert.ok(
    typeof stFlood.activeExecutions === 'number' && stFlood.activeExecutions <= 64,
    `activeExecution must be bounded <= 64, got ${stFlood.activeExecutions}`,
  );

  // 2. N03 + N04: Overflow step staging (> 32 buckets) with assistant-text + completed tool-evidence
  // Evicted assistant-text MUST increment droppedCount (NOT silently vanish!), while completed tool-evidence is preserved with sourceRevision: undefined!
  const beforeDrop = capture.stats().droppedCount;
  for (let i = 0; i < 40; i++) {
    const sid = `ses_ovf_${i}`;
    await capture.handleEvent({
      id: `evt_ovf_start_${i}`,
      type: 'session.execution.started',
      created: 1_770_000_100_000 + i * 10,
      data: { sessionID: sid },
    });
    if (i === 0) {
      capture.observeToolAfter({ sessionID: sid, callID: 'call_ovf_0', toolName: 'shell', command: 'npm test', exitCode: 0 });
      await capture.handleEvent({
        id: 'evt_ovf_tool_0',
        type: 'session.tool.success',
        created: 1_770_000_100_005,
        data: {
          sessionID: sid,
          assistantMessageID: 'm_ovf_0',
          id: 'call_ovf_0',
          executed: true,
          content: [{ type: 'text', text: 'ℹ tests 5\nℹ pass 5\nℹ fail 0\n' }],
        },
      });
    }
    await capture.handleEvent({
      id: `evt_ovf_txt_${i}`,
      type: 'session.text.ended',
      created: 1_770_000_100_000 + i * 10 + 1,
      data: { sessionID: sid, assistantMessageID: `m_ovf_${i}`, ordinal: 0, text: `Proposal ${i}: overflow test text.` },
    });
  }
  await capture.flush();

  const afterOverflow = capture.stats() as any;
  assert.ok(
    afterOverflow.droppedCount > beforeDrop,
    `capacity eviction of staged assistant-text MUST increment droppedCount (before=${beforeDrop}, after=${afterOverflow.droppedCount})`,
  );
  assert.ok(
    afterOverflow.stagedBuckets <= 32 && afterOverflow.stagedBytes <= 131_072 && afterOverflow.stagedBytes >= 0,
    `staging must remain within hard bounds, got buckets=${afterOverflow.stagedBuckets}, bytes=${afterOverflow.stagedBytes}`,
  );
  const preservedTool = received.find((e) => e.callID === 'call_ovf_0');
  assert.ok(preservedTool, 'completed tool-evidence inside evicted bucket must still be preserved');
  assert.equal(preservedTool!.sourceRevision, undefined, 'preserved tool-evidence must not fabricate a snapshot');

  // 3. N03: Intentional discard on execution.failed MUST NOT increment droppedCount!
  await capture.handleEvent({ id: 'evt_int_start', type: 'session.execution.started', created: Date.now(), data: { sessionID: 'ses_int' } });
  await capture.handleEvent({
    id: 'evt_int_txt',
    type: 'session.text.ended',
    created: Date.now(),
    data: { sessionID: 'ses_int', assistantMessageID: 'm_int', ordinal: 0, text: 'Proposal: aborted claim.' },
  });
  const beforeIntentional = capture.stats().droppedCount;
  await capture.handleEvent({
    id: 'evt_int_fail',
    type: 'session.execution.failed',
    created: Date.now(),
    data: { sessionID: 'ses_int', error: { type: 'Error', message: 'aborted' } },
  });
  await capture.flush();
  assert.equal(
    capture.stats().droppedCount,
    beforeIntentional,
    'intentional execution.failed assistant discard must NOT increment capacity droppedCount',
  );

  // 4. N04: TTL sweep must also expire pendingExecAssistant (after step.ended, before execution.succeeded)
  const capTtl = createTameCapture({
    namespace: 'proj:/repo',
    projectID: '/repo',
    isChildSession: async () => false,
    onEnvelope: () => {},
  });
  const realNow = Date.now;
  let fakeNow = 1_780_000_000_000;
  Date.now = () => fakeNow;
  try {
    await capTtl.handleEvent({ id: 'e_s1', type: 'session.execution.started', created: fakeNow, data: { sessionID: 'ses_ttl_exec' } });
    await capTtl.handleEvent({ id: 'e_st1', type: 'session.step.ended', created: fakeNow + 10, data: { sessionID: 'ses_ttl_exec', assistantMessageID: 'm_ttl', snapshot: 'snap_1' } });
    await capTtl.handleEvent({ id: 'e_tx1', type: 'session.text.ended', created: fakeNow + 20, data: { sessionID: 'ses_ttl_exec', assistantMessageID: 'm_ttl', ordinal: 0, text: 'Proposal: stuck in pendingExecAssistant.' } });
    // Advance clock past PENDING_STEP_TTL_MS (120s) and trigger another event to sweep
    fakeNow += 180_000;
    await capTtl.handleEvent({ id: 'e_s2', type: 'session.execution.started', created: fakeNow, data: { sessionID: 'ses_ttl_exec2' } });
    await capTtl.handleEvent({ id: 'e_tx2', type: 'session.text.ended', created: fakeNow + 10, data: { sessionID: 'ses_ttl_exec2', assistantMessageID: 'm_ttl2', ordinal: 0, text: 'Proposal: triggers sweep.' } });
    assert.ok(capTtl.stats().droppedCount >= 1, 'TTL-expired pendingExecAssistant bucket must be swept and counted in droppedCount');
  } finally {
    Date.now = realNow;
    capTtl.dispose();
  }

  capture.dispose();
});

test('N07: sequence regression (gapCount > 0) marks TAME health degraded and gapUnknown true, while normal forward sequence jumps and duplicates stay healthy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-n07-gap-'));
  const dbPath = join(dir, 'memory.db');
  try {
    const base = openMemoryStore({ dbPath, retentionDays: 60, project: dir });
    const regs: Array<{ dispose: () => any }> = [];
    const ctx: any = {
      location: { directory: dir },
      session: {
        hook: async () => ({ dispose() {} }),
        get: async ({ sessionID }: any) => ({ id: sessionID, location: { directory: dir } }),
      },
      tool: { hook: async () => ({ dispose() {} }) },
    };
    const rt = createTameRuntime({
      ctx,
      project: dir,
      localDir: dir,
      tameOpts: { ...TAME_DEFAULTS, enabled: true, mode: 'active' },
      tameNamespace: `proj:${dir}`,
      sharedDb: base.getDatabase()!,
      hasAgentPolicy: false,
      isAgentAllowed: () => true,
      onSessionPurged: () => {},
      regs,
      isDisposed: () => false,
    });
    await rt.registerHooks();
    rt.setStreamState({ connected: true });

    // 1. Normal forward sequence jumps (1 -> 7 -> 15) + duplicate event ID must stay HEALTHY with 0 gaps!
    await rt.handleEvent({
      id: 'evt_n07_1',
      type: 'session.text.ended',
      created: Date.now(),
      location: { directory: dir },
      durable: { aggregateID: 'ses_g', seq: 1, version: 1 },
      data: { sessionID: 'ses_g', assistantMessageID: 'm1', ordinal: 0, text: 'Hello.' },
    });
    await rt.handleEvent({
      id: 'evt_n07_1', // duplicate
      type: 'session.text.ended',
      created: Date.now(),
      location: { directory: dir },
      durable: { aggregateID: 'ses_g', seq: 1, version: 1 },
      data: { sessionID: 'ses_g', assistantMessageID: 'm1', ordinal: 0, text: 'Hello.' },
    });
    await rt.handleEvent({
      id: 'evt_n07_15',
      type: 'session.text.ended',
      created: Date.now() + 100,
      location: { directory: dir },
      durable: { aggregateID: 'ses_g', seq: 15, version: 1 },
      data: { sessionID: 'ses_g', assistantMessageID: 'm2', ordinal: 0, text: 'World.' },
    });
    await new Promise((r) => setTimeout(r, 30));
    const healthySnap = rt.getStats();
    assert.equal(healthySnap.gaps, 0);
    assert.equal(healthySnap.health, 'healthy');
    assert.equal(healthySnap.gapUnknown, false);

    // 2. Real non-monotonic sequence regression (15 -> 4) MUST degrade health AND set gapUnknown: true!
    await rt.handleEvent({
      id: 'evt_n07_regress',
      type: 'session.text.ended',
      created: Date.now() + 200,
      location: { directory: dir },
      durable: { aggregateID: 'ses_g', seq: 4, version: 1 },
      data: { sessionID: 'ses_g', assistantMessageID: 'm3', ordinal: 0, text: 'Out of order.' },
    });
    await new Promise((r) => setTimeout(r, 30));
    const degradedSnap = rt.getStats();
    assert.equal(degradedSnap.gaps, 1, 'sequence regression must increment gaps');
    assert.equal(degradedSnap.health, 'degraded', 'gapCount > 0 must mark health degraded');
    assert.equal(degradedSnap.gapUnknown, true, 'gapCount > 0 must surface gapUnknown: true');

    await rt.dispose();
    rt.closeStore();
    base.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

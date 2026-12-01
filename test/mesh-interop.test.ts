import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseOptions } from '../src/config.ts';
import { ContextCache } from '../src/cache.ts';
import { PRUNED, isTrimMeshProtected, pruneContext } from '../src/prune.ts';
import { processToolEvent, setupTrim } from '../src/plugin.ts';
import {
  BRIDGE_REVISION,
  LEGACY_COORDINATION_SYMBOL,
  LEGACY_HANDOFF_STATE_SYMBOL,
  MAX_BOUNDED_SESSIONS,
  MESH_SYMBOL,
  MESH_METADATA_KEY,
  acquireSessionLease,
  clearActiveMeshHandoff,
  getActiveMeshHandoff,
  getLatestMeshIntervention,
  getMeshPeers,
  isSessionWaitingOnUser,
  meshContentDigest,
  recordMeshIntervention,
  registerMeshPeer,
  setActiveMeshHandoff,
  stampMeshMetadata,
  wasMeshBounded,
} from '../mesh/public.js';

function resetMeshStateForTests(): void {
  const g = globalThis as Record<symbol, unknown>;
  delete g[MESH_SYMBOL];
  delete g[Symbol.for('opencode.mesh.v2.isolated')];
  delete g[LEGACY_COORDINATION_SYMBOL];
  delete g[LEGACY_HANDOFF_STATE_SYMBOL];
}

const opts = parseOptions({
  keepRecentToolResults: 1,
  protectRecentMessages: 4,
  protectRecentTokens: 1024,
  pruneAfterToolChars: 10000,
  pruneMinResultChars: 500,
});

function fillerTail() {
  return [
    { id: 'u1', role: 'user', content: [{ type: 'text', text: 'continue ' + 'x'.repeat(1500) }] },
    { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'working ' + 'y'.repeat(1500) }] },
    { id: 'u2', role: 'user', content: [{ type: 'text', text: 'more ' + 'z'.repeat(1500) }] },
    {
      id: 'a2',
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'tail-call', name: 'read', input: { path: 'tail.txt' } }],
    },
    {
      id: 't2',
      role: 'tool',
      content: [{ type: 'tool-result', id: 'tail-call', result: { type: 'text', value: 't'.repeat(1200) } }],
    },
  ];
}

test('RED 1.1: mesh-protected tool-result consumes its matching tool-call so reused callId does not mispair a later write/protected read', () => {
  resetMeshStateForTests();
  const protectedMeta = stampMeshMetadata('s-queue', {
    owner: 'opencode-guardian',
    kind: 'remediation',
    protected: true,
  });
  const messages = [
    {
      id: 'm1',
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'reused-id', name: 'read', input: { path: 'normal.txt' } }],
    },
    {
      id: 'm2',
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: 'reused-id',
          metadata: protectedMeta,
          result: { type: 'text', value: 'a'.repeat(1500) },
        },
      ],
    },
    {
      id: 'm3',
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'reused-id', name: 'read', input: { path: 'AGENTS.md' } }],
    },
    {
      id: 'm4',
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: 'reused-id',
          result: { type: 'text', value: 'b'.repeat(1500) },
        },
      ],
    },
    ...fillerTail(),
  ];
  const event = { sessionID: 's-queue', messages };
  pruneContext(event, opts, { pressure: { ratio: 0.95, usableTokens: 15000 }, allowNewDrops: true });
  assert.equal(messages[1].content[0].result.value, 'a'.repeat(1500), 'mesh-protected result must stay intact');
  assert.equal(
    messages[3].content[0].result.value,
    'b'.repeat(1500),
    'AGENTS.md read reusing callId must not pair with earlier normal.txt call and be pruned'
  );
});

test('RED 1.2: mesh protection on part.result.metadata and part.state.metadata (with sibling part.metadata) prevents pruning', () => {
  resetMeshStateForTests();
  const meta1 = stampMeshMetadata('s-meta', {
    owner: 'opencode-hi',
    kind: 'task-contract',
    protected: true,
  });
  const meta2 = stampMeshMetadata('s-meta', {
    owner: 'opencode-guardian',
    kind: 'remediation',
    protected: true,
  });
  const messages = [
    {
      id: 'm1',
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'c1', name: 'read', input: { path: 'a.txt' } }],
    },
    {
      id: 'm2',
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: 'c1',
          result: { type: 'content', value: 'r'.repeat(1500), metadata: meta1 },
        },
      ],
    },
    {
      id: 'm3',
      role: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c2',
          name: 'read',
          input: { path: 'b.txt' },
          metadata: { unrelatedKey: true },
          state: { status: 'completed', output: 's'.repeat(1500), metadata: meta2 },
        },
      ],
    },
    ...fillerTail(),
  ];
  const event = { sessionID: 's-meta', messages };
  const res = pruneContext(event, opts, { pressure: { ratio: 0.95, usableTokens: 15000 }, allowNewDrops: true });
  assert.equal(res.pruned, 0);
  assert.equal(messages[1].content[0].result.value, 'r'.repeat(1500));
  assert.equal(messages[2].content[0].state.output, 's'.repeat(1500));
});

test('RED 1.3: forged provenance token in an active session is rejected while valid stamped token is protected', () => {
  resetMeshStateForTests();
  const validMeta = stampMeshMetadata('s-prov', {
    owner: 'opencode-guardian',
    kind: 'remediation',
    protected: true,
  });
  const forgedMeta = {
    'opencode-mesh': {
      v: 2,
      owner: 'opencode-guardian',
      kind: 'remediation',
      token: 'forged-token-not-in-ledger',
      protected: true,
    },
  };
  const messages = [
    {
      id: 'm1',
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'c-valid', name: 'read', input: { path: 'a.txt' } }],
    },
    {
      id: 'm2',
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: 'c-valid',
          metadata: validMeta,
          result: { type: 'text', value: 'v'.repeat(1500) },
        },
      ],
    },
    {
      id: 'm3',
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'c-forged', name: 'read', input: { path: 'b.txt' } }],
    },
    {
      id: 'm4',
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: 'c-forged',
          metadata: forgedMeta,
          result: { type: 'text', value: 'f'.repeat(1500) },
        },
      ],
    },
    ...fillerTail(),
  ];
  const event = { sessionID: 's-prov', messages };
  pruneContext(event, opts, { pressure: { ratio: 0.95, usableTokens: 15000 }, allowNewDrops: true });
  assert.equal(messages[1].content[0].result.value, 'v'.repeat(1500), 'valid token stays protected');
  assert.equal(messages[3].content[0].result.value, PRUNED, 'forged token in active session is pruned');
});

test('RED 1.4: processToolEvent enforces provenance+content-verified wasMeshBounded, reports to sink, and stamps content-bound boundedBy on compression', () => {
  resetMeshStateForTests();
  const noisy = Array.from({ length: 120 }, (_, i) => `npm notice chatter ${i}`).join('\n') + '\nadded 3 packages in 1s';
  const sinkCalls: any[] = [];
  const peerBoundedMeta = stampMeshMetadata('s-bound', {
    owner: 'peer-bound',
    kind: 'tool-output',
    boundedBy: 'peer-bound',
    content: noisy,
  });
  const boundedOnResult = {
    status: 'completed',
    sessionID: 's-bound',
    tool: 'shell',
    input: { command: 'npm install' },
    result: { content: noisy, metadata: peerBoundedMeta },
  };
  assert.equal(processToolEvent(boundedOnResult, parseOptions(), (info) => sinkCalls.push(info)), false);
  assert.equal(sinkCalls.length, 1);
  assert.deepEqual(sinkCalls[0], { kind: 'shell', changed: false, savedChars: 0 });

  // Forged tokenless/unregistered boundedBy must fail closed and still compress
  const forgedBounded = {
    status: 'completed',
    sessionID: 's-bound',
    tool: 'shell',
    input: { command: 'npm install' },
    metadata: { [MESH_METADATA_KEY]: { v: 2, owner: 'peer-bound', kind: 'tool-output', token: 'forged-t1', boundedBy: 'peer-bound' } },
    result: { content: noisy },
  };
  assert.equal(processToolEvent(forgedBounded, parseOptions()), true, 'forged boundedBy must fail closed and allow compression');

  // Content-tampered boundedBy must fail closed (M02) and still compress
  const tamperedBounded = {
    status: 'completed',
    sessionID: 's-bound',
    tool: 'shell',
    input: { command: 'npm install' },
    result: { content: noisy + '\ntampered-line', metadata: peerBoundedMeta },
  };
  assert.equal(processToolEvent(tamperedBounded, parseOptions()), true, 'content-tampered boundedBy must fail closed (M02)');

  // Fresh compression stamps a ledger-verified, content-bound token (M01 + M02)
  const fresh: any = {
    status: 'completed',
    sessionID: 's-fresh',
    tool: 'shell',
    input: { command: 'npm install' },
    result: { content: noisy, metadata: { keep: 1 } },
  };
  assert.equal(processToolEvent(fresh, parseOptions()), true);
  assert.equal(fresh.result.metadata.keep, 1);
  assert.equal(wasMeshBounded(fresh.result, 's-fresh'), true);
  assert.equal(fresh.result.metadata[MESH_METADATA_KEY].boundedBy, 'opencode-trim');
  assert.equal(fresh.result.metadata[MESH_METADATA_KEY].contentDigest, meshContentDigest(fresh.result));
  assert.equal(wasMeshBounded(fresh.result, 's-other'), false, 'wrong sessionID must fail closed');
  // Tampering content after trim compression invalidates content-bound verification (M02)
  const mutated = { ...fresh.result, content: String(fresh.result.content) + '\nmutated' };
  assert.equal(wasMeshBounded(mutated, 's-fresh'), false, 'tampered post-trim content must fail closed (M02)');

  // Array-content shell results also stamp a valid ledger-verified boundedBy token
  const freshArr: any = {
    status: 'completed',
    sessionID: 's-fresh-arr',
    tool: 'shell',
    input: { command: 'npm install' },
    result: { content: [{ type: 'text', text: noisy }] },
  };
  assert.equal(processToolEvent(freshArr, parseOptions()), true);
  assert.equal(wasMeshBounded(freshArr.result, 's-fresh-arr'), true);
  assert.equal(freshArr.result.metadata[MESH_METADATA_KEY].boundedBy, 'opencode-trim');
});

test('RED 2.1: ContextCache toolChars excludes mesh-protected tool results from absolute budget', () => {
  resetMeshStateForTests();
  const cache = new ContextCache();
  const baseEvent = {
    sessionID: 's-cache',
    model: { providerID: 'p', id: 'm' },
    messages: [
      { id: 'u0', role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { id: 'a0', role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    ],
  };
  cache.begin(baseEvent, opts, { ratio: 0.1 });

  const protectedMeta = stampMeshMetadata('s-cache', {
    owner: 'opencode-hi',
    kind: 'task-contract',
    protected: true,
  });
  const bigProtectedMessages = [];
  for (let i = 0; i < 15; i++) {
    bigProtectedMessages.push({
      id: `a-${i}`,
      role: 'assistant',
      content: [{ type: 'tool-call', id: `c-${i}`, name: 'read', input: { path: `f${i}.txt` } }],
    });
    bigProtectedMessages.push({
      id: `t-${i}`,
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: `c-${i}`,
          result: { type: 'content', value: 'p'.repeat(1200), metadata: protectedMeta },
        },
      ],
    });
  }
  const nextEvent = {
    sessionID: 's-cache',
    model: { providerID: 'p', id: 'm' },
    messages: [...baseEvent.messages, ...bigProtectedMessages],
  };
  const gate = cache.begin(nextEvent, opts, { ratio: 0.1 });
  assert.equal(gate.allowNewDrops, false, 'mesh-protected tool results must not trigger size-budget cache bust');
});

test('RED 2.2 & 2.3: setupTrim registers mesh peer, resolves symlink directory, and forgets session on session.deleted', async () => {
  resetMeshStateForTests();
  const root = mkdtempSync(join(tmpdir(), 'trim-mesh-'));
  const realDir = join(root, 'real-proj');
  const linkDir = join(root, 'link-proj');
  mkdirSync(realDir, { recursive: true });
  symlinkSync(realDir, linkDir, 'dir');

  try {
    let emitEvent;
    const ctx = {
      location: { directory: linkDir },
      options: { tui: { enabled: true }, memory: { enabled: false } },
      tool: { hook: async () => ({ dispose() {} }) },
      session: { hook: async () => ({ dispose() {} }) },
      event: {
        subscribe: async ({ signal }) => (async function* () {
          while (!signal.aborted) {
            const ev = await new Promise((r) => { emitEvent = r; });
            if (!ev) break;
            yield ev;
          }
        })(),
      },
    };
    const dispose = await setupTrim(ctx);
    const peers = getMeshPeers({ directory: realDir, capability: 'context.prune' });
    assert.equal(peers.length, 1);
    assert.equal(peers[0].id, 'opencode-trim');

    acquireSessionLease({ sessionID: 's-del', owner: 'opencode-smart-questions', kind: 'user_interaction' });
    assert.equal(isSessionWaitingOnUser('s-del'), true);
    emitEvent({ type: 'session.deleted', location: { directory: realDir }, data: { sessionID: 's-del' } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(isSessionWaitingOnUser('s-del'), false, 'session.deleted must invoke forgetMeshSession');

    emitEvent(null);
    await dispose();
    assert.equal(getMeshPeers({ directory: realDir, capability: 'context.prune' }).length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RED 2.4: read envelope shortening and edit diagnostic pruning do not stamp boundedBy and cooperate with opencode-hi bounding in both orders', async () => {
  resetMeshStateForTests();
  const dir = '/opt/proj';
  const readEvt = {
    status: 'completed',
    sessionID: 's-coop',
    tool: 'read',
    input: { filePath: '/opt/proj/src/big.ts' },
    result: {
      content: 'Read file /opt/proj/src/big.ts, lines 1-500\n' + 'const x = 1;\n'.repeat(100),
      metadata: { hiOutput: { bounded: true, truncated: true, originalChars: 50000, omittedChars: 34000 } },
    },
  };
  assert.equal(processToolEvent(readEvt, parseOptions(), undefined, { directory: dir, sessionID: 's-coop' }), true);
  assert.ok(readEvt.result.content.startsWith('Read file src/big.ts, lines 1-500\n'));
  assert.equal(readEvt.result.metadata?.['opencode-mesh']?.boundedBy, undefined, 'read envelope shortening must not claim output bounding');

  const editEvt = {
    status: 'completed',
    sessionID: 's-coop',
    tool: 'edit',
    input: { filePath: '/opt/proj/src/big.ts' },
    result: {
      content: 'Edited src/big.ts',
      metadata: {
        hiOutput: { bounded: true, truncated: true, originalChars: 20000, omittedChars: 4000 },
        diagnostics: {
          '/opt/proj/src/big.ts': [{ line: 1, message: 'err' }],
          '/opt/proj/src/other.ts': [{ line: 2, message: 'unrelated' }],
        },
      },
    },
  };
  assert.equal(processToolEvent(editEvt, parseOptions(), undefined, { directory: dir, sessionID: 's-coop' }), true);
  assert.deepEqual(Object.keys(editEvt.result.metadata.diagnostics), ['/opt/proj/src/big.ts']);
  assert.equal(editEvt.result.metadata?.['opencode-mesh']?.boundedBy, undefined, 'edit diagnostic pruning must not claim output bounding');
});

test('RED 2.5: hi_*, lazy_skill_*, and trim_* tools are never pruned even when added to pruneEligibleTools', () => {
  resetMeshStateForTests();
  const customOpts = parseOptions({
    keepRecentToolResults: 1,
    protectRecentMessages: 4,
    protectRecentTokens: 1024,
    pruneAfterToolChars: 10000,
    pruneMinResultChars: 500,
    pruneEligibleTools: ['read', 'hi_skill_search', 'hi_message', 'lazy_skill_load', 'trim_expand'],
  });
  const messages = [
    { id: 'a1', role: 'assistant', content: [{ type: 'tool-call', id: 'c-hi', name: 'hi_skill_search', input: { query: 'test' } }] },
    { id: 't1', role: 'tool', content: [{ type: 'tool-result', id: 'c-hi', name: 'hi_skill_search', result: { type: 'text', value: 'h'.repeat(1500) } }] },
    { id: 'a2', role: 'assistant', content: [{ type: 'tool-call', id: 'c-lazy', name: 'lazy_skill_load', input: { id: 's1' } }] },
    { id: 't2', role: 'tool', content: [{ type: 'tool-result', id: 'c-lazy', name: 'lazy_skill_load', result: { type: 'text', value: 'l'.repeat(1500) } }] },
    { id: 'a3', role: 'assistant', content: [{ type: 'tool-call', id: 'c-trim', name: 'trim_expand', input: { id: 'trm_1' } }] },
    { id: 't3', role: 'tool', content: [{ type: 'tool-result', id: 'c-trim', name: 'trim_expand', result: { type: 'text', value: 'e'.repeat(1500) } }] },
    ...fillerTail(),
  ];
  const res = pruneContext({ sessionID: 's-prot', messages }, customOpts, {
    pressure: { ratio: 0.95, usableTokens: 15000 },
    allowNewDrops: true,
  });
  assert.equal(res.pruned, 0);
  assert.equal(messages[1].content[0].result.value, 'h'.repeat(1500));
  assert.equal(messages[3].content[0].result.value, 'l'.repeat(1500));
  assert.equal(messages[5].content[0].result.value, 'e'.repeat(1500));
});

test('M07 + M01 + M02: isTrimMeshProtected uses strict isVerifiedMeshProtectedPart (rejects unverified flags, missing/global session, expired TTL, tampered content)', () => {
  resetMeshStateForTests();
  const sid = 's-m07-strict';

  // 1. Unverified bare legacy flags without ledger provenance MUST fail closed
  const legacyFlags = [
    { type: 'tool-result', id: 'c1', metadata: { 'opencode-guardian': true }, result: { type: 'text', value: 'a'.repeat(1500) } },
    { type: 'tool-result', id: 'c2', metadata: { 'opencode-smart-questions': true }, result: { type: 'text', value: 'b'.repeat(1500) } },
    { type: 'tool-result', id: 'c3', metadata: { hiOutput: { protected: true } }, result: { type: 'text', value: 'c'.repeat(1500) } },
  ];
  for (const part of legacyFlags) {
    assert.equal(isTrimMeshProtected(part, {}, sid), false, 'bare legacy owner flag must fail closed');
  }

  // 2. Empty or "global" sessionID MUST fail closed even with a valid ledger token
  const contentText = 'protected body ' + 'p'.repeat(1500);
  const contentBoundMeta = stampMeshMetadata(sid, {
    owner: 'peer-policy',
    kind: 'remediation',
    protected: true,
    content: contentText,
  });
  const intactPart = { type: 'text', text: contentText, metadata: contentBoundMeta };
  assert.equal(isTrimMeshProtected(intactPart, {}, ''), false, 'empty sessionID must fail closed');
  assert.equal(isTrimMeshProtected(intactPart, {}, 'global'), false, 'global sessionID must fail closed');
  assert.equal(isTrimMeshProtected(intactPart, {}, sid), true, 'valid content-bound token must protect intact part');

  // 3. M02 content binding: tampering part text invalidates protection
  const tamperedPart = { type: 'text', text: contentText + ' tampered', metadata: contentBoundMeta };
  assert.equal(isTrimMeshProtected(tamperedPart, {}, sid), false, 'content-tampered part must fail closed (M02)');

  // 4. M01 TTL: expired provenance token fails closed
  const ttlMeta = stampMeshMetadata(sid, {
    owner: 'peer-policy',
    kind: 'remediation',
    protected: true,
    ttlMs: 1_000,
  });
  const ttlPart = { type: 'tool-result', id: 'c-ttl', metadata: ttlMeta, result: { type: 'text', value: 'x'.repeat(1500) } };
  assert.equal(isTrimMeshProtected(ttlPart, {}, sid), true);
  // Expire the ledger record to simulate elapsed TTL without sleeping
  const ledger = (globalThis as any)[MESH_SYMBOL]?.provenanceBySession?.get(sid);
  const tok = (ttlMeta[MESH_METADATA_KEY] as any).token;
  const rec = ledger?.get(tok);
  assert.ok(rec, 'ledger record should exist');
  rec.expiresAt = Date.now() - 1;
  assert.equal(isTrimMeshProtected(ttlPart, {}, sid), false, 'expired provenance token must fail closed (M01)');

  // 5. End-to-end pruneContext prunes unverified legacy flag parts
  const msgs = [
    { id: 'a1', role: 'assistant', content: [{ type: 'tool-call', id: 'c-leg', name: 'read', input: { path: 'x.txt' } }] },
    { id: 't1', role: 'tool', content: [{ type: 'tool-result', id: 'c-leg', metadata: { 'opencode-guardian': true }, result: { type: 'text', value: 'u'.repeat(1500) } }] },
    ...fillerTail(),
  ];
  pruneContext({ sessionID: sid, messages: msgs }, opts, { pressure: { ratio: 0.95, usableTokens: 15000 }, allowNewDrops: true });
  assert.equal(msgs[1].content[0].result.value, PRUNED, 'unverified legacy flag must not block pruning');
});

test('M06: session.deleted calls forgetMeshSession(sessionID, ctx.location?.directory) without wiping other project directories', async () => {
  resetMeshStateForTests();
  const root = mkdtempSync(join(tmpdir(), 'trim-m06-'));
  const dirA = join(root, 'proj-a');
  const dirB = join(root, 'proj-b');
  mkdirSync(dirA, { recursive: true });
  mkdirSync(dirB, { recursive: true });

  try {
    const forgottenA: string[] = [];
    const forgottenB: string[] = [];
    const disposePeerA = registerMeshPeer({
      id: 'peer-a',
      directory: dirA,
      capabilities: ['policy.gate'],
      onSessionForget: (sid) => forgottenA.push(sid),
    });
    const disposePeerB = registerMeshPeer({
      id: 'peer-b',
      directory: dirB,
      capabilities: ['policy.gate'],
      onSessionForget: (sid) => forgottenB.push(sid),
    });

    let emitEvent: ((ev: any) => void) | undefined;
    const ctx = {
      location: { directory: dirA },
      options: { tui: { enabled: false }, memory: { enabled: false } },
      tool: { hook: async () => ({ dispose() {} }) },
      session: { hook: async () => ({ dispose() {} }) },
      event: {
        subscribe: async ({ signal }: any) => (async function* () {
          while (!signal.aborted) {
            const ev = await new Promise((r) => { emitEvent = r; });
            if (!ev) break;
            yield ev;
          }
        })(),
      },
    };
    const disposeTrim = await setupTrim(ctx);

    recordMeshIntervention({
      sessionID: 's-m06',
      directory: dirB,
      owner: 'peer-b',
      kind: 'preflight-blocked',
      ruleIds: ['r1'],
      deterministic: true,
      active: true,
      updatedAt: Date.now(),
    });

    emitEvent?.({ type: 'session.deleted', location: { directory: dirA }, data: { sessionID: 's-m06' } });
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(forgottenA, ['s-m06'], 'same-directory peer must receive onSessionForget');
    assert.deepEqual(forgottenB, [], 'other-directory peer must NOT receive onSessionForget (M06)');
    assert.ok(getLatestMeshIntervention('s-m06', dirB), 'other-directory intervention must survive M06 scoped forget');

    emitEvent?.(null);
    await disposeTrim();
    disposePeerA();
    disposePeerB();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Canonical ./mesh manifest integrity (17 SHA-256 digests, no bridge.ts fork) and M03/M04 fail-closed handoff capacity & tombstones', () => {
  resetMeshStateForTests();
  assert.equal(BRIDGE_REVISION, '2.3.2');
  assert.equal(existsSync(new URL('../src/bridge.ts', import.meta.url)), false, 'forked src/bridge.ts must be removed');

  const manifestUrl = new URL('../mesh/mesh-manifest.json', import.meta.url);
  const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
  assert.equal(manifest.protocol, 'hi-mesh');
  assert.equal(manifest.wireMajor, 2);
  assert.equal(manifest.bridgeRevision, '2.3.2');
  const entries = Object.entries(manifest.files as Record<string, string>);
  assert.equal(entries.length, 17);
  for (const [rel, expected] of entries) {
    const fileUrl = new URL(`../mesh/${rel.replace(/^dist\/mesh\//, '')}`, import.meta.url);
    const actual = createHash('sha256').update(readFileSync(fileUrl)).digest('hex');
    assert.equal(actual, expected, `SHA-256 mismatch for ${rel}`);
  }

  // M03: setActiveMeshHandoff is fail-closed at MAX_BOUNDED_SESSIONS (never evicts live handoff)
  for (let i = 0; i < MAX_BOUNDED_SESSIONS; i++) {
    const ok = setActiveMeshHandoff(`s-ho-${i}`, {
      version: 'v1',
      source: 'peer-policy',
      action: 'question_required',
      kind: 'clarification',
      autoSelect: 'forbidden',
      handoffId: `ho-${i}`,
    });
    assert.equal(ok, true);
  }
  const overflow = setActiveMeshHandoff('s-ho-overflow', {
    version: 'v1',
    source: 'peer-policy',
    action: 'question_required',
    kind: 'clarification',
    autoSelect: 'forbidden',
    handoffId: 'ho-overflow',
  });
  assert.equal(overflow, false, 'M03: 513th live handoff must fail closed');
  assert.equal(getActiveMeshHandoff('s-ho-0')?.handoffId, 'ho-0', 'M03: existing live handoff must not be evicted');

  // M04: clearActiveMeshHandoff tombstones the cleared handoffId
  clearActiveMeshHandoff('s-ho-0');
  const replayCleared = setActiveMeshHandoff('s-ho-0', {
    version: 'v1',
    source: 'peer-policy',
    action: 'question_required',
    kind: 'clarification',
    autoSelect: 'forbidden',
    handoffId: 'ho-0',
  });
  assert.equal(replayCleared, false, 'M04: cleared handoffId must be tombstoned against replay');
});

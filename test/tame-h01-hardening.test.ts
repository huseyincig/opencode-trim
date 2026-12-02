import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { extractCandidates } from '../src/memory/extract.ts';
import { validateCandidateGate, containsSecretOrSensitive, correlateShortApproval } from '../src/memory/evidence.ts';
import { decideAdmission } from '../src/memory/admission.ts';
import { recallMemory, expandMemoryRecord } from '../src/memory/retrieval.ts';
import { createTameCapture } from '../src/memory/capture.ts';
import { parseOptions } from '../src/config.ts';
import { setupMemory, TOOL_NAME } from '../src/memory.ts';
import { TAME_DEFAULTS, type CaptureEnvelope, type ExtractedCandidate } from '../src/memory/types.ts';

const T0 = 1_760_000_000_000;

function makeCand(overrides: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_a',
    scope: 'project',
    scopeID: '/repo',
    kind: 'CONSTRAINT',
    key: 'policy.git.commit',
    value: 'deny_without_approval',
    text: 'Asla açık onay olmadan git commit yapma.',
    polarity: 'negative',
    conditions: ['açık onay olmadan'],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: T0,
    sourceIdentity: 'evt_1:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_a', messageID: 'msg_1', eventID: 'evt_1' }],
    parserReasons: ['USER_CONSTRAINT_SIGNAL'],
    ...overrides,
  };
}

test('H01-T01: session/task/worktree scope ACL enforced on search, recent, and mem_ID detail expand across sessions', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/repo');

  // Session A stores a session-private constraint, a task constraint, and a project constraint
  const rSess = tame.ingestCandidate(makeCand({
    sessionID: 'ses_A',
    scope: 'session',
    scopeID: 'ses_A',
    key: 'policy.session.only',
    value: 'deny_always',
    text: 'Bu oturumda asla commit yapma ve gizli session kuralını koru.',
    sourceIdentity: 'evt_sess_a:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_A', messageID: 'msg_sa', eventID: 'evt_sess_a' }],
  }));
  const rTask = tame.ingestCandidate(makeCand({
    sessionID: 'ses_A',
    scope: 'task',
    scopeID: 'task:ses_A',
    key: 'policy.task.only',
    value: 'deny_always',
    text: 'Bu sprintte deploy çalıştırma kuralı.',
    sourceIdentity: 'evt_task_a:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_A', messageID: 'msg_ta', eventID: 'evt_task_a' }],
  }));
  const rProj = tame.ingestCandidate(makeCand({
    sessionID: 'ses_A',
    scope: 'project',
    scopeID: '/repo',
    key: 'policy.project.shared',
    value: 'deny_always',
    text: 'Bu proje genelinde asla force push yapma.',
    sourceIdentity: 'evt_proj_a:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_A', messageID: 'msg_pa', eventID: 'evt_proj_a' }],
  }));
  assert.equal(rSess.decision.action, 'ACCEPT_ACTIVE');
  assert.equal(rTask.decision.action, 'ACCEPT_ACTIVE');
  assert.equal(rProj.decision.action, 'ACCEPT_ACTIVE');

  // Caller in Session B MUST NOT see Session A's session/task records via search, recent, or direct ID expand
  const searchB = recallMemory(tame, {
    namespace: 'proj:/repo',
    query: 'oturumda commit sprintte deploy proje force push',
    callerSessionID: 'ses_B',
    currentSessionID: 'ses_B',
    now: T0 + 1000,
  });
  const idsB = searchB.results.map((r) => r.id);
  assert.ok(!idsB.includes(rSess.recordID!), 'Session B MUST NOT search Session A session-scoped record');
  assert.ok(!idsB.includes(rTask.recordID!), 'Session B MUST NOT search Session A task-scoped record');
  assert.ok(idsB.includes(rProj.recordID!), 'Session B SHOULD see shared project-scoped record');

  // Even if Session B passes filterSessionID: 'ses_A' (spoofing filter), authorization must deny session/task records
  const spoofB = recallMemory(tame, {
    namespace: 'proj:/repo',
    recent: true,
    filterSessionID: 'ses_A',
    callerSessionID: 'ses_B',
    now: T0 + 1000,
  });
  assert.ok(!spoofB.results.some((r) => r.id === rSess.recordID), 'Spoofed filterSessionID must not bypass caller ACL');
  assert.ok(!spoofB.results.some((r) => r.id === rTask.recordID), 'Spoofed filterSessionID must not leak task record');

  // Direct mem_ID expand from Session B must return null (indistinguishable from missing)
  assert.equal(expandMemoryRecord(tame, 'proj:/repo', rSess.recordID!, T0 + 1000, { callerSessionID: 'ses_B' }), null);
  assert.equal(expandMemoryRecord(tame, 'proj:/repo', rTask.recordID!, T0 + 1000, { callerSessionID: 'ses_B' }), null);
  assert.ok(expandMemoryRecord(tame, 'proj:/repo', rProj.recordID!, T0 + 1000, { callerSessionID: 'ses_B' }) !== null);

  // Session A CAN see and expand its own session & task records
  const searchA = recallMemory(tame, {
    namespace: 'proj:/repo',
    recent: true,
    callerSessionID: 'ses_A',
    currentSessionID: 'ses_A',
    now: T0 + 1000,
  });
  assert.ok(searchA.results.some((r) => r.id === rSess.recordID));
  assert.ok(searchA.results.some((r) => r.id === rTask.recordID));
  assert.ok(expandMemoryRecord(tame, 'proj:/repo', rSess.recordID!, T0 + 1000, { callerSessionID: 'ses_A' }) !== null);

  // Unknown/unidentified caller (no callerSessionID) must NOT see session/task records
  const anon = recallMemory(tame, { namespace: 'proj:/repo', recent: true, now: T0 + 1000 });
  assert.ok(!anon.results.some((r) => r.id === rSess.recordID));
  assert.ok(!anon.results.some((r) => r.id === rTask.recordID));
  assert.equal(expandMemoryRecord(tame, 'proj:/repo', rSess.recordID!, T0 + 1000), null);

  tame.close();
  base.close();
});

test('H01-T02: assistant anchor-only claims (file:line / TS1234) stay REPORTED and cannot auto-promote to ACTIVE', () => {
  const cands = extractCandidates({
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    messageID: 'msg_a1',
    ordinal: 0,
    kind: 'assistant-text',
    role: 'assistant',
    observedAt: T0,
    content: 'Root cause: src/fake.ts:99 always causes TS1234 compile error.',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'msg_a1', partOrdinal: 0 }],
  });
  for (const c of cands) {
    assert.equal(c.evidenceLevel, 'REPORTED', 'Anchor-only assistant claim must NEVER be CORROBORATED');
    const dec = decideAdmission(
      c,
      { expectedNamespace: 'proj:/repo', relationKind: 'none', canReserveBudget: true },
      { acceptThreshold: 75, holdThreshold: 50 },
    );
    assert.notEqual(dec.action, 'ACCEPT_ACTIVE', 'Anchor-only assistant claim must NEVER become ACCEPT_ACTIVE');
  }
});

test('H01-T03: fake shell test output (printf, missing exitCode, executed=false, pipe, truncated) never produces VERIFIED_ARTIFACT VERIFICATION', () => {
  const badToolEnvelopes: Array<{ label: string; env: CaptureEnvelope }> = [
    {
      label: 'printf fake tests 100',
      env: {
        namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'c1',
        kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
        command: `printf 'tests 100\\n'`, exitCode: 0, executed: true, observedAt: T0,
        content: 'tests 100\n',
        evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'c1' }],
      },
    },
    {
      label: 'missing exitCode on npm test',
      env: {
        namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'c2',
        kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
        command: 'npm test', exitCode: undefined, executed: true, observedAt: T0,
        content: 'ℹ tests 20\nℹ pass 20\nℹ fail 0\n',
        evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'c2' }],
      },
    },
    {
      label: 'executed=false',
      env: {
        namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'c3',
        kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
        command: 'npm test', exitCode: 0, executed: false, observedAt: T0,
        content: 'ℹ tests 20\nℹ pass 20\nℹ fail 0\n',
        evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'c3' }],
      },
    },
    {
      label: 'piped command masking exit code',
      env: {
        namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'c4',
        kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
        command: 'npm test | cat', exitCode: 0, executed: true, observedAt: T0,
        content: 'ℹ tests 20\nℹ pass 20\nℹ fail 0\n',
        evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'c4' }],
      },
    },
    {
      label: 'missing fail counter (tests 100 without pass/fail)',
      env: {
        namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'c5',
        kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
        command: 'npm test', exitCode: 0, executed: true, observedAt: T0,
        content: 'tests 100\n',
        evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'c5' }],
      },
    },
    {
      label: 'truncated output',
      env: {
        namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'c6',
        kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
        command: 'npm test', exitCode: 0, executed: true, outputTruncated: true, observedAt: T0,
        content: 'ℹ tests 20\nℹ pass 20\nℹ fail 0\n',
        evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'c6' }],
      },
    },
  ];
  for (const { label, env } of badToolEnvelopes) {
    const cands = extractCandidates(env);
    assert.equal(
      cands.some((c) => c.kind === 'VERIFICATION' && c.authority === 'VERIFIED_ARTIFACT'),
      false,
      `Must NOT produce VERIFIED_ARTIFACT VERIFICATION for: ${label}`,
    );
  }

  // Genuine verified runner (executed: true, exitCode: 0, npm test, explicit tests/pass/fail=0) MUST succeed
  const genuine = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'c_ok',
    kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
    command: 'npm test', exitCode: 0, executed: true, observedAt: T0,
    sourceRevision: 'snap_abc123',
    content: 'ℹ tests 42\nℹ pass 42\nℹ fail 0\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'c_ok' }],
  });
  assert.ok(genuine.some((c) => c.kind === 'VERIFICATION' && c.authority === 'VERIFIED_ARTIFACT' && c.evidenceLevel === 'DIRECT'));
});

test('H01-T04/T17: questions, inline quotes, examples, and hypotheticals never become USER_EXPLICIT directives; config 85% and git deny_always stay accurate', () => {
  const nonDirectives = [
    '"Asla commit yapma" cümlesi doğru mu?',
    'Commit yapmasak daha iyi mi?',
    'maxTokens: 250000 mi yoksa 200000 mi?',
    'Örnek: maxTokens: 250000',
    'Don\'t interpret "never push" as a rule.',
    'If we hypothetically never ran tests, what would happen?',
    '| Rule | Value |\n| --- | --- |\n| Never push | true |',
  ];
  for (let i = 0; i < nonDirectives.length; i++) {
    const cands = extractCandidates({
      namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', messageID: `m_nd_${i}`, ordinal: 0,
      kind: 'user-delivered', role: 'user', observedAt: T0 + i,
      content: nonDirectives[i],
      evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: `m_nd_${i}` }],
    });
    for (const c of cands) {
      const dec = decideAdmission(
        c,
        { expectedNamespace: 'proj:/repo', relationKind: 'none', canReserveBudget: true },
        { acceptThreshold: 75, holdThreshold: 50 },
      );
      assert.notEqual(dec.action, 'ACCEPT_ACTIVE', `Non-directive user text became ACCEPT_ACTIVE: "${nonDirectives[i]}" -> ${JSON.stringify(c)}`);
    }
  }

  // T17: pruneAt: 85% keeps full % token, never truncates to "85"
  const pctCands = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', messageID: 'm_pct', ordinal: 0,
    kind: 'user-delivered', role: 'user', observedAt: T0,
    content: 'Kararımız: Bu proje için pruneAt: 85% olarak ayarla.',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm_pct' }],
  });
  assert.equal(pctCands.length, 1);
  assert.equal(pctCands[0].key, 'project.config.pruneAt');
  assert.equal(pctCands[0].value, '85%');

  // T17: Unconditional ban ("asla push yapma") => deny_always, NOT deny_without_approval
  const absBan = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', messageID: 'm_abs', ordinal: 0,
    kind: 'user-delivered', role: 'user', observedAt: T0,
    content: 'Bundan sonra asla push yapma.',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm_abs' }],
  });
  assert.equal(absBan.length, 1);
  assert.equal(absBan[0].value, 'deny_always');

  // T17: Approval-gated ban => deny_without_approval
  const condBan = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', messageID: 'm_cond', ordinal: 0,
    kind: 'user-delivered', role: 'user', observedAt: T0,
    content: 'Bundan sonra açık onay olmadan push yapma.',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm_cond' }],
  });
  assert.equal(condBan.length, 1);
  assert.equal(condBan[0].value, 'deny_without_approval');
});

test('H01-T10: step.ended snapshot binds strictly to assistantMessageID and does not bleed across unrelated steps', async () => {
  const captured: CaptureEnvelope[] = [];
  const cap = createTameCapture({
    namespace: 'proj:/repo',
    projectID: '/repo',
    onEnvelope: (env) => { captured.push(env); },
  });

  // Step 1 finishes with snapshot_1 for msg_1
  await cap.handleEvent({
    id: 'evt_step_1', type: 'session.step.ended',
    data: { sessionID: 'ses_1', assistantMessageID: 'msg_1', snapshot: 'snap_msg_1' },
  });
  // Unrelated later tool call on msg_2 WITHOUT a step.ended snapshot for msg_2 must NOT inherit snap_msg_1!
  await cap.handleEvent({
    id: 'evt_tc_2', type: 'session.tool.called',
    data: { sessionID: 'ses_1', assistantMessageID: 'msg_2', id: 'call_2', name: 'shell', input: { command: 'npm test' } },
  });
  cap.observeToolAfter({ sessionID: 'ses_1', callID: 'call_2', toolName: 'shell', command: 'npm test', exitCode: 0 });
  await cap.handleEvent({
    id: 'evt_ts_2', type: 'session.tool.success',
    data: { sessionID: 'ses_1', assistantMessageID: 'msg_2', id: 'call_2', executed: true, content: 'ℹ tests 5\nℹ pass 5\nℹ fail 0\n' },
  });
  await cap.flush();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].sourceRevision, undefined, 'Tool event on msg_2 must NOT inherit stale snapshot from msg_1');
});

test('H01-T14/T16: store enforces trusted expectedNamespace, validates evidenceRef ownership, and rejects pre-truncation / PEM / JSON secrets', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/trusted');

  // Candidate claiming foreign namespace MUST be rejected by trusted store namespace
  const foreignRes = tame.ingestCandidate(makeCand({
    namespace: 'proj:/attacker',
    evidenceRefs: [{ namespace: 'proj:/attacker', sessionID: 'ses_a', messageID: 'm1' }],
  }));
  assert.equal(foreignRes.decision.action, 'REJECT');
  assert.ok(foreignRes.decision.reasonCodes.includes('FOREIGN_NAMESPACE'));

  // EvidenceRef missing messageID/eventID/callID or mismatched sessionID rejected
  const badRefGate = validateCandidateGate(
    makeCand({ evidenceRefs: [{ namespace: 'proj:/trusted', sessionID: 'ses_other' }] }),
    { expectedNamespace: 'proj:/trusted' },
  );
  assert.equal(badRefGate.ok, false);

  // PEM private key & JSON escaped secret detected
  assert.equal(containsSecretOrSensitive('-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA'), true);
  assert.equal(containsSecretOrSensitive('{"api_key":"my_super_secret_token_9876543210"}'), true);

  tame.close();
  base.close();
});

test('H01-T13: agentAllowlist resolves agent via ctx.session.get when durable event lacks agent field, and invalidates cache on session.agent.selected', async () => {
  const opts = parseOptions({
    memory: {
      enabled: true,
      dbPath: ':memory:',
      agentAllowlist: ['coder'],
      tame: { enabled: true, mode: 'active', acceptThreshold: 60, holdThreshold: 40 },
    },
  });
  let currentAgent = 'coder';
  const eventQueue: any[] = [];
  let wake: (() => void) | null = null;
  const pushEv = (ev: any) => { eventQueue.push(ev); if (wake) { const w = wake; wake = null; w(); } };
  const tools = new Map<string, any>();
  let promptHook: ((ev: any) => any) | null = null;

  const ctx = {
    location: { directory: '/tmp/h01-t13-repo' },
    session: {
      get: async ({ sessionID }: any) => ({ id: sessionID, agent: currentAgent, location: { directory: '/tmp/h01-t13-repo' } }),
      hook: (name: string, fn: any) => {
        if (name === 'prompt') promptHook = fn;
        return { dispose() {} };
      },
    },
    tool: {
      hook: () => ({ dispose() {} }),
      transform: (fn: any) => { fn({ add: (d: any) => tools.set(d.name, d) }); return { dispose() {} }; },
    },
    event: {
      subscribe: ({ signal }: any) => ({
        async *[Symbol.asyncIterator]() {
          while (!signal?.aborted) {
            if (eventQueue.length) yield eventQueue.shift();
            else await new Promise<void>((r) => { wake = r; signal?.addEventListener('abort', () => r(), { once: true }); });
          }
        },
      }),
    },
  };

  let getStats: any;
  const stop = await setupMemory(ctx, opts, { onReady: (r: any) => { getStats = r.getTameStats; } });

  // 1. Prompt + durable event WITHOUT agent field -> must resolve 'coder' via session.get and ACCEPT!
  await promptHook!({ sessionID: 'ses_acl', messageID: 'm_acl_1', location: { directory: '/tmp/h01-t13-repo' }, agent: 'coder', prompt: { text: 'Bundan sonra asla force push yapma.' } });
  pushEv({ id: 'evt_acl_1', type: 'session.inbox.delivered', location: { directory: '/tmp/h01-t13-repo' }, data: { sessionID: 'ses_acl', inboxID: 'm_acl_1' } });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(getStats().active, 1, 'Allowed agent must be resolved via session.get even when durable event omits agent');

  // 2. Switch agent to disallowed 'auditor' via session.agent.selected -> cache invalidated, next prompt denied!
  currentAgent = 'auditor';
  pushEv({ id: 'evt_ag_sw', type: 'session.agent.selected', location: { directory: '/tmp/h01-t13-repo' }, data: { sessionID: 'ses_acl', agent: 'auditor', previous: 'coder' } });
  await new Promise((r) => setTimeout(r, 30));
  await promptHook!({ sessionID: 'ses_acl', messageID: 'm_acl_2', location: { directory: '/tmp/h01-t13-repo' }, prompt: { text: 'Bundan sonra asla rebase yapma.' } });
  pushEv({ id: 'evt_acl_2', type: 'session.inbox.delivered', location: { directory: '/tmp/h01-t13-repo' }, data: { sessionID: 'ses_acl', inboxID: 'm_acl_2' } });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(getStats().active, 1, 'After switching to disallowed agent, cache must invalidate and deny capture');

  await stop();
});

test('H01-T11: short approval rejects ambiguous/interrupted proposals and requires clean single completed proposal', () => {
  const p1 = makeCand({ kind: 'DECISION', authority: 'AGENT_PROPOSAL', evidenceLevel: 'REPORTED', isProposal: true, text: 'Proposal A: use WAL.', observedAt: T0, sourceIdentity: 'm1:0' });
  const badProp = makeCand({ kind: 'DECISION', authority: 'AGENT_PROPOSAL', evidenceLevel: 'REPORTED', isProposal: true, text: 'Proposal B: api_key=SuperSecret123456', observedAt: T0, sourceIdentity: 'm2:0' });
  const approval = makeCand({ kind: 'OBSERVATION', isShortApproval: true, text: 'evet', observedAt: T0 + 1000, sourceIdentity: 'm3:0' });

  // Unsafe proposal with secret must NEVER be promoted by short approval
  const resBad = correlateShortApproval(approval, [badProp]);
  assert.equal(resBad.ok, false, 'Short approval must NEVER promote a secret-bearing proposal');

  // Single clean proposal succeeds
  const resOk = correlateShortApproval(approval, [p1]);
  assert.equal(resOk.ok, true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryStore } from '../src/memory-store.ts';
import { openTameStore } from '../src/memory/store.ts';
import { extractCandidates } from '../src/memory/extract.ts';
import { classifyCandidateRelation } from '../src/memory/dedupe.ts';
import { recallMemory } from '../src/memory/retrieval.ts';
import { TAME_DEFAULTS, type ExtractedCandidate } from '../src/memory/types.ts';

const T0 = 1_760_000_000_000;

function makeCand(overrides: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_a',
    scope: 'project',
    scopeID: '/repo',
    kind: 'DECISION',
    key: 'project.config.maxTokens',
    value: '250000',
    text: 'Kararımız: maxTokens=250000 kullanacağız.',
    polarity: 'positive',
    conditions: [],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: T0,
    sourceTime: T0,
    sourceIdentity: 'evt_1:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_a', messageID: 'm1', eventID: 'evt_1' }],
    parserReasons: ['USER_DECISION_SIGNAL'],
    ...overrides,
  };
}

test('H02-T06: older event replay never overwrites newer decision, HOST_POLICY dominates USER_EXPLICIT, and conditional rules coexist without clobbering global rules', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/repo');

  // 1. Chronology: 250k (t=0) -> 200k (t+5000) -> late replay of 250k (t+1000) MUST NOT overwrite 200k!
  const r1 = tame.ingestCandidate(makeCand({ value: '250000', observedAt: T0, sourceTime: T0, sourceIdentity: 'evt_c1:0' }), { now: T0 });
  assert.equal(r1.decision.action, 'ACCEPT_ACTIVE');
  const r2 = tame.ingestCandidate(makeCand({ value: '200000', text: 'Kararımız: maxTokens=200000 olarak güncelle.', observedAt: T0 + 5000, sourceTime: T0 + 5000, sourceIdentity: 'evt_c2:0' }), { now: T0 + 5000 });
  assert.equal(r2.decision.action, 'SUPERSEDE_TYPED');

  const lateReplay = tame.ingestCandidate(makeCand({ value: '250000', text: 'Kararımız: maxTokens=250000 eski kayıt.', observedAt: T0 + 1000, sourceTime: T0 + 1000, sourceIdentity: 'evt_c_late:0' }), { now: T0 + 6000 });
  assert.notEqual(lateReplay.decision.action, 'SUPERSEDE_TYPED', 'Older event replay MUST NOT supersede newer decision');
  assert.notEqual(lateReplay.decision.action, 'ACCEPT_ACTIVE', 'Older event replay MUST NOT create duplicate active slot');
  assert.equal(tame.getById('proj:/repo', r2.recordID!)?.status, 'ACTIVE');
  assert.equal(tame.getById('proj:/repo', r2.recordID!)?.value, '200000');

  // 2. HOST_POLICY strictly dominates USER_EXPLICIT (user cannot supersede HOST_POLICY)
  const hostRule = tame.ingestCandidate(makeCand({
    kind: 'CONSTRAINT',
    key: 'policy.security.sandbox',
    value: 'deny_always',
    text: 'Host policy: sandbox bypass is strictly forbidden.',
    polarity: 'negative',
    authority: 'HOST_POLICY',
    evidenceLevel: 'DIRECT',
    observedAt: T0 + 10_000,
    sourceTime: T0 + 10_000,
    sourceIdentity: 'evt_host:0',
  }), { now: T0 + 10_000 });
  assert.equal(hostRule.decision.action, 'ACCEPT_ACTIVE');
  const hostRec = tame.getById('proj:/repo', hostRule.recordID!)!;
  const relUserVsHost = classifyCandidateRelation(
    makeCand({
      kind: 'CONSTRAINT',
      key: 'policy.security.sandbox',
      value: 'allow',
      text: 'User override: allow sandbox bypass.',
      polarity: 'positive',
      authority: 'USER_EXPLICIT',
      evidenceLevel: 'DIRECT',
      observedAt: T0 + 11_000,
      sourceTime: T0 + 11_000,
      sourceIdentity: 'evt_u_ovr:0',
    }),
    [hostRec],
  );
  assert.equal(relUserVsHost.kind, 'contradiction-unproven', 'USER_EXPLICIT must NOT supersede HOST_POLICY');

  // 3. Different conditions on same typed key coexist in separate conditional slots (global rule NOT clobbered!)
  const globalBan = tame.ingestCandidate(makeCand({
    kind: 'CONSTRAINT',
    key: 'policy.git.commit',
    value: 'deny_always',
    text: 'Bundan sonra asla git commit yapma.',
    polarity: 'negative',
    conditions: [],
    observedAt: T0 + 20_000,
    sourceTime: T0 + 20_000,
    sourceIdentity: 'evt_gban:0',
  }), { now: T0 + 20_000 });
  assert.equal(globalBan.decision.action, 'ACCEPT_ACTIVE');

  const branchCond = tame.ingestCandidate(makeCand({
    kind: 'CONSTRAINT',
    key: 'policy.git.commit',
    value: 'allow_under_condition',
    text: 'Only on release branch commit is allowed.',
    polarity: 'conditional',
    conditions: ['except on release branch'],
    observedAt: T0 + 21_000,
    sourceTime: T0 + 21_000,
    sourceIdentity: 'evt_bcond:0',
  }), { now: T0 + 21_000 });
  assert.notEqual(branchCond.decision.action, 'SUPERSEDE_TYPED', 'Conditional exception must NOT overwrite global rule');
  assert.equal(tame.getById('proj:/repo', globalBan.recordID!)?.status, 'ACTIVE', 'Global rule must stay ACTIVE');

  tame.close();
  base.close();
});

test('H02-T15: same-count verification on new revision supersedes old revision, full command digest avoids 64-char collision, and verified pass emits RESOLVES edge for matching failure', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/repo');

  // 1. Long commands sharing first 64 chars with DIFFERENT args must get DISTINCT typed keys!
  const prefix = `npm run test -- --filter=${'a'.repeat(50)}`;
  const cA = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'ca',
    kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
    command: `${prefix}_suite_alpha`, exitCode: 0, executed: true, observedAt: T0, sourceRevision: 'rev1',
    content: 'ℹ tests 10\nℹ pass 10\nℹ fail 0\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'ca' }],
  })[0];
  const cB = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'cb',
    kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
    command: `${prefix}_suite_beta`, exitCode: 0, executed: true, observedAt: T0 + 1000, sourceRevision: 'rev1',
    content: 'ℹ tests 10\nℹ pass 10\nℹ fail 0\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'cb' }],
  })[0];
  assert.ok(cA?.key && cB?.key && cA.key !== cB.key, `Commands differing past 64 chars collided: ${cA?.key} vs ${cB?.key}`);

  // 2. Identical pass=10,fail=0 on NEW revision rev2 MUST SUPERSEDE rev1 (updating sourceRevision), NOT silently link duplicate!
  const v1 = tame.ingestCandidate(cA, { now: T0 });
  assert.equal(v1.decision.action, 'ACCEPT_ACTIVE');
  const cA2 = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'ca2',
    kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
    command: `${prefix}_suite_alpha`, exitCode: 0, executed: true, observedAt: T0 + 5000, sourceRevision: 'rev2',
    content: 'ℹ tests 10\nℹ pass 10\nℹ fail 0\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'ca2' }],
  })[0];
  const v2 = tame.ingestCandidate(cA2, { now: T0 + 5000 });
  assert.equal(v2.decision.action, 'SUPERSEDE_TYPED', `Expected SUPERSEDE_TYPED on new revision rev2, got ${JSON.stringify(v2)}`);
  assert.equal(tame.getById('proj:/repo', v2.recordID!)?.sourceRevision, 'rev2');

  // 3. Failure -> matching verified pass resolves failure with RESOLVES edge (while unrelated failure stays ACTIVE!)
  const fMatch = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'cf1',
    kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'error',
    command: 'npm test', exitCode: 1, executed: true, observedAt: T0 + 10_000, sourceRevision: 'rev3',
    content: 'AssertionError: expected 1 to equal 2\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'cf1' }],
  })[0];
  const fOther = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'cf2',
    kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'error',
    command: 'npm run lint', exitCode: 1, executed: true, observedAt: T0 + 10_500, sourceRevision: 'rev3',
    content: 'error TS2339: missing property\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'cf2' }],
  })[0];
  const rf1 = tame.ingestCandidate(fMatch, { now: T0 + 10_000 });
  const rf2 = tame.ingestCandidate(fOther, { now: T0 + 10_500 });
  assert.equal(rf1.decision.action, 'ACCEPT_ACTIVE');
  assert.equal(rf2.decision.action, 'ACCEPT_ACTIVE');

  const passFix = extractCandidates({
    namespace: 'proj:/repo', projectID: '/repo', sessionID: 'ses_1', callID: 'cp1',
    kind: 'tool-evidence', role: 'tool', toolName: 'shell', toolStatus: 'completed',
    command: 'npm test', exitCode: 0, executed: true, observedAt: T0 + 12_000, sourceRevision: 'rev4',
    content: 'ℹ tests 25\nℹ pass 25\nℹ fail 0\n',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', callID: 'cp1' }],
  })[0];
  const rp = tame.ingestCandidate(passFix, { now: T0 + 12_000 });
  assert.equal(rp.decision.action, 'ACCEPT_ACTIVE');
  assert.equal(tame.getById('proj:/repo', rf1.recordID!)?.status, 'SUPERSEDED', 'Matching failure must be resolved by verified pass');
  assert.equal(tame.getById('proj:/repo', rf2.recordID!)?.status, 'ACTIVE', 'Unrelated lint failure must NOT be resolved by npm test pass');

  const relRows = base.getDatabase()!.prepare(
    `SELECT relation_kind FROM tame_relations WHERE namespace = 'proj:/repo' AND from_id = ? AND to_id = ?`,
  ).all(rp.recordID!, rf1.recordID!) as any[];
  assert.ok(relRows.some((r) => r.relation_kind === 'RESOLVES'), 'Expected RESOLVES relation edge from verified pass to resolved failure');

  tame.close();
  base.close();
});

test('H02-T07: multi-evidence session delete preserves corroborated project record, and session.revert.committed quarantines reverted evidence', () => {
  const base = openMemoryStore({ dbPath: ':memory:', retentionDays: 60 });
  const tame = openTameStore(base.getDatabase()!, TAME_DEFAULTS, 'proj:/repo');

  // 1. Project record corroborated by BOTH ses_A and ses_B
  const rA = tame.ingestCandidate(makeCand({
    sessionID: 'ses_A',
    text: 'Kararımız: her zaman strict TypeScript kullanacağız.',
    key: 'project.rule.strictTs',
    value: 'true',
    observedAt: T0,
    sourceTime: T0,
    sourceIdentity: 'evt_ma:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_A', messageID: 'm_a1', eventID: 'evt_ma' }],
  }), { now: T0 });
  assert.equal(rA.decision.action, 'ACCEPT_ACTIVE');
  // Session B repeats same decision -> LINK_DUPLICATE attaches ses_B evidence
  const rB = tame.ingestCandidate(makeCand({
    sessionID: 'ses_B',
    text: 'Kararımız: her zaman strict TypeScript kullanacağız.',
    key: 'project.rule.strictTs',
    value: 'true',
    observedAt: T0 + 2000,
    sourceTime: T0 + 2000,
    sourceIdentity: 'evt_mb:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_B', messageID: 'm_b1', eventID: 'evt_mb' }],
  }), { now: T0 + 2000 });
  assert.equal(rB.decision.action, 'LINK_DUPLICATE');

  // Deleting ses_A MUST NOT mark rA sourceUnavailable because ses_B still supports it!
  tame.onSessionDeleted('proj:/repo', 'ses_A');
  assert.equal(Boolean(tame.getById('proj:/repo', rA.recordID!)?.sourceUnavailable), false, 'Record with valid ses_B evidence must stay sourceUnavailable=false');

  // Deleting ses_B TOO -> now zero live supporting sources remain -> sourceUnavailable becomes true!
  tame.onSessionDeleted('proj:/repo', 'ses_B');
  assert.equal(tame.getById('proj:/repo', rA.recordID!)?.sourceUnavailable, true, 'Record with zero remaining evidence must become sourceUnavailable=true');

  // 2. session.revert.committed quarantines records created after the revert boundary (excluded from normal recall)
  const beforeRev = tame.ingestCandidate(makeCand({
    sessionID: 'ses_rev',
    key: 'project.rule.before',
    value: 'keep',
    text: 'Kararımız: revert öncesi kural korunsun.',
    observedAt: T0 + 10_000,
    sourceTime: T0 + 10_000,
    sourceIdentity: 'evt_rev1:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_rev', messageID: 'msg_keep', eventID: 'evt_rev1' }],
  }), { now: T0 + 10_000 });
  const afterRev = tame.ingestCandidate(makeCand({
    sessionID: 'ses_rev',
    key: 'project.rule.after',
    value: 'drop',
    text: 'Kararımız: revert sonrası yanlış kural karantinaya alınmalı.',
    observedAt: T0 + 15_000,
    sourceTime: T0 + 15_000,
    sourceIdentity: 'evt_rev2:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_rev', messageID: 'msg_reverted', eventID: 'evt_rev2' }],
  }), { now: T0 + 15_000 });

  tame.onSessionReverted('proj:/repo', 'ses_rev', 'msg_keep', T0 + 20_000);
  assert.equal(tame.getById('proj:/repo', beforeRev.recordID!)?.status, 'ACTIVE', 'Record at/before revert boundary stays ACTIVE');
  assert.equal(tame.getById('proj:/repo', afterRev.recordID!)?.status, 'QUARANTINED', 'Record after revert boundary must be QUARANTINED');

  const rec = recallMemory(tame, { namespace: 'proj:/repo', query: 'revert kural', callerSessionID: 'ses_rev', now: T0 + 21_000 });
  assert.ok(rec.results.some((r) => r.id === beforeRev.recordID));
  assert.ok(!rec.results.some((r) => r.id === afterRev.recordID));

  tame.close();
  base.close();
});

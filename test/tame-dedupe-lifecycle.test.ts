import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeContentHash,
  jaccardSimilarity,
  classifyCandidateRelation,
} from '../src/memory/dedupe.ts';
import {
  canTransitionStatus,
  isRecordExpired,
  computeVictimRetentionScore,
  selectEvictionVictims,
} from '../src/memory/lifecycle.ts';
import { TAME_DEFAULTS, TAME_POLICY_VERSION, type ExtractedCandidate, type MemoryRecord } from '../src/memory/types.ts';

function makeCand(overrides: Partial<ExtractedCandidate> = {}): ExtractedCandidate {
  return {
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    scope: 'project',
    scopeID: '/repo',
    kind: 'CONSTRAINT',
    text: 'Açık onay olmadan commit ve push yapılmayacak.',
    polarity: 'negative',
    conditions: ['açık onay olmadan'],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: 1_700_000_000_000,
    sourceIdentity: 'evt_1:0',
    evidenceRefs: [{ namespace: 'proj:/repo', sessionID: 'ses_1', messageID: 'm1', eventID: 'evt_1' }],
    parserReasons: ['USER_CONSTRAINT_SIGNAL'],
    ...overrides,
  };
}

function makeRecord(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const base: MemoryRecord = {
    id: 'mem_1',
    namespace: 'proj:/repo',
    projectID: '/repo',
    sessionID: 'ses_1',
    scope: 'project',
    scopeID: '/repo',
    kind: 'CONSTRAINT',
    key: 'policy.git.commitPush',
    value: 'deny_without_approval',
    text: 'Açık onay olmadan commit ve push yapılmayacak.',
    polarity: 'negative',
    conditions: ['açık onay olmadan'],
    sourceMessageIDs: ['m1'],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    score: 95,
    status: 'ACTIVE',
    pinned: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    observedAt: 1_700_000_000_000,
    contentHash: 'abc',
    policyVersion: TAME_POLICY_VERSION,
    reasonCodes: ['PROTECTED_USER_CONSTRAINT'],
    accessCount: 0,
    ...overrides,
  };
  return base;
}

test('F04: 3-level dedup distinguishes cross-scope hashes, authorized typed supersession, unproven conflicts, and opposite-polarity near matches', () => {
  // L1: Scope- and polarity-bound hashes
  const c1 = makeCand();
  const cOtherProj = makeCand({ namespace: 'proj:/other', projectID: '/other', scopeID: '/other' });
  const cPos = makeCand({ text: 'Commit ve push yapılabilir.', polarity: 'positive', conditions: [] });
  assert.notEqual(computeContentHash(c1), computeContentHash(cOtherProj));
  assert.notEqual(computeContentHash(c1), computeContentHash(cPos));

  // L2: Same typed key + same value -> same-typed-value
  const existingConfig = makeRecord({
    id: 'mem_cfg_1',
    kind: 'DECISION',
    key: 'project.config.maxTokens',
    value: '250k',
    text: 'Use maxTokens=250k for this project.',
    polarity: 'positive',
    conditions: [],
  });
  const sameCfg = makeCand({
    kind: 'DECISION',
    key: 'project.config.maxTokens',
    value: '250k',
    text: 'Set maxTokens=250k for the project.',
    polarity: 'positive',
    conditions: [],
  });
  const relSame = classifyCandidateRelation(sameCfg, [existingConfig]);
  assert.equal(relSame.kind, 'same-typed-value');
  assert.equal(relSame.targetID, 'mem_cfg_1');

  // L2: Same typed key + new value + equal/higher authority -> authorized-typed-replacement
  const newCfgUser = makeCand({
    kind: 'DECISION',
    key: 'project.config.maxTokens',
    value: '400k',
    text: 'Update maxTokens=400k for this project.',
    polarity: 'positive',
    conditions: [],
    authority: 'USER_EXPLICIT',
  });
  const relReplace = classifyCandidateRelation(newCfgUser, [existingConfig]);
  assert.equal(relReplace.kind, 'authorized-typed-replacement');
  assert.equal(relReplace.targetID, 'mem_cfg_1');

  // L2: Lower authority (AGENT_OBSERVATION) contradicting USER_EXPLICIT -> contradiction-unproven (NEVER overwrite)
  const newCfgAgent = makeCand({
    kind: 'DECISION',
    key: 'project.config.maxTokens',
    value: '128k',
    text: 'Use maxTokens=128k.',
    polarity: 'positive',
    conditions: [],
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'REPORTED',
  });
  const relConflict = classifyCandidateRelation(newCfgAgent, [existingConfig]);
  assert.equal(relConflict.kind, 'contradiction-unproven');
  assert.equal(relConflict.targetID, 'mem_cfg_1');

  // L3: High lexical overlap with SAME polarity -> near-duplicate (hold, never silent overwrite)
  const existingLesson = makeRecord({
    id: 'mem_les_1',
    kind: 'LESSON',
    key: undefined,
    value: undefined,
    text: 'Always use plan.state field instead of plan.status during TypeScript schema validation checks across the repository modules.',
    polarity: 'positive',
    conditions: [],
  });
  const nearLesson = makeCand({
    kind: 'LESSON',
    key: undefined,
    value: undefined,
    text: 'Always use plan.state field instead of plan.status during TypeScript schema validation checks across the repository modules strictly.',
    polarity: 'positive',
    conditions: [],
  });
  assert.ok(jaccardSimilarity(existingLesson.text, nearLesson.text) >= 0.85);
  const relNear = classifyCandidateRelation(nearLesson, [existingLesson]);
  assert.equal(relNear.kind, 'near-duplicate');
  assert.equal(relNear.targetID, 'mem_les_1');

  // L3: Opposite polarity with high lexical overlap -> contradiction-unproven (NEVER merged as near-duplicate!)
  const existingAllow = makeRecord({
    id: 'mem_pol_1',
    kind: 'CONSTRAINT',
    key: undefined,
    value: undefined,
    text: 'Direct commit and push to the main release branch is allowed now.',
    polarity: 'positive',
    conditions: [],
  });
  const oppositeDeny = makeCand({
    kind: 'CONSTRAINT',
    key: undefined,
    value: undefined,
    text: 'Direct commit and push to the main release branch is not allowed now.',
    polarity: 'negative',
    conditions: [],
  });
  const relOpp = classifyCandidateRelation(oppositeDeny, [existingAllow]);
  assert.equal(relOpp.kind, 'contradiction-unproven');
  assert.equal(relOpp.targetID, 'mem_pol_1');
});

test('F04: lifecycle enforces valid state transitions, bitemporal TTL expiry, victim retention scoring, and pinned/constraint eviction protection', () => {
  assert.equal(canTransitionStatus('ACTIVE', 'SUPERSEDED'), true);
  assert.equal(canTransitionStatus('ACTIVE', 'QUARANTINED'), true);
  assert.equal(canTransitionStatus('EXPIRED', 'ACTIVE'), false);

  const t0 = 1_700_000_000_000;
  const dayMs = 86_400_000;

  const obsOld = makeRecord({ id: 'mem_obs', kind: 'OBSERVATION', authority: 'AGENT_OBSERVATION', score: 55, createdAt: t0, updatedAt: t0, observedAt: t0, text: 'a'.repeat(500) });
  assert.equal(isRecordExpired(obsOld, t0 + 8 * dayMs, TAME_DEFAULTS), true, 'OBSERVATION expires after observationRetentionDays (7d)');

  const constraintOld = makeRecord({ id: 'mem_con', kind: 'CONSTRAINT', authority: 'USER_EXPLICIT', score: 97, pinned: false, createdAt: t0, updatedAt: t0, observedAt: t0, text: 'b'.repeat(500) });
  assert.equal(isRecordExpired(constraintOld, t0 + 365 * dayMs, TAME_DEFAULTS), false, 'valid USER_EXPLICIT CONSTRAINT does not expire by age alone');

  const validUntilExpired = makeRecord({ id: 'mem_vu', kind: 'DECISION', validUntil: t0 + 1000, createdAt: t0, updatedAt: t0, observedAt: t0, text: 'c'.repeat(500) });
  assert.equal(isRecordExpired(validUntilExpired, t0 + 2000, TAME_DEFAULTS), true, 'validUntil in past expires record');

  const pinnedLesson = makeRecord({ id: 'mem_pin', kind: 'LESSON', authority: 'VERIFIED_ARTIFACT', pinned: true, score: 80, createdAt: t0, updatedAt: t0, observedAt: t0, text: 'p'.repeat(1000) });
  const normalLesson = makeRecord({ id: 'mem_norm', kind: 'LESSON', authority: 'AGENT_OBSERVATION', evidenceLevel: 'CORROBORATED', pinned: false, score: 75, createdAt: t0, updatedAt: t0, observedAt: t0, text: 'n'.repeat(1000) });

  assert.ok(computeVictimRetentionScore(constraintOld, t0 + dayMs) > computeVictimRetentionScore(obsOld, t0 + dayMs));

  // Eviction picks obsOld & normalLesson first, NEVER evicts pinnedLesson or protected constraintOld!
  const plan = selectEvictionVictims([constraintOld, pinnedLesson, normalLesson, obsOld], 1200, t0 + 2 * dayMs, TAME_DEFAULTS);
  assert.equal(plan.sufficient, true);
  assert.ok(plan.victims.includes('mem_obs'));
  assert.ok(plan.victims.includes('mem_norm'));
  assert.ok(!plan.victims.includes('mem_pin'), 'pinned record must NEVER be auto-evicted');
  assert.ok(!plan.victims.includes('mem_con'), 'active protected user constraint must NEVER be auto-evicted');

  // If only protected records remain, eviction reports sufficient=false so admission returns DEFER_BUDGET
  const protectedOnly = selectEvictionVictims([constraintOld, pinnedLesson], 500, t0 + 2 * dayMs, TAME_DEFAULTS);
  assert.equal(protectedOnly.sufficient, false);
  assert.equal(protectedOnly.victims.length, 0);
});

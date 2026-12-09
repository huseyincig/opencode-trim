/**
 * Pure, deterministic Memory Admission Engine.
 * Formula: S = clamp(T + E + U + N + D + X - P, 0, 100).
 * No wall-clock or global DB state is read here so decisions replay deterministically.
 */
import {
  TAME_POLICY_VERSION,
  type AdmissionDecision,
  type ExtractedCandidate,
  type MemoryKind,
  type ScoreBreakdown,
  type TameOptions,
} from './types.ts';
import {
  hasMinimumEvidenceForKind,
  isProtectedUserConstraint,
  validateCandidateGate,
} from './evidence.ts';

export interface ScoringContext {
  readonly isExactDuplicate?: boolean;
  readonly isTypedChange?: boolean;
  readonly isNearLexicalMatch?: boolean;
  readonly verifiedUseCount?: number;
}

export interface AdmissionFacts {
  readonly expectedNamespace: string;
  readonly exactMatchID?: string;
  readonly relationKind:
    | 'none'
    | 'same-typed-value'
    | 'authorized-typed-replacement'
    | 'contradiction-unproven'
    | 'near-duplicate'
    | 'stale-older-event';
  readonly relationTargetID?: string;
  readonly canReserveBudget: boolean;
  readonly maxRecordBytes?: number;
}

const TYPE_WEIGHTS: Record<MemoryKind, number> = {
  CONSTRAINT: 25,
  DECISION: 23,
  PREFERENCE: 21,
  ARCHITECTURE: 21,
  LESSON: 20,
  FAILURE: 17,
  VERIFICATION: 15,
  REFERENCE: 12,
  WORKING_STATE: 8,
  OBSERVATION: 3,
};

function authorityEvidenceScore(c: ExtractedCandidate): number {
  let base = 0;
  switch (c.authority) {
    case 'USER_EXPLICIT': base = 22; break;
    case 'HOST_POLICY': base = 22; break;
    case 'VERIFIED_ARTIFACT': base = 22; break;
    case 'AGENT_PROPOSAL': base = 8; break;
    case 'AGENT_OBSERVATION': base = 6; break;
    case 'UNTRUSTED_EXTERNAL': base = 0; break;
  }
  switch (c.evidenceLevel) {
    case 'DIRECT': base += 3; break;
    case 'CORROBORATED': base += 2; break;
    case 'REPORTED': base -= 2; break;
    case 'UNKNOWN': base -= 6; break;
  }
  // Genuinely artifact-corroborated lessons/architecture (never anchor-only text) earn corroborated evidence credit.
  if ((c.kind === 'LESSON' || c.kind === 'ARCHITECTURE') && c.authority === 'AGENT_OBSERVATION' && c.evidenceLevel === 'CORROBORATED') {
    base = Math.max(base, 21);
  }
  return Math.max(0, Math.min(25, base));
}

function utilityProxyScore(c: ExtractedCandidate, ctx: ScoringContext): number {
  // Four deterministic 0..5 sub-factors: reusability, error-prevention, decision-impact, accessibility.
  let reusability = 0;
  if (c.scope === 'project' || c.scope === 'worktree') reusability = 5;
  else if (c.scope === 'task') reusability = 3;
  else reusability = 2;

  let errorPrevention = 0;
  if (c.kind === 'CONSTRAINT' || c.kind === 'LESSON' || c.kind === 'FAILURE') errorPrevention = 5;
  else if (c.kind === 'VERIFICATION' || c.kind === 'ARCHITECTURE') errorPrevention = 4;
  else if (c.kind === 'DECISION') errorPrevention = 3;
  else errorPrevention = 1;

  let decisionImpact = 0;
  if (c.kind === 'CONSTRAINT' || c.kind === 'DECISION' || c.kind === 'ARCHITECTURE') decisionImpact = 5;
  else if (c.kind === 'PREFERENCE' || c.kind === 'LESSON') decisionImpact = 4;
  else if (c.kind === 'VERIFICATION' || c.kind === 'FAILURE') decisionImpact = 3;
  else decisionImpact = 1;

  const len = c.text.length;
  let accessibility = 0;
  if (len >= 16 && len <= 400 && c.evidenceRefs.length > 0 && !c.refOnly) accessibility = 5;
  else if (len <= 1024 && c.evidenceRefs.length > 0) accessibility = 3;
  else accessibility = 1;

  const useBonus = typeof ctx.verifiedUseCount === 'number' && ctx.verifiedUseCount > 0 ? Math.min(2, ctx.verifiedUseCount) : 0;
  return Math.max(0, Math.min(20, reusability + errorPrevention + decisionImpact + accessibility + useBonus));
}

function noveltyScore(ctx: ScoringContext): number {
  if (ctx.isExactDuplicate) return 0;
  if (ctx.isTypedChange) return 15;
  if (ctx.isNearLexicalMatch) return 6;
  return 13;
}

function durabilityScore(c: ExtractedCandidate): number {
  if (c.kind === 'WORKING_STATE') return 1;
  if (c.kind === 'VERIFICATION') return 3;
  if (c.kind === 'OBSERVATION') return 2;
  if (c.scope === 'project' || c.scope === 'worktree') {
    return c.kind === 'DECISION' || c.kind === 'ARCHITECTURE' || c.kind === 'PREFERENCE' ? 9 : 8;
  }
  if (c.scope === 'task') return 6;
  return 4;
}

function specificityScore(c: ExtractedCandidate): number {
  let s = 0;
  if (c.key) s += 2;
  if (c.entities.length > 0) s += 2;
  if (c.conditions.length > 0 || c.sourceRevision) s += 1;
  return Math.min(5, s);
}

function penaltyScore(c: ExtractedCandidate): number {
  let p = 0;
  if (c.kind === 'WORKING_STATE') p += 12;
  if (c.parserReasons.includes('ASSISTANT_UNVERIFIED_APPROVAL_CLAIM')) p += 16;
  if (c.refOnly) p += 8;
  if (c.text.length > 1200) p += 6;
  if (c.evidenceLevel === 'REPORTED' && c.authority === 'AGENT_OBSERVATION') p += 6;
  if (c.evidenceLevel === 'UNKNOWN') p += 12;
  return Math.min(40, p);
}

export function scoreDeterministically(candidate: ExtractedCandidate, ctx: ScoringContext = {}): ScoreBreakdown {
  const type = TYPE_WEIGHTS[candidate.kind] ?? 3;
  const evidence = authorityEvidenceScore(candidate);
  const utility = utilityProxyScore(candidate, ctx);
  const novelty = noveltyScore(ctx);
  const durability = durabilityScore(candidate);
  const specificity = specificityScore(candidate);
  const penalty = penaltyScore(candidate);
  const total = Math.max(0, Math.min(100, type + evidence + utility + novelty + durability + specificity - penalty));
  return { type, evidence, utility, novelty, durability, specificity, penalty, total };
}

function resolveEarlyRelation(facts: AdmissionFacts): AdmissionDecision | undefined {
  if (facts.exactMatchID) {
    return {
      action: 'LINK_DUPLICATE',
      score: 100,
      targetRecordID: facts.exactMatchID,
      reasonCodes: ['EXACT_DUPLICATE_LINK'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  if (facts.relationKind === 'stale-older-event') {
    return {
      action: 'REJECT',
      score: 0,
      ...(facts.relationTargetID ? { targetRecordID: facts.relationTargetID } : {}),
      reasonCodes: ['STALE_OLDER_EVENT'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  if (facts.relationKind === 'same-typed-value' && facts.relationTargetID) {
    return {
      action: 'LINK_DUPLICATE',
      score: 100,
      targetRecordID: facts.relationTargetID,
      reasonCodes: ['TYPED_SAME_VALUE_LINK'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  return undefined;
}

function canRaiseConflict(candidate: ExtractedCandidate): boolean {
  // Proposals, untrusted tool outputs, unknown sources, and fake approval claims
  // must NEVER poison verified ACTIVE records with MARK_CONFLICT.
  return (
    !candidate.isProposal &&
    candidate.authority !== 'UNTRUSTED_EXTERNAL' &&
    candidate.evidenceLevel !== 'UNKNOWN' &&
    !candidate.parserReasons.includes('ASSISTANT_UNVERIFIED_APPROVAL_CLAIM')
  );
}

function effectiveAcceptThreshold(
  candidate: ExtractedCandidate,
  policy: Pick<TameOptions, 'acceptThreshold' | 'holdThreshold'>,
): number {
  // Verified tool snapshots (VERIFICATION/FAILURE with DIRECT VERIFIED_ARTIFACT evidence)
  // use a dedicated kind acceptance threshold (68) so low snapshot durability does not hide test proofs.
  const verifiedSnapshot =
    (candidate.kind === 'VERIFICATION' || candidate.kind === 'FAILURE') &&
    candidate.authority === 'VERIFIED_ARTIFACT' &&
    candidate.evidenceLevel === 'DIRECT';
  return verifiedSnapshot ? Math.min(policy.acceptThreshold, 68) : policy.acceptThreshold;
}

function resolveScoredDecision(
  candidate: ExtractedCandidate,
  facts: AdmissionFacts,
  policy: Pick<TameOptions, 'acceptThreshold' | 'holdThreshold'>,
  breakdown: ScoreBreakdown,
): AdmissionDecision {
  if (candidate.isShortApproval) {
    return {
      action: 'HOLD_CANDIDATE',
      score: breakdown.total,
      breakdown,
      reasonCodes: ['UNCORRELATED_SHORT_APPROVAL'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  if (facts.relationKind === 'contradiction-unproven' && canRaiseConflict(candidate)) {
    return {
      action: 'MARK_CONFLICT',
      score: breakdown.total,
      breakdown,
      ...(facts.relationTargetID ? { targetRecordID: facts.relationTargetID } : {}),
      reasonCodes: ['UNPROVEN_CONTRADICTION'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  if (!hasMinimumEvidenceForKind(candidate)) {
    const action = breakdown.total >= policy.holdThreshold && candidate.isProposal ? 'HOLD_CANDIDATE' : 'REJECT';
    return {
      action,
      score: breakdown.total,
      breakdown,
      reasonCodes: ['INSUFFICIENT_AUTHORITY_OR_EVIDENCE'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  // Truncated oversized units (refOnly) must never silently enter ACTIVE with missing trailing conditions.
  if (candidate.refOnly) {
    return {
      action: 'HOLD_CANDIDATE',
      score: breakdown.total,
      breakdown,
      reasonCodes: ['REF_ONLY_TRUNCATED_HOLD'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  const protectedConstraint = isProtectedUserConstraint(candidate);

  if (facts.relationKind === 'near-duplicate' && !protectedConstraint) {
    return {
      action: 'HOLD_CANDIDATE',
      score: breakdown.total,
      breakdown,
      ...(facts.relationTargetID ? { targetRecordID: facts.relationTargetID } : {}),
      reasonCodes: ['NEAR_DUPLICATE_HOLD'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  const acceptThreshold = effectiveAcceptThreshold(candidate, policy);

  if (!protectedConstraint && breakdown.total < policy.holdThreshold) {
    return {
      action: 'REJECT',
      score: breakdown.total,
      breakdown,
      reasonCodes: ['BELOW_HOLD_THRESHOLD'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  if (!protectedConstraint && breakdown.total < acceptThreshold) {
    return {
      action: 'HOLD_CANDIDATE',
      score: breakdown.total,
      breakdown,
      reasonCodes: ['CANDIDATE_BAND_HOLD'],
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  if (!facts.canReserveBudget) {
    return {
      action: 'DEFER_BUDGET',
      score: breakdown.total,
      breakdown,
      reasonCodes: ['ACTIVE_BUDGET_EXHAUSTED'],
      policyVersion: TAME_POLICY_VERSION,
      ...(protectedConstraint ? { protectedConstraint: true } : {}),
    };
  }

  if (facts.relationKind === 'authorized-typed-replacement' && facts.relationTargetID) {
    return {
      action: 'SUPERSEDE_TYPED',
      score: breakdown.total,
      breakdown,
      targetRecordID: facts.relationTargetID,
      reasonCodes: ['AUTHORIZED_TYPED_SUPERSESSION', ...candidate.parserReasons],
      policyVersion: TAME_POLICY_VERSION,
      ...(protectedConstraint ? { protectedConstraint: true } : {}),
    };
  }

  return {
    action: 'ACCEPT_ACTIVE',
    score: breakdown.total,
    breakdown,
    reasonCodes: [
      ...(protectedConstraint ? ['PROTECTED_USER_CONSTRAINT'] : ['ADMITTED_ACTIVE']),
      ...candidate.parserReasons,
    ],
    policyVersion: TAME_POLICY_VERSION,
    ...(protectedConstraint ? { protectedConstraint: true } : {}),
  };
}

export function decideAdmission(
  candidate: ExtractedCandidate,
  facts: AdmissionFacts,
  policy: Pick<TameOptions, 'acceptThreshold' | 'holdThreshold'>,
): AdmissionDecision {
  const gate = validateCandidateGate(candidate, {
    expectedNamespace: facts.expectedNamespace,
    maxRecordBytes: facts.maxRecordBytes,
  });
  if (!gate.ok) {
    return {
      action: 'REJECT',
      score: 0,
      reasonCodes: gate.reasonCodes,
      policyVersion: TAME_POLICY_VERSION,
    };
  }

  const early = resolveEarlyRelation(facts);
  if (early) return early;

  const breakdown = scoreDeterministically(candidate, {
    isExactDuplicate: false,
    isTypedChange: facts.relationKind === 'authorized-typed-replacement' || Boolean(candidate.key),
    isNearLexicalMatch: facts.relationKind === 'near-duplicate',
  });

  return resolveScoredDecision(candidate, facts, policy, breakdown);
}

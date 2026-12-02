/**
 * Pure, deterministic Memory Admission Engine.
 * Formula: S = clamp(T + E + U + N + D + X - P, 0, 100).
 * No wall-clock or global DB state is read here so decisions replay deterministically.
 */
import { type AdmissionDecision, type ExtractedCandidate, type ScoreBreakdown, type TameOptions } from './types.ts';
export interface ScoringContext {
    readonly isExactDuplicate?: boolean;
    readonly isTypedChange?: boolean;
    readonly isNearLexicalMatch?: boolean;
    readonly verifiedUseCount?: number;
}
export interface AdmissionFacts {
    readonly expectedNamespace: string;
    readonly exactMatchID?: string;
    readonly relationKind: 'none' | 'same-typed-value' | 'authorized-typed-replacement' | 'contradiction-unproven' | 'near-duplicate' | 'stale-older-event';
    readonly relationTargetID?: string;
    readonly canReserveBudget: boolean;
    readonly maxRecordBytes?: number;
}
export declare function scoreDeterministically(candidate: ExtractedCandidate, ctx?: ScoringContext): ScoreBreakdown;
export declare function decideAdmission(candidate: ExtractedCandidate, facts: AdmissionFacts, policy: Pick<TameOptions, 'acceptThreshold' | 'holdThreshold'>): AdmissionDecision;

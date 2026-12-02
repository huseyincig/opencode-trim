import type { ExtractedCandidate } from './types.ts';
export interface GateContext {
    readonly expectedNamespace: string;
    readonly maxRecordBytes?: number;
}
export interface GateResult {
    readonly ok: boolean;
    readonly reasonCodes: readonly string[];
}
export declare function containsSecretOrSensitive(text: string): boolean;
export declare function validateCandidateGate(candidate: ExtractedCandidate, ctx: GateContext): GateResult;
/**
 * Authority and evidence minimum requirements per MemoryKind.
 */
export declare function hasMinimumEvidenceForKind(candidate: ExtractedCandidate): boolean;
export declare function isProtectedUserConstraint(candidate: ExtractedCandidate): boolean;
export interface ApprovalCorrelationResult {
    readonly ok: boolean;
    readonly reason: 'APPROVED_SINGLE_PROPOSAL' | 'NO_OPEN_PROPOSAL' | 'AMBIGUOUS_MULTIPLE_PROPOSALS' | 'PROPOSAL_EXPIRED' | 'UNSAFE_PROPOSAL';
    readonly promoted?: ExtractedCandidate;
}
export declare function correlateShortApproval(approval: ExtractedCandidate, openProposals: readonly ExtractedCandidate[]): ApprovalCorrelationResult;

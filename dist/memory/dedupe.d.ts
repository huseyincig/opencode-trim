import type { ExtractedCandidate, MemoryRecord, Polarity } from './types.ts';
export declare function normalizeTypedKey(key: unknown): string | undefined;
export declare function canonicalPayload(input: {
    namespace: string;
    scope: string;
    scopeID: string;
    kind: string;
    text: string;
    polarity: Polarity;
    conditions: readonly string[];
    key?: string;
    value?: string;
}): string;
export declare function computeContentHash(input: {
    namespace: string;
    scope: string;
    scopeID: string;
    kind: string;
    text: string;
    polarity: Polarity;
    conditions: readonly string[];
    key?: string;
    value?: string;
}): string;
export declare function tokenizeForSimilarity(text: string): string[];
export declare function jaccardSimilarity(a: string, b: string): number;
export interface RelationResult {
    readonly kind: 'none' | 'exact-duplicate' | 'same-typed-value' | 'authorized-typed-replacement' | 'contradiction-unproven' | 'near-duplicate';
    readonly targetID?: string;
    readonly similarity?: number;
}
export declare function classifyCandidateRelation(candidate: ExtractedCandidate, existingRecords: readonly MemoryRecord[], opts?: {
    nearThreshold?: number;
    disableNearDedup?: boolean;
}): RelationResult;

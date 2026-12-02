/**
 * Bitemporal lifecycle transitions, retention expiry, victim retention scoring,
 * and protected-constraint-safe budget eviction.
 */
import type { EvidenceLevel, MemoryRecord, MemoryStatus, TameOptions } from './types.ts';
export type ExtendedStatus = MemoryStatus | 'CANDIDATE' | 'DELETED';
export declare function canTransitionStatus(from: ExtendedStatus, to: ExtendedStatus): boolean;
export declare function estimateRecordLogicalBytes(record: Pick<MemoryRecord, 'text' | 'key' | 'value'>): number;
export declare function isProtectedFromAutoEviction(record: MemoryRecord): boolean;
export declare function isRecordExpired(record: MemoryRecord, now: number, opts: Pick<TameOptions, 'observationRetentionDays' | 'lessonRetentionDays'>): boolean;
/**
 * Victim retention score (higher = keep longer):
 *   0.45 * admissionNorm + 0.20 * evidenceNorm + 0.15 * validityNorm + 0.10 * verifiedUseNorm + 0.10 * recencyNorm
 */
export declare function computeVictimRetentionScore(record: MemoryRecord, now: number): number;
export interface EvictionPlan {
    readonly victims: readonly string[];
    readonly reclaimedBytes: number;
    readonly sufficient: boolean;
}
export interface IncomingRetentionHint {
    readonly score: number;
    readonly evidenceLevel: EvidenceLevel;
    readonly protected?: boolean;
}
/**
 * Select records for budget reclamation in strict safety order:
 *   expired -> superseded -> low-value observations -> lowest retention score.
 * Never evicts pinned records or active USER_EXPLICIT constraints.
 * When `incoming` is supplied and unprotected, never evicts a non-expired active
 * incumbent whose retention score strictly exceeds the newcomer's retention score.
 */
export declare function selectEvictionVictims(records: readonly MemoryRecord[], neededBytes: number, now: number, opts: Pick<TameOptions, 'observationRetentionDays' | 'lessonRetentionDays'>, incoming?: IncomingRetentionHint): EvictionPlan;

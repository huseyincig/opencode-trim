import type { DatabaseSync } from 'node:sqlite';
import { type AdmissionDecision, type MemoryKind, type MemoryRecord, type TameOptions } from './types.ts';
export declare const DAY_MS = 86400000;
export interface TameIngestOptions {
    readonly sequence?: string;
    readonly streamKind?: string;
    readonly now?: number;
    readonly disableNearDedup?: boolean;
    readonly dryRun?: boolean;
}
export interface TameIngestResult {
    readonly decision: AdmissionDecision;
    readonly recordID?: string;
    readonly duplicateReceipt: boolean;
    readonly evictedCount: number;
}
export interface TameFtsMatch {
    readonly record: MemoryRecord;
    readonly bm25: number;
}
export interface TameCursorState {
    readonly lastSequence: string | null;
    readonly lastEventID: string | null;
    readonly updatedAt: number;
}
export declare function makeRecordId(): string;
export declare function compileSafeFtsQuery(raw: string): string;
export declare function defaultValidUntil(kind: MemoryKind, now: number, options: TameOptions): number | null;
export declare function rowToRecord(row: any): MemoryRecord;
export declare function initTameSchema(db: DatabaseSync): void;

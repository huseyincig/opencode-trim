/**
 * Additive, transactional SQLite + FTS5 store for TAME.
 * Shares the single DatabaseSync handle owned by src/memory-store.ts without touching
 * existing compaction history, Vault, prune_decisions, or session_stats tables.
 */
import type { DatabaseSync } from 'node:sqlite';
import { type EvidenceRef, type ExtractedCandidate, type MemoryRecord, type TameOptions } from './types.ts';
import { compileSafeFtsQuery, type TameCursorState, type TameFtsMatch, type TameIngestOptions, type TameIngestResult } from './schema.ts';
export { compileSafeFtsQuery };
export type { TameIngestOptions, TameIngestResult, TameFtsMatch, TameCursorState };
export declare function openTameStore(db: DatabaseSync, options: TameOptions): {
    ingestCandidate(rawCandidate: ExtractedCandidate, ingestOpts?: TameIngestOptions): TameIngestResult;
    getById: (namespace: string, id: string) => MemoryRecord | null;
    getEvidence: (namespace: string, memoryID: string) => EvidenceRef[];
    searchFts: (namespace: string, query: string, opts?: {
        limit?: number;
        kind?: import("./types.ts").MemoryKind;
        sessionID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        now?: number;
    }) => TameFtsMatch[];
    listRecent: (namespace: string, opts?: {
        limit?: number;
        kind?: import("./types.ts").MemoryKind;
        sessionID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        now?: number;
    }) => MemoryRecord[];
    recordAccess: (namespace: string, id: string, now?: number) => void;
    getCursor: (namespace: string, sessionID: string, streamKind?: string) => TameCursorState | null;
    hardDeleteRecord(namespace: string, id: string, now?: number): boolean;
    onSessionDeleted(namespace: string, sessionID: string): void;
    runMaintenance(namespace: string, now?: number): {
        expiredRecords: number;
        expiredCandidates: number;
    };
    close(): void;
    stats: (namespace: string) => {
        active: number;
        candidates: number;
        conflicts: number;
        sourceUnavailable: number;
        logicalBytes: number;
    };
};

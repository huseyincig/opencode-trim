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
export declare function openTameStore(db: DatabaseSync, options: TameOptions, trustedNamespace?: string): {
    /**
     * Atomic envelope-level ingestion (T08): all candidates, event-level receipt (including NO_CANDIDATE),
     * and monotonic BigInt cursor advance execute in ONE BEGIN IMMEDIATE transaction.
     * Any DB exception or DEFER_BUDGET rolls back the entire envelope without advancing the cursor.
     */
    ingestEnvelope(input: {
        namespace?: string;
        sessionID: string;
        eventKey: string;
        eventID?: string;
        sequence?: string;
        streamKind?: string;
        candidates: readonly ExtractedCandidate[];
        now?: number;
        dryRun?: boolean;
        disableNearDedup?: boolean;
    }): {
        status: "committed" | "deferred" | "duplicate" | "closed";
        committed: boolean;
        results: TameIngestResult[];
        duplicateReceipt: boolean;
        deferred: boolean;
        evictedCount: number;
    };
    ingestCandidate(rawCandidate: ExtractedCandidate, ingestOpts?: TameIngestOptions): TameIngestResult;
    getById: (namespace: string, id: string, caller?: import("./types.ts").CallerScope, now?: number) => MemoryRecord | null;
    getEvidence: (namespace: string, memoryID: string) => EvidenceRef[];
    searchFts: (namespace: string, query: string, opts?: {
        limit?: number;
        kind?: import("./types.ts").MemoryKind;
        sessionID?: string;
        callerSessionID?: string;
        callerWorktreeID?: string;
        callerTaskID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        days?: number;
        now?: number;
    }) => TameFtsMatch[];
    listRecent: (namespace: string, opts?: {
        limit?: number;
        kind?: import("./types.ts").MemoryKind;
        sessionID?: string;
        callerSessionID?: string;
        callerWorktreeID?: string;
        callerTaskID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        days?: number;
        now?: number;
    }) => MemoryRecord[];
    recordAccess: (namespace: string, id: string, now?: number) => void;
    recordAccessBatch: (namespace: string, ids: readonly string[], now?: number, onError?: (err: unknown) => void) => boolean;
    getCursor: (namespace: string, sessionID: string, streamKind?: string) => TameCursorState | null;
    hardDeleteRecord(namespace: string, id: string, now?: number): boolean;
    onSessionDeleted(namespace: string, sessionID: string): void;
    /**
     * K02: Atomic cross-namespace session move-out lifecycle.
     * Removes session/task-scoped records from the old namespace WITHOUT inserting privacy tombstones,
     * marks moved-session evidence unavailable, re-evaluates multi-evidence project records, and clears volatile cursor/candidates.
     */
    onSessionMovedOut(namespace: string, sessionID: string): void;
    onSessionReverted(namespace: string, sessionID: string, revertToMessageID?: string, _now?: number): void;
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

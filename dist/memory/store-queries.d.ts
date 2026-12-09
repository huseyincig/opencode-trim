/**
 * Read-only query helpers (FTS5 search, recent listing, evidence lookup, stats) for TAME.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { CallerScope, EvidenceRef, MemoryKind, MemoryRecord } from './types.ts';
import { type TameCursorState, type TameFtsMatch } from './schema.ts';
/**
 * Canonical caller-scope authorization check shared across searchFts, listRecent,
 * getById (when caller supplied), and expandMemoryRecord.
 */
export declare function authorizeRecordRead(caller: CallerScope, record: MemoryRecord, now?: number): boolean;
export declare function createTameQueries(db: DatabaseSync, isClosed: () => boolean): {
    getById(namespace: string, id: string, caller?: CallerScope, now?: number): MemoryRecord | null;
    getEvidence(namespace: string, memoryID: string): EvidenceRef[];
    searchFts(namespace: string, query: string, opts?: {
        limit?: number;
        kind?: MemoryKind;
        sessionID?: string;
        callerSessionID?: string;
        callerWorktreeID?: string;
        callerTaskID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        days?: number;
        now?: number;
    }): TameFtsMatch[];
    listRecent(namespace: string, opts?: {
        limit?: number;
        kind?: MemoryKind;
        sessionID?: string;
        callerSessionID?: string;
        callerWorktreeID?: string;
        callerTaskID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        days?: number;
        now?: number;
    }): MemoryRecord[];
    recordAccess(namespace: string, id: string, now?: number): void;
    recordAccessBatch(namespace: string, ids: readonly string[], now?: number, onError?: (err: unknown) => void): boolean;
    getCursor(namespace: string, sessionID: string, streamKind?: string): TameCursorState | null;
    stats(namespace: string): {
        active: number;
        candidates: number;
        conflicts: number;
        sourceUnavailable: number;
        logicalBytes: number;
    };
};

/**
 * Read-only query helpers (FTS5 search, recent listing, evidence lookup, stats) for TAME.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { EvidenceRef, MemoryKind, MemoryRecord } from './types.ts';
import { type TameCursorState, type TameFtsMatch } from './schema.ts';
export declare function createTameQueries(db: DatabaseSync, isClosed: () => boolean): {
    getById(namespace: string, id: string): MemoryRecord | null;
    getEvidence(namespace: string, memoryID: string): EvidenceRef[];
    searchFts(namespace: string, query: string, opts?: {
        limit?: number;
        kind?: MemoryKind;
        sessionID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        now?: number;
    }): TameFtsMatch[];
    listRecent(namespace: string, opts?: {
        limit?: number;
        kind?: MemoryKind;
        sessionID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        now?: number;
    }): MemoryRecord[];
    recordAccess(namespace: string, id: string, now?: number): void;
    getCursor(namespace: string, sessionID: string, streamKind?: string): TameCursorState | null;
    stats(namespace: string): {
        active: number;
        candidates: number;
        conflicts: number;
        sourceUnavailable: number;
        logicalBytes: number;
    };
};

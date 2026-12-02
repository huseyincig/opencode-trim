import type { DatabaseSync } from 'node:sqlite';
import { type StoreContext } from './util.ts';
export declare function createSessionStateRepo(db: DatabaseSync, ctx: StoreContext): {
    /** Read-only project + optional session summary/vault aggregates for TUI sidebar hydration. */
    sidebarStats(statsProject: unknown, sessionID?: unknown, now?: number): {
        summaries: number;
        lastSummaryAt: number | null;
        vaultRefs: number;
        vaultChars: number;
        sessionCompactions: number | null;
        sessionAutoCompactions: number | null;
        sessionManualCompactions: number | null;
        sessionCompactionReducedTokens: number | null;
        sessionLastCompactionAt: number | null;
        sessionLastCompactionReason: string | null;
        sessionFirstAt: number | null;
        sessionVaultRefs: number | null;
        sessionVaultChars: number | null;
        sessionSavedChars: number | null;
        sessionShellSavedChars: number | null;
        sessionFilterSavedChars: number | null;
        sessionPruneSavedChars: number | null;
        sessionPruneDrops: number | null;
        sessionLastSystemChars: number | null;
    };
    addSessionToolSaved(statsProject: unknown, sessionId: unknown, kind: unknown, chars: unknown, now?: number): void;
    updateSessionPruneActive(statsProject: unknown, sessionId: unknown, chars: unknown, drops: unknown, now?: number): void;
    updateSessionSystemChars(statsProject: unknown, sessionId: unknown, systemChars: unknown, now?: number): void;
    bankSessionCompactionPrune(statsProject: unknown, sessionId: unknown, now?: number): void;
    loadPruneDecisions(dropProject: unknown, sessionId: unknown, limit?: number, now?: number): string[];
    savePruneDecisions(dropProject: unknown, sessionId: unknown, ids: Iterable<string>, now?: number): number;
    clearPruneDecisions(dropProject: unknown, sessionId: unknown): void;
    pruneSessionState(cutoff: number, project: string): void;
};

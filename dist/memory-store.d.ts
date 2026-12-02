import { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from './redact.ts';
import { MAX_TEXT_CHARS, SCAN_BATCH, SCAN_MAX_CHARS, SCAN_MAX_ROWS } from './store/util.ts';
import { buildMatchQuery } from './store/history.ts';
import { VAULT_REF_PATTERN, type VaultCompleteness, type VaultListResult, type VaultLookupResult, type VaultRefSummary, type VaultSearchMatch, type VaultSearchResult } from './store/vault.ts';
export { redactSecrets, VAULT_REF_PATTERN, MAX_TEXT_CHARS, SCAN_BATCH, SCAN_MAX_ROWS, SCAN_MAX_CHARS, buildMatchQuery, };
export type { VaultCompleteness, VaultLookupResult, VaultRefSummary, VaultSearchMatch, VaultSearchResult, VaultListResult, };
export declare function openMemoryStore({ dbPath, retentionDays, maxResults, maxSnippetChars, maxVaultRows, project, }?: {
    dbPath?: string;
    retentionDays?: number;
    maxResults?: number;
    maxSnippetChars?: number;
    maxVaultRows?: number;
    project?: string;
}): {
    archive: (record: any) => {
        inserted: boolean;
    };
    updateContextAfter: (project: unknown, eventId: unknown, tokens: unknown) => {
        updated: boolean;
    };
    search: ({ project, query, scope, recent, section, sessionID, days, limit, maxSnippetChars: snip, fullSection, now }?: {
        project?: string;
        query?: string;
        scope?: "project" | "all";
        recent?: boolean;
        section?: string | null;
        sessionID?: string | null;
        days?: number | null;
        limit?: number;
        maxSnippetChars?: number;
        fullSection?: boolean;
        now?: number;
    }) => any[];
    recentWork: ({ project: targetProject, limit, maxChars, now }?: {
        project?: string;
        limit?: number;
        maxChars?: number;
        now?: number;
    }) => string | null;
    stats: (statsProject: unknown, now?: number) => {
        summaries: number;
        lastSummaryAt: number | null;
    };
    sidebarStats: (statsProject: unknown, sessionID?: unknown, now?: number) => {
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
    addSessionToolSaved: (statsProject: unknown, sessionId: unknown, kind: unknown, chars: unknown, now?: number) => void;
    updateSessionPruneActive: (statsProject: unknown, sessionId: unknown, chars: unknown, drops: unknown, now?: number) => void;
    updateSessionSystemChars: (statsProject: unknown, sessionId: unknown, systemChars: unknown, now?: number) => void;
    bankSessionCompactionPrune: (statsProject: unknown, sessionId: unknown, now?: number) => void;
    prune(pruneProject: unknown, now?: number): {
        deleted: number;
    };
    saveVault: (record: any) => {
        saved: boolean;
        ref_id: any;
        line_count: number;
        truncated: boolean;
        completeness: VaultCompleteness;
    };
    hasVault: (vaultProject: unknown, refId: unknown, now?: number) => boolean;
    listVault: ({ project: vaultProject, tool, target, limit, now }?: {
        project?: string;
        tool?: string | null;
        target?: string | null;
        limit?: number;
        now?: number;
    }) => VaultListResult;
    searchVault: ({ project: vaultProject, grep, regex, caseSensitive, tool, target, limit, maxChars, now }?: {
        project?: string;
        grep?: string;
        regex?: boolean;
        caseSensitive?: boolean;
        tool?: string | null;
        target?: string | null;
        limit?: number;
        maxChars?: number;
        now?: number;
    }) => VaultSearchResult;
    getVault: ({ project: vaultProject, ref_id: refId, startLine, endLine, grep, regex, caseSensitive, maxChars, now }?: {
        project?: string;
        ref_id?: string;
        startLine?: number;
        endLine?: number;
        grep?: string;
        regex?: boolean;
        caseSensitive?: boolean;
        maxChars?: number;
        now?: number;
    }) => VaultLookupResult;
    loadPruneDecisions: (dropProject: unknown, sessionId: unknown, limit?: number, now?: number) => string[];
    savePruneDecisions: (dropProject: unknown, sessionId: unknown, ids: Iterable<string>, now?: number) => number;
    clearPruneDecisions: (dropProject: unknown, sessionId: unknown) => void;
    getDatabase(): DatabaseSync | null;
    close(): void;
};

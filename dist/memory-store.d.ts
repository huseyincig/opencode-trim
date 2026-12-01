import { redactSecrets } from './redact.ts';
export { redactSecrets };
export declare const VAULT_REF_PATTERN: RegExp;
export type VaultCompleteness = 'raw-observed' | 'redacted-original' | 'compressed' | 'partial-retention';
export interface VaultLookupResult {
    found: boolean;
    id: string;
    reason?: 'invalid_ref_format' | 'missing_or_expired';
    completeness?: VaultCompleteness;
    mode?: 'item' | 'list' | 'search';
    tool?: string | null;
    target?: string | null;
    totalLines?: number;
    matchedLines?: number;
    truncated?: boolean;
    totalVaultRows?: number;
    refs?: VaultRefSummary[];
    text: string;
}
export interface VaultRefSummary {
    id: string;
    session_id: string | null;
    tool: string | null;
    target: string | null;
    tokens: number;
    totalLines: number;
    created_at: number;
    date: string;
}
export interface VaultSearchMatch {
    id: string;
    tool: string | null;
    target: string | null;
    line: number;
    text: string;
}
export interface VaultSearchResult extends VaultLookupResult {
    mode: 'search';
    totalVaultRows: number;
    matchedRefs: number;
    matchedLines: number;
    matches: VaultSearchMatch[];
}
export interface VaultListResult extends VaultLookupResult {
    mode: 'list';
    totalVaultRows: number;
    refs: VaultRefSummary[];
}
export declare const MAX_TEXT_CHARS = 1000000;
/** Split a user query into quoted FTS5 phrase tokens; never passes raw operators. */
export declare function buildMatchQuery(query: unknown): string;
export declare const SCAN_BATCH = 100;
export declare const SCAN_MAX_ROWS = 1000;
export declare const SCAN_MAX_CHARS = 8000000;
export declare function openMemoryStore({ dbPath, retentionDays, maxResults, maxSnippetChars, maxVaultRows, project, }?: {
    dbPath?: string;
    retentionDays?: number;
    maxResults?: number;
    maxSnippetChars?: number;
    maxVaultRows?: number;
    project?: string;
}): {
    archive(record: any): {
        inserted: boolean;
    };
    updateContextAfter(project: unknown, eventId: unknown, tokens: unknown): {
        updated: boolean;
    };
    search({ project, query, scope, recent, section, sessionID, days, limit, maxSnippetChars: snip, fullSection, now }?: {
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
    }): any[];
    /**
     * Build a compact, deterministic <recent_work> summary block from the latest distinct archived
     * sessions for this project (within retention). Safe to freeze per session for prompt-cache stability.
     */
    recentWork({ project: targetProject, limit, maxChars, now }?: {
        project?: string;
        limit?: number;
        maxChars?: number;
        now?: number;
    }): string | null;
    /** Archived summaries for one project that are still inside retention; never reads other projects. */
    stats(statsProject: unknown, now?: number): {
        summaries: number;
        lastSummaryAt: number | null;
    };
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
    prune(pruneProject: unknown, now?: number): {
        deleted: number;
    };
    saveVault(record: any): {
        saved: boolean;
        ref_id: any;
        line_count: number;
        truncated: boolean;
        completeness: VaultCompleteness;
    };
    hasVault(vaultProject: unknown, refId: unknown, now?: number): boolean;
    listVault({ project: vaultProject, tool, target, limit, now }?: {
        project?: string;
        tool?: string | null;
        target?: string | null;
        limit?: number;
        now?: number;
    }): VaultListResult;
    searchVault({ project: vaultProject, grep, regex, caseSensitive, tool, target, limit, maxChars, now }?: {
        project?: string;
        grep?: string;
        regex?: boolean;
        caseSensitive?: boolean;
        tool?: string | null;
        target?: string | null;
        limit?: number;
        maxChars?: number;
        now?: number;
    }): VaultSearchResult;
    getVault({ project: vaultProject, ref_id: refId, startLine, endLine, grep, regex, caseSensitive, maxChars, now }?: {
        project?: string;
        ref_id?: string;
        startLine?: number;
        endLine?: number;
        grep?: string;
        regex?: boolean;
        caseSensitive?: boolean;
        maxChars?: number;
        now?: number;
    }): VaultLookupResult;
    loadPruneDecisions(dropProject: unknown, sessionId: unknown, limit?: number, now?: number): string[];
    savePruneDecisions(dropProject: unknown, sessionId: unknown, ids: Iterable<string>, now?: number): number;
    clearPruneDecisions(dropProject: unknown, sessionId: unknown): void;
    close(): void;
};

import type { DatabaseSync } from 'node:sqlite';
import { type StoreContext } from './util.ts';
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
export declare function createVaultRepo(db: DatabaseSync, ctx: StoreContext): {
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
    pruneVault(cutoff: number, project: string): void;
};

export interface CacheBreakEvenInput {
    savedChars: number;
    remainingChars: number;
    isColdCache: boolean;
    isCritical: boolean;
    minSavingsChars?: number;
    expectedTurns?: number;
    writeOverheadRatio?: number;
}
/**
 * Economic break-even check for warm prompt-cache invalidation.
 * Cold caches and critical pressure always pass; warm caches require savedChars to beat
 * both a floor (minSavingsChars) and the amortized rewrite penalty across expectedTurns.
 */
export declare function evaluateCacheBreakEven(input: CacheBreakEvenInput): {
    allow: boolean;
    reason: string;
};
export interface ReduceDirective {
    scope: 'older_tools' | 'target' | 'span';
    target?: string;
    tool?: string;
    keepRecent?: number;
    applyNow?: boolean;
    startIndex?: number;
    endIndex?: number;
    summary?: string;
}
export interface PruneResult {
    pruned: number;
    removedChars: number;
    removedResultChars?: number;
    replayedChars?: number;
    reason: 'pruned' | 'cache-deferred' | 'below-pressure' | 'no-safe-target' | 'disabled';
    plannedIds: string[];
    eligibleChars?: number;
    estimatedContextRatio?: number;
    consumedDirectives?: boolean;
    warmCacheDeferred?: boolean;
}
export interface PruneVaultAdapter {
    store: (refId: string, entry: any, sessionID?: string) => boolean;
    has: (refId: string) => boolean;
}
export declare const PRUNED = "[opencode-trim: old tool output omitted from model context]";
export declare const PRUNED_ERROR_INPUT = "[opencode-trim: oversized input of failed tool call omitted; error output preserved]";
export declare const PRUNED_REASONING = "[opencode-trim: historical reasoning trace omitted]";
export declare const PRUNED_SUPERSEDED_WRITE = "[opencode-trim: superseded write input omitted]";
export declare const PRUNED_OLD_INPUT = "[opencode-trim: aged tool input omitted]";
export declare const PRUNED_DELEGATION_BRIEF = "[opencode-trim: archived completed brief";
export declare const PRUNED_RESOLVED_ERROR = "[opencode-trim: resolved error output omitted \u2014 later rerun succeeded]";
export declare function recoverableNotice(refId: string, tool?: string, tokens?: number, lines?: number, opts?: {
    truncated?: boolean;
}): string;
export declare function liveDiskNotice(tool?: string, target?: string, tokens?: number, lines?: number): string;
export declare function expiredNotice(refId: string, tool?: string): string;
export declare function buildPreviewNotice(original: string, notice: string, previewLines?: number): string;

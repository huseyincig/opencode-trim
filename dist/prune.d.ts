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
export declare function scorePruningCandidate(savedChars: number, suffixChars: number): number;
/** Extract bounded active-task terms/paths from SessionWorkingState and the recent tail (zero-LLM, O(1) bounded). */
export declare function extractActiveTerms(messages: any[], tail: number, workingState?: any): Set<string>;
/**
 * Effective tool-result character budget for `dueToSize`.
 * When real/estimated model window pressure is unavailable, falls back to `options.pruneAfterToolChars`.
 * When the model's `usableTokens` and `ratio` are known, scales the size budget proportionally to the
 * active window so low-pressure sessions (e.g. 15%-40% of a 400k window) never bust warm prompt caches
 * over a tiny fixed 75k char ceiling.
 */
export declare function effectiveToolCharBudget(options: any, pressure: any): number;
/** Deterministic zero-LLM relevance score in [0, 1] measuring overlap with active task files/terms and working-set read frequency. */
export declare function scorePruningRelevance(entry: any, activeTerms: Set<string>, hotspot?: {
    readPathFreq?: Map<string, number>;
}): number;
/** Hard per-message / per-request content-part budgets. Over budget fails closed (no pruning). */
export declare const MAX_PARTS_PER_MESSAGE = 500;
export declare const MAX_PARTS_TOTAL = 50000;
/** Read an own plain data property; never invoke accessors or inherited getters. */
declare function data(o: any, k: string): any;
export { data as ownData };
declare function isArr(x: unknown): x is any[];
export { isArr as isPlainArray };
/**
 * Deterministic message key for OpenCode V2 Prompt.Message objects that may omit `msg.id`.
 * Never hashes mutable tool outputs, so the key stays invariant before and after pruning.
 */
export declare function stableMessageKey(msg: any): string;
/**
 * Extract concrete canonical file paths modified by a completed mutating shell command
 * (formatters, auto-fixers, git restore/checkout/rm, sed -i, rm/mv/cp/touch, or output redirects).
 * Pure syntactic, bounded, fail-closed: globs, variables, check-only flags, and staged-only ops yield [].
 */
export declare function extractShellWritePaths(command: unknown, baseDir?: string): string[];
/** True for tools that inspect live files/code on disk (should be re-read live, never vaulted as stale snapshots). */
export declare function isLiveDiskTool(name: unknown): boolean;
/** True for live-disk tools OR pure file/dir-reading shell commands (`sed -n`, `cat`, `head`, `tail`, `grep`, `rg`, `wc`, `ls`, `find`, `tree`, `nl`). */
export declare function isLiveDiskOutput(name: unknown, input?: any): boolean;
/** Shell commands whose output may carry instructions, secrets or patches: never pruned. */
export declare function protectedShell(cmd: unknown): boolean;
/** Default number of lines a read returns when no limit/endLine is given. */
export declare const READ_DEFAULT_LINES = 2000;
/** True when part, its nested holders (result/state/payload), or parent message carry strict ledger-verified mesh protection. */
export declare function isTrimMeshProtected(part: any, msg: any, sessionID?: string): boolean;
/** Called with an outgoing-only draft. plannedDrops contains stable per-session result keys. */
export declare function pruneContext(event: any, options: any, settings?: any): PruneResult;

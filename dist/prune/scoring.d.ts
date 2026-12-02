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
/** Token estimate for a model message without JSON.stringify (host messages can be cyclic). */
export declare function messageTokens(msg: any): number;

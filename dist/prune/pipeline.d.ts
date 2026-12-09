import { type PruneResult, type ReduceDirective } from './notices.ts';
export interface PruneSettings {
    baseDir?: string;
    pressure: any;
    workingState: any;
    reduceDirectives: ReduceDirective[];
    vault: any;
    warmCache: boolean;
    coldCache: boolean;
    normalizedRatio: number;
    force: boolean;
    critical: boolean;
    adaptiveForce: boolean;
    adaptiveCritical: boolean;
    effMinResultChars: number;
    effMinReasoningChars: number;
    effPreviewLines: number;
    agedDiffCutoff: number;
    plannedDrops: Set<string>;
    hydratedDrops: Set<string> | null;
    plannedPreview: Map<string, number> | null;
    plannedSpanSummaries: Map<string, string> | null;
    sizeBudget: number;
    newDrops: boolean;
    forceFlush: boolean;
    usableTokens: any;
}
export interface PruneState {
    event: any;
    options: any;
    cfg: PruneSettings;
    entries: any[];
    fileWrites: Array<{
        mi: number;
        pi: number;
        path: string;
        scope: string;
    }>;
    pairedReadOnly: Array<{
        spanKey: string;
        callMi: number;
        callPi: number;
        callPart: any;
        resMi: number;
        resPi: number;
        resPart: any;
        name: string;
        target: string;
    }>;
    resultEntries: any[];
    keep: Set<string>;
    tail: number;
    tokenTail: number;
    total: number;
    dueToSize: boolean;
    dueToPressure: boolean;
    superseded: any[];
    supersededIds: Set<string>;
    errorInputs: any[];
    supersededWrites: any[];
    oldToolInputs: any[];
    delegationBriefs: any[];
    resolvedErrors: any[];
    reasoningEntries: any[];
    supersessionMass: number;
    dueToSupersession: boolean;
    directives: ReduceDirective[];
    directiveIds: Set<string>;
    hasSpanDirective: boolean;
    hasDirectiveTargets: boolean;
    canReclaim: boolean;
    target: number;
    supersededSet: Set<string>;
    activeTerms: Set<string>;
    readPathFreq: Map<string, number>;
    hasHotspot: boolean;
    nonsupResults: any[];
    ordered: any[];
    pressureGoal: number;
    needChars: number;
}
export interface PruneCommit {
    removedChars: number;
    removedResultChars: number;
    replayedChars: number;
    committed: any[];
    newPreviewIds: string[];
}
/** Derive every scalar setting/budget the later phases read. */
export declare function normalizePruneSettings(event: any, options: any, settings: any): PruneSettings;
/** Gather candidates and every derived selection input for the session snapshot. */
export declare function collectPruneState(event: any, options: any, cfg: PruneSettings): PruneState;
/** Pick the ordered subset of candidates that this turn may commit. */
export declare function selectPruneOperations(state: PruneState): {
    operations: any[];
    warmCacheDeferred: boolean;
};
/** Apply replacements with a reversible in-memory rollback on failure. */
export declare function commitPruneOperations(state: PruneState, operations: any[]): PruneCommit;
/** Collapse paired read-only spans and assemble the public prune result. */
export declare function finalizePruneResult(state: PruneState, warmCacheDeferred: boolean, commit: PruneCommit): PruneResult;

import { type ReduceDirective } from './notices.ts';
export declare const KEEP_RECENT_DELEGATION_CALLS = 2;
export interface CandidateContext {
    effMinResultChars: number;
    effMinReasoningChars: number;
    allowAgedDiffs: boolean;
    agedDiffCutoff: number;
    plannedDrops: Set<string>;
}
/** Pair by call id in source order, never join an unrelated earlier assistant call. */
export declare function candidates(event: any, opts: any, baseDir?: string, ctx?: CandidateContext): {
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
};
export declare function collapseSpanPairs(messages: any[], pairedReadOnly: Array<{
    spanKey: string;
    callMi: number;
    callPi: number;
    callPart: any;
    resMi: number;
    resPi: number;
    resPart: any;
    name: string;
    target: string;
}>, directives: ReduceDirective[], plannedDrops: Set<string>, plannedSpanSummaries: Map<string, string> | null, newDrops: boolean, tail: number, tokenTail: number): {
    collapsed: number;
    removedChars: number;
    removedResultChars: number;
    ids: string[];
};

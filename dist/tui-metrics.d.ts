import { type BarSegments, type CompositionShares, type SidebarBreakdown } from "./tui-snapshot.ts";
export declare function nativeContextTokens(messages: unknown): number | null;
export declare function compactionHistory(messages: unknown): {
    total: number;
    failed: number;
    lastAt: number | null;
    lastReason: string | null;
} | null;
export declare function historyOf(options: any): {
    total: number;
    failed: number;
    lastAt: number | null;
    lastReason: any;
} | null;
export declare function nativeOf(options: any): number | null;
export declare function nativeLimitOf(options: any): number | null;
export declare function contextMetrics(snap: any, native?: number | null, nativeLimit?: number | null): {
    percent: number;
    over: number;
    limit: any;
} | null;
export declare function totalSaved(snap: any): number | null;
export declare function computeBarSegments(breakdown: SidebarBreakdown | null, width?: number): BarSegments;
export declare function computeCompositionShares(breakdown: SidebarBreakdown | null): CompositionShares;
export declare function formatSessionCompactSummary(info: {
    running: boolean;
    count: number;
    auto: number;
    manual: number;
    failed: number;
    source: string;
}): string;

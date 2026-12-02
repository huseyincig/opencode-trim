import { type SidebarBreakdown } from "./tui-snapshot.ts";
export { STORAGE_KEY, FRESH_RUNNING_MS, FRESH_IDLE_MS, TRIM_VERSION, safeText, normalizeEventSessionID, normalizeSnapshot, deriveCachePolicy, isStale, normalizeViewMode, nextViewMode, type TrimViewMode, type HealthState, type SidebarBreakdown, type BarSegments, type CompositionShares, type SidebarDetailLine, type SidebarStatRow, } from "./tui-snapshot.ts";
export { nativeContextTokens, compactionHistory, computeBarSegments, computeCompositionShares, } from "./tui-metrics.ts";
export { SECTION_TITLES, buildRows, buildSections, buildHeader, collapsedSummary, buildCollapsedRows, headerText, } from "./tui-rows.ts";
export { buildSidebarModel } from "./tui-sidebar.ts";
export { buildGainReport } from "./tui-report.ts";
export declare function messageBreakdown(messages: unknown): SidebarBreakdown | null;
export declare function compactionBreakdown(messages: unknown): {
    total: number;
    auto: number;
    manual: number;
    failed: number;
    lastAt: number | null;
    lastReason: string | null;
} | null;

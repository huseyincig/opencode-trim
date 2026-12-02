export declare const STORAGE_KEY = "opencode-trim.tui";
export declare const FRESH_RUNNING_MS = 15000;
export declare const FRESH_IDLE_MS = 300000;
export declare const TRIM_VERSION = "0.13.10";
export type TrimViewMode = "collapsed" | "default" | "expanded";
export type HealthState = "healthy" | "caution" | "critical" | "idle";
export interface SidebarBreakdown {
    systemChars: number;
    chatChars: number;
    toolChars: number;
}
export interface BarSegments {
    sys: number;
    chat: number;
    tools: number;
    empty: number;
}
export interface CompositionShares {
    known: boolean;
    sysPct: number | null;
    chatPct: number | null;
    toolsPct: number | null;
    sysText: string;
    chatText: string;
    toolsText: string;
}
export interface SidebarDetailLine {
    key: string;
    parts: string[];
    text: string;
    tone: string;
    cachePolicy?: string | null;
    cacheTone?: string;
}
export interface SidebarStatRow {
    key: string;
    label: string;
    parts: string[];
    value: string;
    tone: string;
}
export declare const isObj: (v: unknown) => v is Record<string, any>;
export declare const n: (v: unknown) => number | null;
export declare const b: (v: unknown) => boolean | null;
export declare const s: (v: unknown) => string | null;
export declare const o: (v: unknown) => Record<string, any>;
export declare function safeText(value: unknown, max?: number): string | null;
export declare function normalizeEventSessionID(event: any): string | null;
export declare function normalizeSnapshot(raw: any): any;
export declare function deriveCachePolicy(snapshot: any): string | null;
export declare function isStale(snapshot: any, now: unknown, running?: boolean): boolean;
export declare function normalizeViewMode(stored: any): TrimViewMode;
export declare function nextViewMode(mode: TrimViewMode): TrimViewMode;

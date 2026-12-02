export declare const SECTION_TITLES: Record<string, string>;
export declare function buildRows(raw: any, now?: number, options?: any): any[];
export declare function buildSections(raw: any, now?: number, options?: any): any[];
export declare function buildHeader(raw: any, { expanded, stale, nativeTokens, nativeLimitTokens }?: {
    expanded?: boolean;
    stale?: boolean;
    nativeTokens?: number | null;
    nativeLimitTokens?: number | null;
}): {
    title: string;
    summary: string;
    marker: string;
};
export declare function collapsedSummary(raw: any, { stale, nativeTokens, nativeLimitTokens }?: {
    stale?: boolean;
    nativeTokens?: number | null;
    nativeLimitTokens?: number | null;
}): string;
export declare function buildCollapsedRows(raw: any, options?: any): any[];
export declare function headerText(stale?: boolean): string;

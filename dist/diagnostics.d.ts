export declare const MAX_LINE: number;
export declare const SECURITY: RegExp;
export declare const DENIED: RegExp;
export declare const FAILURE: RegExp;
export declare const WARNING: RegExp;
export declare const CODE: RegExp;
export declare const ANCHOR: RegExp;
export declare const STACK: RegExp;
export declare const SUMMARY: RegExp;
export declare const SUCCESS_ROW: RegExp;
export declare const SUMMARY_LOOSE: RegExp;
export type DiagnosticKind = 'security' | 'denied' | 'exit' | 'error' | 'stack' | 'warning' | 'summary' | 'code' | 'anchor' | 'none';
export interface DiagnosticManifest {
    totalLines: number;
    errorCount: number;
    warningCount: number;
    stackCount: number;
    summaryCount: number;
    securityCount: number;
    deniedCount: number;
    exitCodes: number[];
    importantLines: string[];
    truncatedScan: boolean;
    hasFailure: boolean;
}
export declare function isSuccessRow(line: unknown): boolean;
export declare function classifyDiagnosticLine(line: unknown): DiagnosticKind;
export declare function isDiagnosticLine(line: unknown): boolean;
export declare function isImportantLine(line: unknown): boolean;
export declare function extractDiagnosticManifest(text: unknown, opts?: {
    maxLines?: number;
    maxImportant?: number;
    excludeSuccessAnchors?: boolean;
}): DiagnosticManifest;
export declare function manifestPreserved(before: DiagnosticManifest, afterText: string, opts?: {
    failClosedOnOverflow?: boolean;
}): boolean;
export declare function hasFailureText(text: unknown): boolean;
export declare function hasSummaryText(text: unknown): boolean;
export declare function isExitNotice(text: unknown): boolean;
export declare function parseExitCode(text: unknown): number | null;
export declare function hasNonZeroExitCode(text: unknown): boolean;

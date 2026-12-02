export declare function deduplicateConsecutive(input: string): string;
/** Elide inline base64 data URIs and long raw base64/hex dumps in tool outputs without touching diagnostics. */
export declare function scrubBlobs(text: string): string;
/** Collapse consecutive debug/trace/verbose log lines while keeping info/warn/error and diagnostics untouched. */
export declare function filterDebugLogs(text: string): string;
/** Collapse runs of >= 3 byte-identical recursive stack frames to 1 frame plus a count marker. */
export declare function collapseStackTraces(text: string): string;
/** Lossless markdown table cell padding removal outside fenced code blocks. */
export declare function collapseTablePadding(text: string): string;
/** Collapse runaway single-character repetition loops and consecutive multi-line block loops. */
export declare function collapseRepetitionLoops(text: string): string;
/**
 * Conservatively fold runs of >= 5 consecutive non-diagnostic lines sharing an identical
 * prefix and variable-value template, retaining first and last samples. Linear O(n).
 */
export declare function foldTemplateRuns(text: string): string;
export declare function applyStructuralCleaners(text: string): string;

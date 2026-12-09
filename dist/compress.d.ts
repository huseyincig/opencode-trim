import { normalizeTerminalText, resolveProgram, stripAnsi, tokenizeCommand } from "./terminal.ts";
import { collapseRepetitionLoops, collapseStackTraces, collapseTablePadding, deduplicateConsecutive, filterDebugLogs, foldTemplateRuns, scrubBlobs } from "./cleaners.ts";
import { looksStructured } from "./structured.ts";
export { stripAnsi, normalizeTerminalText, tokenizeCommand, resolveProgram, deduplicateConsecutive, scrubBlobs, filterDebugLogs, collapseStackTraces, collapseTablePadding, collapseRepetitionLoops, foldTemplateRuns, looksStructured, };
export type CompressionStatus = "unchanged" | "compacted" | "protected" | "bypassed";
export type CompressionLossiness = "lossless" | "diagnostic-preserving";
export interface CompressionResult {
    text: any;
    changed: boolean;
    reason?: string;
    status?: CompressionStatus;
    lossiness?: CompressionLossiness;
    beforeChars?: number;
    afterChars?: number;
}
export interface CompressionCacheStats {
    hits: number;
    misses: number;
    entries: number;
    chars: number;
}
export declare function clearCompressionCache(): void;
export declare function compressionCacheStats(): CompressionCacheStats;
export declare function failedExit(exitCode: number | undefined, output: string): boolean;
export declare function compressionStatusOf(res: CompressionResult | null | undefined): CompressionStatus;
export declare function compressOutput({ command, text, exitCode, options, externalFailureNotice }: {
    command?: string;
    text: any;
    exitCode?: number;
    options: any;
    externalFailureNotice?: boolean;
}): CompressionResult;
/** Restrict non-shell tool filtering to lossless duplicate folding; do not
 * truncate distinct code/search results or structured tool payloads. */
export declare function dedupToolOutput(text: any, options: any): CompressionResult;
/**
 * Losslessly compact repeated project root prefixes and group consecutive
 * file/directory entries in grep/glob/find/ls outputs without dropping matches.
 */
export declare function compactListPaths(text: any, directory?: string, options?: any): CompressionResult;

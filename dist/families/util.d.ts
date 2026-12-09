export interface FamilyContext {
    command?: string;
    tokens?: string[];
    program?: string;
    failed?: boolean;
    exitCode?: number;
    externalFailureNotice?: boolean;
    head?: string;
    options?: {
        maxOutputLines?: number;
        maxOutputChars?: number;
        [key: string]: unknown;
    };
}
export interface FamilyLimits {
    maxLines: number;
    maxChars: number;
}
export { skipPrefixWords, splitSegments, shellWords, gitSubcommands } from "../git.ts";
export declare const FAILURE: RegExp;
export declare const WARNING: RegExp;
export declare const SUMMARY: RegExp;
export declare const STACK: RegExp;
export declare const ANCHOR: RegExp;
export declare function clean(text: unknown): string;
/** Configured output caps (conservative defaults for direct calls without ctx). */
export declare function familyLimits(ctx?: FamilyContext): FamilyLimits;
export declare function splitLines(text: unknown): string[];
export declare function render(rows: readonly string[]): string;
export declare function isImportant(line: string): boolean;
export declare function isFailure(line: string): boolean;
export declare function isNoiseMeter(line: string): boolean;
export declare function dropMatching(rows: readonly string[], predicate: (line: string) => boolean): {
    rows: string[];
    dropped: number;
};
export declare function foldMatching(rows: readonly string[], predicate: (line: string) => boolean, label: string): {
    text: string;
    dropped: number;
};
export declare function headTail(rows: readonly string[], max: number, label: string): string;
export declare function collapseBlank(rows: readonly string[], max?: number): string[];
export declare function compactRows(rows: readonly string[], max: number): string;
/** Trim listing rows (important rows untouched), then cap to `maxLines` (never above `cap`). */
export declare function compactListing(text: string, ctx: FamilyContext | undefined, cap?: number): string;
/** Apply the shared line cap to already-folded rows. */
export declare function compactRowsCapped(rows: readonly string[], maxLines: number, cap?: number): string;
/** Shared disclosure footer for families that drop >=2 progress rows. */
export declare function finishProgress(text: string, kept: readonly string[], dropped: number, tool: string, ctx: FamilyContext | undefined): string;
/** Shared body for noise-dropping CLI families (curl/kubectl/gradle-style rows). */
export declare function compressLineFamily(text: string, ctx: FamilyContext | undefined, noise: readonly RegExp[], tool: string): string;
export declare function hasTestSummary(text: unknown): boolean;

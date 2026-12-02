export declare const INSTRUCTION_PATH: RegExp;
export declare const FILE_WRITE_TOOL: RegExp;
export declare const READONLY_TOOL_SUFFIX: RegExp;
export declare const READONLY_EPHEMERAL_SUFFIX: RegExp;
/** True for tools that inspect live files/code on disk (should be re-read live, never vaulted as stale snapshots). */
export declare function isLiveDiskTool(name: unknown): boolean;
/** True for live-disk tools OR pure file/dir-reading shell commands (`sed -n`, `cat`, `head`, `tail`, `grep`, `rg`, `wc`, `ls`, `find`, `tree`, `nl`). */
export declare function isLiveDiskOutput(name: unknown, input?: any): boolean;
export declare function touchesInstructionTarget(input: any): boolean;
export declare function normalizeTargetPath(raw: unknown, baseDir?: string): string;
export declare function extractWritePaths(part: any, input: any, baseDir?: string): string[];
export declare function pathsMatchForStaleRead(readPath: string, writePath: string): boolean;
/**
 * Extract concrete canonical file paths modified by a completed mutating shell command
 * (formatters, auto-fixers, git restore/checkout/rm, sed -i, rm/mv/cp/touch, or output redirects).
 * Pure syntactic, bounded, fail-closed: globs, variables, check-only flags, and staged-only ops yield [].
 */
export declare function extractShellWritePaths(command: unknown, baseDir?: string): string[];

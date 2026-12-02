export declare const SHELL_TOOLS: Set<string>;
/** Tighten output line/char caps when session context pressure reaches force/critical bands. */
export declare function effectiveToolOptions<T extends Record<string, any>>(options: T, pressureRatio?: number): T;
/** Shorten absolute project directory prefix in built-in read tool header without touching file content. */
export declare function compactReadEnvelope(text: string, directory?: string): string;
export declare function toolSessionOf(event: any): string | undefined;
export declare function exitCodeOf(event: any): number | undefined;
/**
 * Compress every text content part independently. Shell results carry the
 * command output in the first part and an exit/timeout notice in a later one;
 * the notice is left intact. When the structured output mirrors the first
 * part, it is updated too so stored and model-visible text stay consistent.
 */
export declare function processToolEvent(event: any, options: any, sink?: (info: any) => void, runtime?: any, vaultOverride?: any): boolean;

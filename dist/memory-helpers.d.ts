export declare const TOOL_NAME = "trim_history_search";
export declare const EXPAND_TOOL_NAME = "trim_expand";
export declare const MAX_QUERY = 500;
export declare function obj(v: unknown): v is Record<string, any>;
export declare function defaultDbPath(): string;
export declare function payload(e: any): Record<string, any>;
export declare function validReg(r: any): {
    dispose: () => any;
};
export declare function pick(...vals: any[]): any;
export declare function sessionOf(e: any): string | undefined;
export declare function estimateContext(c: any, opts?: {
    preferNative?: boolean;
}): number | undefined;
export declare function contextTokens(ctx: any, sessionID: string): Promise<number | undefined>;
export declare function canonDir(v: unknown): string | undefined;
/**
 * Fail-closed attribution on a multi-location server. Reads every location candidate so no
 * precedence can hide another: 'absent' | 'ambiguous' | 'conflict' | 'local' | 'foreign'.
 */
export declare function locationState(e: any, localDir: string | undefined): 'absent' | 'ambiguous' | 'conflict' | 'local' | 'foreign';
export declare function agentOf(event: any): string | undefined;
export declare function callHook(fn: any, arg: any): void;
export declare function sessionIdOf(context: any): string | undefined;
export declare function memoryDbBytes(dbPath: unknown): number | null;
export declare function formatHistoryRows(rows: any[]): string;

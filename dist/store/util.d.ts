export declare const DAY_MS = 86400000;
export declare const MAX_TEXT_CHARS = 1000000;
export declare const MAX_QUERY_TOKENS = 16;
export declare const MAX_TOKEN_CHARS = 64;
export declare const SCAN_BATCH = 100;
export declare const SCAN_MAX_ROWS = 1000;
export declare const SCAN_MAX_CHARS = 8000000;
export interface StoreContext {
    readonly dbPath: string;
    readonly memory: boolean;
    readonly retentionMs: number;
    readonly hasExplicitMaxResults: boolean;
    readonly defaultLimit: number;
    readonly defaultSnippet: number;
    readonly vaultCap: number;
    isClosed(): boolean;
}
export declare function clampInt(value: unknown, fallback: number, min: number, max: number): number;
/** Numeric primitive (or short numeric string) only; objects are never coerced. */
export declare function primNum(v: unknown): number;
export declare function optInt(v: unknown): number | null;
/** Primitive metadata only; objects/functions/symbols are never coerced. Bounded before redaction. */
export declare function str(v: unknown, max?: number): string | null;
/**
 * Own-data walk of a host-provided value into a plain clone, then JSON. Returns null when the value is
 * too large/deep/complex, cyclic, or contains getters, functions, symbols or bigints. Never throws and
 * never invokes toJSON/getters/toString of the input.
 */
export declare function boundedJson(value: unknown): string | null;
export declare function tokensColumn(raw: unknown): string | null;
export declare function secureFile(path: string): void;

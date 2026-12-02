/** Hard per-message / per-request content-part budgets. Over budget fails closed (no pruning). */
export declare const MAX_PARTS_PER_MESSAGE = 500;
export declare const MAX_PARTS_TOTAL = 50000;
export declare const KEY_MAX = 512;
/** Default number of lines a read returns when no limit/endLine is given. */
export declare const READ_DEFAULT_LINES = 2000;
export declare const GIT_VALUE: Set<string>;
/** Read an own plain data property; never invoke accessors or inherited getters. */
export declare function data(o: any, k: string): any;
export declare function isArr(x: unknown): x is any[];
/** Own-data array element. */
export declare function at(arr: any, i: number): any;
/** True when an object has an accessor, a Proxy, or too many keys: such objects are never trusted. */
export declare function trapped(o: unknown): boolean;
export declare function writable(o: unknown, k: string): boolean;
export declare function obj(x: unknown): x is Record<string, any>;
export declare function hasMedia(o: unknown): boolean;
export declare function safeString(x: unknown): string;
export declare function fingerprint(s: string): string;
export declare function getInput(part: any): Record<string, any>;
export declare function pathOf(input: any): string;
export declare function gitBase(w: unknown): string;
/**
 * Deterministic message key for OpenCode V2 Prompt.Message objects that may omit `msg.id`.
 * Never hashes mutable tool outputs, so the key stays invariant before and after pruning.
 */
export declare function stableMessageKey(msg: any): string;

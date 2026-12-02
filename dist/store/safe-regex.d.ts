export type AtomClass = 'ws' | 'digit' | 'word' | 'nonws' | 'any' | `lit:${string}`;
export declare function isUnsafeGrepRegex(pattern: string, caseSensitive: boolean): boolean;
export declare function compileSafeGrepRegex(pattern: string, caseSensitive: boolean): RegExp;

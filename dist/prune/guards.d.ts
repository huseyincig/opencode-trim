export declare const PROTECTED_NAME: RegExp;
export declare const WRITE_NAME: RegExp;
/** True when any line is an actual failure/log/summary diagnostic (not a mere source token), or fails closed past MAX_SCAN_LINES. */
export declare function diagnosticText(text: string): boolean;
export declare function statusNotice(text: string): boolean;
export declare function structured(text: string): boolean;
export declare function hasReasoningSignature(part: any): boolean;
export declare function msgHasSignedReasoning(msg: any): boolean;
/** Own-data text fragments of every result shape: plain string, value string, text items, state.output. */
export declare function resultTexts(part: any): string[];
export declare function failure(part: any): boolean;
export declare function accessor(part: any): {
    get: () => any;
    set: (v: string) => void;
} | null;
export declare function eligibleTool(name: string, opts: any): boolean;
/** Shell commands whose output may carry instructions, secrets or patches: never pruned. */
export declare function protectedShell(cmd: unknown): boolean;
/** Pure read-only git diff/show command eligible ONLY when strictly aged under high pressure. */
export declare function isAgedReadOnlyDiff(cmd: unknown): boolean;
export declare function readOnlyCommand(name: string, input: any): boolean;
export declare function readRange(input: any): {
    start: number;
    end: number;
} | null;
export declare function supersessionKey(name: string, input: Record<string, any>): string;
export declare function supersedes(later: any, earlier: any): boolean;
/** True when part, its nested holders (result/state/payload), or parent message carry strict ledger-verified mesh protection. */
export declare function isTrimMeshProtected(part: any, msg: any, sessionID?: string): boolean;
export declare function verificationKey(input: any): string;

/**
 * Shared UTF-8 serialized output-envelope byte accounting (content + structured JSON output)
 * for TAME recall, ID expansion, and unified `source: "all"` responses.
 * Note: UTF-8 byte caps are a deterministic serialized-size guard, not an exact provider tokenizer count.
 */
import type { TameRecallItem, TameRecallResult } from './types.ts';
export declare function shrinkTextToUtf8Bytes(text: string, maxBytes: number): string;
export declare function measureEnvelopeBytes(content: string, output: unknown): number;
export interface UnifiedAllBudgetInput {
    readonly compactionRows: readonly any[];
    readonly tameRecall?: TameRecallResult | null;
    readonly formatCompaction: (rows: any[]) => string;
    readonly formatTame: (recall: TameRecallResult) => string;
    readonly maxBytes: number;
}
export interface UnifiedAllBudgetOutput {
    readonly content: string;
    readonly output: {
        readonly results: any[];
        readonly memory: TameRecallItem[];
        readonly truncated?: boolean;
        readonly untrustedDataNotice?: string;
    };
    readonly returnedResults: any[];
    readonly returnedMemory: TameRecallItem[];
    readonly truncated: boolean;
}
/**
 * Enforce a single hard UTF-8 serialized byte ceiling across BOTH `content` and `output`
 * for `source: "all"` (compaction summaries + TAME selective memory).
 * Guarantees dual-representation consistency: `content` and `output` always describe the exact same item sets.
 */
export declare function applyUnifiedAllBudget(input: UnifiedAllBudgetInput): UnifiedAllBudgetOutput;

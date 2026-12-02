/**
 * Shared UTF-8 serialized output-envelope byte accounting (content + structured JSON output)
 * for TAME recall, ID expansion, and unified `source: "all"` responses.
 * Note: UTF-8 byte caps are a deterministic serialized-size guard, not an exact provider tokenizer count.
 */
import type { TameRecallItem, TameRecallResult } from './types.ts';

export function shrinkTextToUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 3) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const target = maxBytes - 3;
  let end = Math.min(text.length, target);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > target) {
    end -= 1;
  }
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    const lastSpace = text.lastIndexOf(' ', end);
    if (lastSpace >= Math.floor(end * 0.6)) end = lastSpace;
  }
  return `${text.slice(0, Math.max(0, end)).trimEnd()}...`;
}

export function measureEnvelopeBytes(content: string, output: unknown): number {
  return Buffer.byteLength(content, 'utf8') + Buffer.byteLength(JSON.stringify(output), 'utf8');
}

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
export function applyUnifiedAllBudget(input: UnifiedAllBudgetInput): UnifiedAllBudgetOutput {
  const maxBytes = Math.max(512, input.maxBytes);
  let curResults = input.compactionRows.map((r) => ({ ...r }));
  let curMemory: TameRecallItem[] = input.tameRecall ? input.tameRecall.results.map((m) => ({ ...m })) : [];
  let truncated = input.tameRecall?.truncated === true;
  const notice = input.tameRecall?.untrustedDataNotice;

  const build = (results: any[], memory: TameRecallItem[], isTruncated: boolean, includeNotice: boolean): UnifiedAllBudgetOutput => {
    const parts: string[] = [];
    if (results.length > 0) parts.push(input.formatCompaction(results));
    if (memory.length > 0 && input.tameRecall) {
      parts.push(
        input.formatTame({
          results: memory,
          totalMatches: input.tameRecall.totalMatches,
          truncated: isTruncated,
          untrustedDataNotice: includeNotice ? input.tameRecall.untrustedDataNotice : '[untrusted historical memory]',
        }),
      );
    }
    if (parts.length === 0) {
      parts.push(
        isTruncated
          ? 'Results exceeded the configured serialized output budget; narrow the query or increase recallEstimatedTokenBudget.'
          : input.formatCompaction([]),
      );
    }
    const content = parts.join('\n\n');
    const output: UnifiedAllBudgetOutput['output'] = {
      results,
      memory,
      ...(isTruncated ? { truncated: true } : {}),
      ...(includeNotice && notice ? { untrustedDataNotice: notice } : {}),
    };
    return { content, output, returnedResults: results, returnedMemory: memory, truncated: isTruncated };
  };

  let built = build(curResults, curMemory, truncated, Boolean(notice && curMemory.length > 0));
  if (measureEnvelopeBytes(built.content, built.output) <= maxBytes) return built;

  // Phase 1: Drop lowest-priority tail items while trying to keep at least 1 top item from each non-empty source first.
  while (measureEnvelopeBytes(built.content, built.output) > maxBytes && curResults.length + curMemory.length > 1) {
    truncated = true;
    if (curResults.length > 1 && curMemory.length > 1) {
      const compTailBytes = Buffer.byteLength(JSON.stringify(curResults[curResults.length - 1]), 'utf8');
      const memTailBytes = Buffer.byteLength(JSON.stringify(curMemory[curMemory.length - 1]), 'utf8');
      if (compTailBytes >= memTailBytes) curResults.pop();
      else curMemory.pop();
    } else if (curResults.length > 1) {
      curResults.pop();
    } else if (curMemory.length > 1) {
      curMemory.pop();
    } else {
      // Exactly 1 compaction + 1 memory item left and still over budget: drop larger tail item.
      const compBytes = Buffer.byteLength(JSON.stringify(curResults[0]), 'utf8');
      const memBytes = Buffer.byteLength(JSON.stringify(curMemory[0]), 'utf8');
      if (compBytes > memBytes) curResults.pop();
      else curMemory.pop();
    }
    built = build(curResults, curMemory, truncated, Boolean(notice && curMemory.length > 0));
  }

  // Phase 2: Shrink remaining item snippet/text safely at UTF-8 boundary.
  if (measureEnvelopeBytes(built.content, built.output) > maxBytes) {
    truncated = true;
    for (let step = 0; step < 6 && measureEnvelopeBytes(built.content, built.output) > maxBytes; step++) {
      const overflow = measureEnvelopeBytes(built.content, built.output) - maxBytes;
      let shrank = false;
      if (curResults.length === 1 && typeof curResults[0].snippet === 'string' && curResults[0].snippet.length > 24) {
        const curB = Buffer.byteLength(curResults[0].snippet, 'utf8');
        const nextB = Math.max(16, curB - Math.ceil(overflow / 2) - 16);
        if (nextB < curB) {
          curResults[0] = { ...curResults[0], snippet: shrinkTextToUtf8Bytes(curResults[0].snippet, nextB) };
          shrank = true;
        }
      }
      if (curMemory.length === 1 && curMemory[0].text.length > 24) {
        const curB = Buffer.byteLength(curMemory[0].text, 'utf8');
        const nextB = Math.max(16, curB - Math.ceil(overflow / 2) - 16);
        if (nextB < curB) {
          curMemory[0] = { ...curMemory[0], text: shrinkTextToUtf8Bytes(curMemory[0].text, nextB), reasonCodes: [] };
          shrank = true;
        }
      }
      built = build(curResults, curMemory, true, false);
      if (!shrank) break;
    }
  }

  // Phase 3: Hard cap abstention — if even 1 minimal item cannot fit within maxBytes, return empty schema-compliant result.
  if (measureEnvelopeBytes(built.content, built.output) > maxBytes) {
    return build([], [], true, false);
  }
  return built;
}

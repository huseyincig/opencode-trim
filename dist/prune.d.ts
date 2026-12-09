/**
 * Model-wire-only, non-LLM tool-result pruning with protected-tail and
 * supersession reclaim. Never reads/writes the host database or replaces
 * user, system, assistant prose, tools or inputs.
 */
import { MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, READ_DEFAULT_LINES, data, isArr, stableMessageKey } from './prune/data.ts';
import { PRUNED, PRUNED_DELEGATION_BRIEF, PRUNED_ERROR_INPUT, PRUNED_OLD_INPUT, PRUNED_REASONING, PRUNED_RESOLVED_ERROR, PRUNED_SUPERSEDED_WRITE, buildPreviewNotice, evaluateCacheBreakEven, expiredNotice, liveDiskNotice, recoverableNotice, type CacheBreakEvenInput, type PruneResult, type PruneVaultAdapter, type ReduceDirective } from './prune/notices.ts';
import { effectiveToolCharBudget, extractActiveTerms, scorePruningCandidate, scorePruningRelevance } from './prune/scoring.ts';
import { extractShellWritePaths, isLiveDiskOutput, isLiveDiskTool } from './prune/targets.ts';
import { isTrimMeshProtected, protectedShell } from './prune/guards.ts';
export { data as ownData, isArr as isPlainArray, MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, READ_DEFAULT_LINES, stableMessageKey, PRUNED, PRUNED_ERROR_INPUT, PRUNED_REASONING, PRUNED_SUPERSEDED_WRITE, PRUNED_OLD_INPUT, PRUNED_DELEGATION_BRIEF, PRUNED_RESOLVED_ERROR, evaluateCacheBreakEven, recoverableNotice, liveDiskNotice, expiredNotice, buildPreviewNotice, scorePruningCandidate, extractActiveTerms, effectiveToolCharBudget, scorePruningRelevance, extractShellWritePaths, isLiveDiskTool, isLiveDiskOutput, protectedShell, isTrimMeshProtected, };
export type { CacheBreakEvenInput, ReduceDirective, PruneResult, PruneVaultAdapter };
/** Called with an outgoing-only draft. plannedDrops contains stable per-session result keys. */
export declare function pruneContext(event: any, options: any, settings?: any): PruneResult;

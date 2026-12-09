/**
 * Model-wire-only, non-LLM tool-result pruning with protected-tail and
 * supersession reclaim. Never reads/writes the host database or replaces
 * user, system, assistant prose, tools or inputs.
 */
import { MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, READ_DEFAULT_LINES, data, isArr, stableMessageKey, } from "./prune/data.js";
import { PRUNED, PRUNED_DELEGATION_BRIEF, PRUNED_ERROR_INPUT, PRUNED_OLD_INPUT, PRUNED_REASONING, PRUNED_RESOLVED_ERROR, PRUNED_SUPERSEDED_WRITE, buildPreviewNotice, evaluateCacheBreakEven, expiredNotice, liveDiskNotice, recoverableNotice, } from "./prune/notices.js";
import { effectiveToolCharBudget, extractActiveTerms, scorePruningCandidate, scorePruningRelevance, } from "./prune/scoring.js";
import { extractShellWritePaths, isLiveDiskOutput, isLiveDiskTool, } from "./prune/targets.js";
import { isTrimMeshProtected, protectedShell } from "./prune/guards.js";
import { collectPruneState, commitPruneOperations, finalizePruneResult, normalizePruneSettings, selectPruneOperations, } from "./prune/pipeline.js";
export { data as ownData, isArr as isPlainArray, MAX_PARTS_PER_MESSAGE, MAX_PARTS_TOTAL, READ_DEFAULT_LINES, stableMessageKey, PRUNED, PRUNED_ERROR_INPUT, PRUNED_REASONING, PRUNED_SUPERSEDED_WRITE, PRUNED_OLD_INPUT, PRUNED_DELEGATION_BRIEF, PRUNED_RESOLVED_ERROR, evaluateCacheBreakEven, recoverableNotice, liveDiskNotice, expiredNotice, buildPreviewNotice, scorePruningCandidate, extractActiveTerms, effectiveToolCharBudget, scorePruningRelevance, extractShellWritePaths, isLiveDiskTool, isLiveDiskOutput, protectedShell, isTrimMeshProtected, };
/** Called with an outgoing-only draft. plannedDrops contains stable per-session result keys. */
export function pruneContext(event, options, settings = {}) {
    if (!options.pruning || !Array.isArray(event?.messages))
        return { pruned: 0, removedChars: 0, reason: 'disabled', plannedIds: [] };
    const cfg = normalizePruneSettings(event, options, settings);
    const state = collectPruneState(event, options, cfg);
    const { operations, warmCacheDeferred } = selectPruneOperations(state);
    const commit = commitPruneOperations(state, operations);
    return finalizePruneResult(state, warmCacheDeferred, commit);
}

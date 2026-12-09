/**
 * Cohesive phases of outgoing-only context pruning. Each phase is deliberately
 * small (CCN < 40, nesting <= 4) and shares an explicit mutable state object so
 * the orchestration reads top-down without changing observable behavior.
 */
import { createHash } from 'node:crypto';
import { recordPrunedMsgChars } from '../pressure.ts';
import { redactSecrets } from '../redact.ts';
import { at, data, obj, pathOf, safeString } from './data.ts';
import {
  PRUNED,
  PRUNED_DELEGATION_BRIEF,
  PRUNED_ERROR_INPUT,
  PRUNED_OLD_INPUT,
  PRUNED_REASONING,
  PRUNED_RESOLVED_ERROR,
  PRUNED_SUPERSEDED_WRITE,
  buildPreviewNotice,
  evaluateCacheBreakEven,
  expiredNotice,
  liveDiskNotice,
  recoverableNotice,
  type PruneResult,
  type ReduceDirective,
} from './notices.ts';
import {
  effectiveToolCharBudget,
  extractActiveTerms,
  messageTokens,
  scorePruningRelevance,
} from './scoring.ts';
import { isLiveDiskOutput, pathsMatchForStaleRead } from './targets.ts';
import { supersedes } from './guards.ts';
import { KEEP_RECENT_DELEGATION_CALLS, candidates, collapseSpanPairs } from './collectors.ts';

export interface PruneSettings {
  baseDir?: string;
  pressure: any;
  workingState: any;
  reduceDirectives: ReduceDirective[];
  vault: any;
  warmCache: boolean;
  coldCache: boolean;
  normalizedRatio: number;
  force: boolean;
  critical: boolean;
  adaptiveForce: boolean;
  adaptiveCritical: boolean;
  effMinResultChars: number;
  effMinReasoningChars: number;
  effPreviewLines: number;
  agedDiffCutoff: number;
  plannedDrops: Set<string>;
  hydratedDrops: Set<string> | null;
  plannedPreview: Map<string, number> | null;
  plannedSpanSummaries: Map<string, string> | null;
  sizeBudget: number;
  newDrops: boolean;
  forceFlush: boolean;
  usableTokens: any;
}

export interface PruneState {
  event: any;
  options: any;
  cfg: PruneSettings;
  entries: any[];
  fileWrites: Array<{ mi: number; pi: number; path: string; scope: string }>;
  pairedReadOnly: Array<{
    spanKey: string;
    callMi: number;
    callPi: number;
    callPart: any;
    resMi: number;
    resPi: number;
    resPart: any;
    name: string;
    target: string;
  }>;
  resultEntries: any[];
  keep: Set<string>;
  tail: number;
  tokenTail: number;
  total: number;
  dueToSize: boolean;
  dueToPressure: boolean;
  superseded: any[];
  supersededIds: Set<string>;
  errorInputs: any[];
  supersededWrites: any[];
  oldToolInputs: any[];
  delegationBriefs: any[];
  resolvedErrors: any[];
  reasoningEntries: any[];
  supersessionMass: number;
  dueToSupersession: boolean;
  directives: ReduceDirective[];
  directiveIds: Set<string>;
  hasSpanDirective: boolean;
  hasDirectiveTargets: boolean;
  canReclaim: boolean;
  target: number;
  supersededSet: Set<string>;
  activeTerms: Set<string>;
  readPathFreq: Map<string, number>;
  hasHotspot: boolean;
  nonsupResults: any[];
  ordered: any[];
  pressureGoal: number;
  needChars: number;
}

export interface PruneCommit {
  removedChars: number;
  removedResultChars: number;
  replayedChars: number;
  committed: any[];
  newPreviewIds: string[];
}

function isNonResultEntry(x: any): boolean {
  return !!(x.isErrorInput || x.isReasoning || x.isSupersededWriteInput || x.isOldToolInput || x.isDelegationBrief || x.isResolvedError);
}

function protectedEntry(state: PruneState, e: any): boolean {
  const pm = typeof e.protectMi === 'number' ? e.protectMi : e.mi;
  return e.mi >= state.tail || e.mi >= state.tokenTail || pm >= state.tail || pm >= state.tokenTail || (!state.cfg.plannedDrops.has(e.id) && state.keep.has(e.id));
}

function plannedNoticeChars(cfg: PruneSettings, e: any): number {
  let est = 180;
  const frozen = cfg.plannedPreview?.get(e.id);
  const n = Math.min(20, typeof frozen === 'number' ? frozen : cfg.effPreviewLines);
  if (n > 0 && typeof e.original === 'string' && e.original) {
    let lines = 1;
    for (let i = e.original.indexOf('\n'); i >= 0; i = e.original.indexOf('\n', i + 1)) lines++;
    if (lines > n * 2 + 2) est += 2 * n * Math.min(200, Math.ceil(e.original.length / lines));
  }
  return Math.min(e.length, est);
}

function minLenOf(e: any): number {
  return e.isErrorInput ? PRUNED_ERROR_INPUT.length
    : e.isSupersededWriteInput ? PRUNED_SUPERSEDED_WRITE.length
      : e.isOldToolInput ? PRUNED_OLD_INPUT.length
        : e.isDelegationBrief ? 360
          : e.isResolvedError ? PRUNED_RESOLVED_ERROR.length
            : e.isReasoning ? PRUNED_REASONING.length
              : PRUNED.length;
}

/** Derive every scalar setting/budget the later phases read. */
export function normalizePruneSettings(event: any, options: any, settings: any): PruneSettings {
  const baseDir = typeof settings.directory === 'string' && settings.directory ? settings.directory : undefined;
  const pressure = settings.pressure?.ratio;
  const normalizedRatio = typeof pressure === 'number' && Number.isFinite(pressure) ? pressure : 0;
  const force = normalizedRatio >= options.pressureForceRatio;
  const critical = normalizedRatio >= options.pressureCriticalRatio;
  const latchedTier = typeof settings.adaptiveTier === 'number' && Number.isFinite(settings.adaptiveTier) ? settings.adaptiveTier : 0;
  const adaptiveForce = force || latchedTier >= 1;
  const adaptiveCritical = critical || latchedTier >= 2;
  const adaptive = options.adaptivePruning !== false;
  const effMinResultChars = adaptive && adaptiveCritical
    ? Math.min(options.pruneMinResultChars, 160)
    : adaptive && adaptiveForce ? Math.min(options.pruneMinResultChars, 250) : options.pruneMinResultChars;
  const effMinReasoningChars = adaptive && (adaptiveForce || adaptiveCritical) ? Math.min(options.pruneMinResultChars, 160) : options.pruneMinResultChars;
  const effPreviewLines = adaptive && adaptiveCritical ? 0 : adaptive && adaptiveForce ? Math.min(options.prunePreviewLines, 1) : options.prunePreviewLines;
  const agedDiffCutoff = Math.max(0, event.messages.length - Math.max(8, options.protectRecentMessages * 2));
  const vault = obj(settings.vault) && typeof settings.vault.store === 'function' && typeof settings.vault.has === 'function' ? settings.vault : null;
  return {
    baseDir,
    pressure: settings.pressure,
    workingState: settings.workingState,
    reduceDirectives: Array.isArray(settings.reduceDirectives) ? settings.reduceDirectives : [],
    vault,
    warmCache: settings.warmCache === true,
    coldCache: settings.coldCache === true,
    normalizedRatio,
    force,
    critical,
    adaptiveForce,
    adaptiveCritical,
    effMinResultChars,
    effMinReasoningChars,
    effPreviewLines,
    agedDiffCutoff,
    plannedDrops: settings.plannedDrops instanceof Set ? settings.plannedDrops : new Set<string>(),
    hydratedDrops: settings.hydratedDrops instanceof Set ? settings.hydratedDrops : null,
    plannedPreview: settings.plannedPreview instanceof Map ? settings.plannedPreview as Map<string, number> : null,
    plannedSpanSummaries: settings.plannedSpanSummaries instanceof Map ? settings.plannedSpanSummaries as Map<string, string> : null,
    sizeBudget: effectiveToolCharBudget(options, settings.pressure),
    newDrops: settings.allowNewDrops !== false,
    forceFlush: settings.forceFlush === true,
    usableTokens: settings.pressure?.usableTokens,
  };
}

function computeTokenTail(event: any, options: any, usableTokens: any): number {
  const derived = Number.isFinite(usableTokens) && usableTokens > 0 ? Math.min(48000, Math.ceil(usableTokens * 0.06)) : 0;
  const cap = Number.isFinite(usableTokens) && usableTokens > 0 ? Math.max(1024, Math.floor(usableTokens * 0.25)) : Infinity;
  const protectedTokens = Math.min(cap, Math.max(options.protectRecentTokens ?? 4096, derived));
  let tokenTail = event.messages.length - 1, accumulated = 0;
  for (let i = event.messages.length - 1; i >= 0; i--) {
    accumulated += messageTokens(at(event.messages, i));
    tokenTail = i;
    if (accumulated >= protectedTokens) break;
  }
  return tokenTail;
}

function findLaterSuperseder(arr: any[], i: number): boolean {
  const earlier = arr[i];
  for (let j = i + 1; j < arr.length; j++) {
    if (supersedes(arr[j], earlier)) return true;
  }
  return false;
}

function collectSupersession(state: PruneState): void {
  const groups = new Map<string, any[]>();
  for (const e of state.resultEntries) {
    if (!e.supKey) continue;
    const arr = groups.get(e.supKey) ?? [];
    arr.push(e);
    groups.set(e.supKey, arr);
  }
  for (const arr of groups.values()) {
    for (let i = 0; i < arr.length - 1; i++) {
      if (!protectedEntry(state, arr[i]) && findLaterSuperseder(arr, i)) {
        state.superseded.push(arr[i]);
        state.supersededIds.add(arr[i].id);
      }
    }
  }
}

function staleReadMatches(earlier: any, w: any): boolean {
  if (w.mi < earlier.mi || (w.mi === earlier.mi && w.pi <= earlier.pi)) return false;
  if (w.scope !== earlier.readScope && w.scope !== '\0' && earlier.readScope !== '\0') return false;
  return pathsMatchForStaleRead(earlier.readPath, w.path);
}

function collectStaleReadSupersession(state: PruneState): void {
  if (!state.fileWrites.length) return;
  for (const earlier of state.resultEntries) {
    if (earlier.name !== 'read' || !earlier.readPath || protectedEntry(state, earlier) || state.supersededIds.has(earlier.id)) continue;
    if (state.fileWrites.some((w) => staleReadMatches(earlier, w))) {
      state.superseded.push(earlier);
      state.supersededIds.add(earlier.id);
    }
  }
}

function recentDelegationKeys(entries: any[]): Set<string> {
  const byTool = new Map<string, string[]>();
  for (const e of entries) {
    if (!e.isDelegationBrief) continue;
    const tk = String(e.toolKey ?? '');
    const ck = String(e.callKey ?? e.id);
    let list = byTool.get(tk);
    if (!list) { list = []; byTool.set(tk, list); }
    if (!list.includes(ck)) list.push(ck);
  }
  const recent = new Set<string>();
  for (const list of byTool.values()) {
    for (const ck of list.slice(-KEEP_RECENT_DELEGATION_CALLS)) recent.add(ck);
  }
  return recent;
}

function collectEntryCategories(state: PruneState): void {
  state.errorInputs = state.entries.filter((e) => e.isErrorInput && !protectedEntry(state, e));
  state.supersededWrites = state.entries.filter((e) => e.isSupersededWriteInput && !protectedEntry(state, e));
  state.oldToolInputs = state.entries.filter((e) => e.isOldToolInput && !protectedEntry(state, e));
  const recentDelegCallKeys = recentDelegationKeys(state.entries);
  state.delegationBriefs = state.entries.filter((e) => e.isDelegationBrief && !protectedEntry(state, e)
    && (state.cfg.plannedDrops.has(e.id) || !recentDelegCallKeys.has(String(e.callKey ?? e.id))));
  state.resolvedErrors = state.entries.filter((e) => e.isResolvedError && !protectedEntry(state, e));
  state.reasoningEntries = state.entries.filter((e) => e.isReasoning && !protectedEntry(state, e));
  state.supersessionMass = state.superseded.reduce((n, e) => n + e.length, 0);
  state.dueToSupersession = state.supersessionMass >= state.options.supersessionMinChars;
}

function entryTarget(e: any): string {
  const inp = e?.input;
  const raw = inp?.path ?? inp?.filePath ?? inp?.file_path ?? inp?.command ?? inp?.pattern ?? inp?.url ?? '';
  return typeof raw === 'string' ? raw.toLowerCase() : '';
}

function collectDirectiveTargets(state: PruneState): void {
  const directives: ReduceDirective[] = state.cfg.reduceDirectives;
  state.directives = directives;
  if (!directives.length) return;
  for (const d of directives) {
    if (d.scope === 'span') { state.hasSpanDirective = true; continue; }
    const keepN = typeof d.keepRecent === 'number' && Number.isInteger(d.keepRecent) && d.keepRecent >= 0 ? d.keepRecent : 4;
    const recentGuard = new Set(state.resultEntries.slice(-Math.max(1, keepN)).map((x) => x.id));
    const toolFilter = typeof d.tool === 'string' && d.tool.trim() ? d.tool.trim().toLowerCase() : null;
    const targetFilter = typeof d.target === 'string' && d.target.trim() ? d.target.trim().toLowerCase() : null;
    if (d.scope === 'target' && !targetFilter && !toolFilter) continue;
    for (const e of state.resultEntries) {
      if (protectedEntry(state, e) || recentGuard.has(e.id)) continue;
      if (toolFilter && String(e.name ?? '').toLowerCase() !== toolFilter) continue;
      if (d.scope === 'target' && targetFilter && !entryTarget(e).includes(targetFilter)) continue;
      state.directiveIds.add(e.id);
    }
  }
  state.hasDirectiveTargets = state.directiveIds.size > 0 || state.hasSpanDirective;
}

function finalizeStateOrdering(state: PruneState): void {
  const { cfg, options } = state;
  state.hasDirectiveTargets = state.directiveIds.size > 0 || state.hasSpanDirective;
  state.canReclaim = cfg.newDrops && (state.dueToSize || state.dueToPressure || state.dueToSupersession
    || state.errorInputs.length > 0 || state.supersededWrites.length > 0 || state.resolvedErrors.length > 0
    || state.reasoningEntries.length > 0 || state.hasDirectiveTargets);
  state.target = cfg.forceFlush ? 0 : cfg.critical ? Math.floor(cfg.sizeBudget * 0.4) : cfg.force ? Math.floor(cfg.sizeBudget * 0.6) : Math.floor(cfg.sizeBudget * 0.8);
  state.supersededSet = new Set(state.superseded.map((e) => e.id));
  state.activeTerms = extractActiveTerms(state.event.messages, state.tail, cfg.workingState);
  for (const e of state.resultEntries) {
    if (e.name === 'read' && typeof e.readPath === 'string' && e.readPath) {
      const next = (state.readPathFreq.get(e.readPath) ?? 0) + 1;
      state.readPathFreq.set(e.readPath, next);
      if (next >= 2) state.hasHotspot = true;
    }
  }
  state.nonsupResults = state.resultEntries.filter((e) => !state.supersededSet.has(e.id));
  if ((state.activeTerms.size > 0 || state.hasHotspot) && state.nonsupResults.length > 1) {
    const hotspot = { readPathFreq: state.readPathFreq };
    for (const e of state.nonsupResults) e.relevance = scorePruningRelevance(e, state.activeTerms, hotspot);
    state.nonsupResults.sort((a, b) => (a.relevance - b.relevance) || (a.mi - b.mi) || (a.pi - b.pi));
  }
  state.ordered = [...state.errorInputs, ...state.supersededWrites, ...state.resolvedErrors, ...state.reasoningEntries,
    ...state.superseded, ...state.oldToolInputs, ...state.delegationBriefs, ...state.nonsupResults];
  state.pressureGoal = cfg.critical ? Math.max(0.35, options.pressureStartRatio - 0.15)
    : cfg.force ? Math.max(0.4, options.pressureStartRatio - 0.10) : Math.max(0.45, options.pressureStartRatio - 0.05);
  state.needChars = state.dueToPressure && Number.isFinite(cfg.usableTokens) && cfg.usableTokens > 0
    ? Math.max(0, Math.ceil((cfg.normalizedRatio - state.pressureGoal) * cfg.usableTokens * 3)) : 0;
}

/** Gather candidates and every derived selection input for the session snapshot. */
export function collectPruneState(event: any, options: any, cfg: PruneSettings): PruneState {
  const { entries, fileWrites, pairedReadOnly } = candidates(event, options, cfg.baseDir, {
    effMinResultChars: cfg.effMinResultChars,
    effMinReasoningChars: cfg.effMinReasoningChars,
    allowAgedDiffs: options.pruneAgedDiffs !== false && (cfg.adaptiveForce || cfg.adaptiveCritical),
    agedDiffCutoff: cfg.agedDiffCutoff,
    plannedDrops: cfg.plannedDrops,
  });
  const resultEntries = entries.filter((x) => !isNonResultEntry(x));
  const keep = new Set(resultEntries.slice(-options.keepRecentToolResults).map((x) => x.id));
  const tail = Math.max(0, event.messages.length - options.protectRecentMessages);
  const tokenTail = computeTokenTail(event, options, cfg.usableTokens);
  const total = resultEntries.reduce((sum, e) => sum + (cfg.plannedDrops.has(e.id) ? plannedNoticeChars(cfg, e) : e.length), 0);
  const dueToSize = total > cfg.sizeBudget * 1.25;
  const hasRealTokens = typeof cfg.pressure?.reportedTokens === 'number' && Number.isFinite(cfg.pressure.reportedTokens);
  const dueToPressure = (cfg.normalizedRatio >= options.pressureStartRatio && (!cfg.pressure?.mediaPresent || hasRealTokens)) || cfg.forceFlush;
  const state: PruneState = {
    event, options, cfg, entries, fileWrites, pairedReadOnly, resultEntries, keep, tail, tokenTail, total,
    dueToSize, dueToPressure, superseded: [], supersededIds: new Set(),
    errorInputs: [], supersededWrites: [], oldToolInputs: [], delegationBriefs: [], resolvedErrors: [], reasoningEntries: [],
    supersessionMass: 0, dueToSupersession: false, directives: [], directiveIds: new Set(), hasSpanDirective: false, hasDirectiveTargets: false,
    canReclaim: false, target: 0, supersededSet: new Set(), activeTerms: new Set(), readPathFreq: new Map(), hasHotspot: false,
    nonsupResults: [], ordered: [], pressureGoal: 0, needChars: 0,
  };
  collectSupersession(state);
  collectStaleReadSupersession(state);
  collectEntryCategories(state);
  collectDirectiveTargets(state);
  finalizeStateOrdering(state);
  return state;
}

function applyWarmCacheGate(state: PruneState, operations: any[]): boolean {
  const { cfg, options } = state;
  if (!(cfg.warmCache && !cfg.coldCache && cfg.normalizedRatio < 1.0 && !state.hasDirectiveTargets && operations.length > 0)) return false;
  const newOps = operations.filter((e) => !cfg.plannedDrops.has(e.id));
  if (!newOps.length) return false;
  const newSaved = newOps.reduce((sum, e) => sum + Math.max(0, e.length - minLenOf(e)), 0);
  const minFloor = options.cacheMinSavingsChars ?? 6000;
  const allow = cfg.critical ? newSaved >= minFloor : evaluateCacheBreakEven({
    savedChars: newSaved,
    remainingChars: Math.max(0, (typeof cfg.pressure?.estimatedChars === 'number' && cfg.pressure.estimatedChars > 0 ? cfg.pressure.estimatedChars : state.total) - newSaved),
    isColdCache: false,
    isCritical: false,
    minSavingsChars: minFloor,
    ...(typeof cfg.pressure?.cacheWriteOverheadRatio === 'number' ? { writeOverheadRatio: cfg.pressure.cacheWriteOverheadRatio } : {}),
  }).allow;
  if (allow) return false;
  const replays = operations.filter((e) => cfg.plannedDrops.has(e.id));
  operations.length = 0;
  operations.push(...replays);
  return true;
}

/** Pick the ordered subset of candidates that this turn may commit. */
export function selectPruneOperations(state: PruneState): { operations: any[]; warmCacheDeferred: boolean } {
  const { cfg } = state;
  const operations: any[] = [];
  let remaining = state.total;
  let reduction = 0;
  const applied = new Set<string>();
  for (const e of state.ordered) {
    const minLen = minLenOf(e);
    if (protectedEntry(state, e) || e.length <= minLen || applied.has(e.id)) continue;
    const already = cfg.plannedDrops.has(e.id);
    const obsolete = state.supersededSet.has(e.id);
    const directed = state.directiveIds.has(e.id);
    const pressureTarget = state.dueToSize || state.dueToPressure;
    const oldInputEligible = e.isOldToolInput && (pressureTarget || cfg.force || cfg.critical || state.hasDirectiveTargets);
    const delegationBriefEligible = e.isDelegationBrief && (state.dueToPressure || cfg.force || cfg.critical || state.hasDirectiveTargets);
    const selected = already || (state.canReclaim && (directed || e.isErrorInput || e.isSupersededWriteInput
      || e.isResolvedError || e.isReasoning || oldInputEligible || delegationBriefEligible
      || (obsolete && state.dueToSupersession) || (pressureTarget && (remaining > state.target || reduction < state.needChars))));
    if (!selected) continue;
    operations.push(e);
    applied.add(e.id);
    if (!isNonResultEntry(e) && !already) remaining -= e.length - minLen;
    if (!already) reduction += e.length - minLen;
  }
  const warmCacheDeferred = applyWarmCacheGate(state, operations);
  return { operations, warmCacheDeferred };
}

function buildDelegationBrief(state: PruneState, e: any, vault: any, refIds: Map<any, string>): string | null {
  const estTok = Math.max(1, Math.ceil(e.length / 3));
  const headLines: string[] = [];
  let headLen = 0;
  for (const rawLine of e.original.split('\n')) {
    const clean = redactSecrets(rawLine).replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const remain = 240 - headLen;
    if (remain <= 20) break;
    const piece = clean.length > remain ? `${clean.slice(0, remain - 3)}...` : clean;
    headLines.push(piece);
    headLen += piece.length + 1;
    if (headLines.length >= 3) break;
  }
  const headBlock = headLines.join('\n');
  let footer: string;
  if (vault) {
    const refId = refIds.get(e) ?? `trm_${createHash('sha256').update(`${state.event?.sessionID ?? ''}\0${e.id}\0${e.original}`).digest('hex').slice(0, 32)}`;
    const already = state.cfg.plannedDrops.has(e.id);
    if (vault.has(refId)) footer = `${PRUNED_DELEGATION_BRIEF} (~${estTok} tokens); call trim_expand({ id: "${refId}" }) for full text]`;
    else if (already) footer = `${PRUNED_DELEGATION_BRIEF} (~${estTok} tokens); archived ref "${refId}" expired]`;
    else return null;
  } else {
    footer = `${PRUNED_DELEGATION_BRIEF} (~${estTok} tokens)]`;
  }
  return headBlock ? `${headBlock}\n\n${footer}` : footer;
}

function buildRegularReplacement(state: PruneState, e: any, vault: any, refIds: Map<any, string>, newPreviewIds: string[]): string | null {
  const { cfg } = state;
  let replacement = PRUNED;
  if (vault) {
    if (isLiveDiskOutput(e.name, e.input)) {
      const lines = e.original.split('\n').length;
      const estTok = Math.max(1, Math.ceil(e.length / 3));
      const rawTarget = e?.input?.filePath ?? e?.input?.path ?? e?.input?.file_path ?? e?.input?.pattern ?? e?.input?.command ?? '';
      const target = typeof rawTarget === 'string' ? rawTarget.trim() : '';
      replacement = liveDiskNotice(e.name, target || undefined, estTok, lines);
    } else {
      const refId = refIds.get(e) ?? `trm_${createHash('sha256').update(`${state.event?.sessionID ?? ''}\0${e.id}\0${e.original}`).digest('hex').slice(0, 32)}`;
      const already = cfg.plannedDrops.has(e.id);
      if (vault.has(refId)) {
        const lines = e.original.split('\n').length;
        const estTok = Math.max(1, Math.ceil(e.length / 3));
        replacement = recoverableNotice(refId, e.name, estTok, lines, { truncated: e.length > 1_000_000 });
      } else if (already) {
        replacement = expiredNotice(refId, e.name);
      } else {
        return null;
      }
    }
  }
  const frozen = cfg.plannedPreview ? cfg.plannedPreview.get(e.id) : undefined;
  const previewLines = typeof frozen === 'number' ? frozen : cfg.effPreviewLines;
  if (previewLines > 0) replacement = buildPreviewNotice(e.original, replacement, previewLines);
  if (cfg.plannedPreview && !cfg.plannedPreview.has(e.id) && e.length > replacement.length) {
    cfg.plannedPreview.set(e.id, previewLines);
    newPreviewIds.push(e.id);
  }
  return replacement;
}

function buildReplacement(state: PruneState, e: any, vault: any, refIds: Map<any, string>, newPreviewIds: string[]): string | null {
  if (e.isErrorInput) return PRUNED_ERROR_INPUT;
  if (e.isSupersededWriteInput) {
    const p = pathOf(e.input);
    const estTok = Math.max(1, Math.ceil(e.length / 3));
    return `${PRUNED_SUPERSEDED_WRITE} (${p && p !== '.' ? p.slice(0, 80) + ', ' : ''}~${estTok} tokens)`;
  }
  if (e.isOldToolInput) {
    const estTok = Math.max(1, Math.ceil(e.length / 3));
    const head = redactSecrets(e.original.split('\n').find((l: string) => l.trim())?.trim() ?? '').replace(/\s+/g, ' ').slice(0, 80);
    return head ? `${PRUNED_OLD_INPUT} (~${estTok} tokens; head: "${head}")` : `${PRUNED_OLD_INPUT} (~${estTok} tokens)`;
  }
  if (e.isDelegationBrief) return buildDelegationBrief(state, e, vault, refIds);
  if (e.isResolvedError) {
    const estTok = Math.max(1, Math.ceil(e.length / 3));
    const cmd = safeString(data(e.input, 'command')).trim().slice(0, 64);
    return cmd ? `${PRUNED_RESOLVED_ERROR} (\`${cmd}\`, ~${estTok} tokens)` : `${PRUNED_RESOLVED_ERROR} (~${estTok} tokens)`;
  }
  if (e.isReasoning) return PRUNED_REASONING;
  return buildRegularReplacement(state, e, vault, refIds, newPreviewIds);
}

/** Apply replacements with a reversible in-memory rollback on failure. */
export function commitPruneOperations(state: PruneState, operations: any[]): PruneCommit {
  const { cfg } = state;
  const vault = cfg.vault;
  const refIds = new Map<any, string>();
  if (vault) {
    for (const e of operations) {
      if ((isNonResultEntry(e) && !e.isDelegationBrief) || isLiveDiskOutput(e.name, e.input)) continue;
      if (e.accessor.get() !== e.original) continue;
      const refId = `trm_${createHash('sha256').update(`${state.event?.sessionID ?? ''}\0${e.id}\0${e.original}`).digest('hex').slice(0, 32)}`;
      refIds.set(e, refId);
      const already = cfg.plannedDrops.has(e.id);
      if (!already && cfg.newDrops) {
        try { vault.store(refId, e, state.event?.sessionID); } catch { /* best-effort vault store */ }
      }
    }
  }
  let removedChars = 0;
  let removedResultChars = 0;
  let replayedChars = 0;
  const committed: any[] = [];
  const newPreviewIds: string[] = [];
  try {
    for (const e of operations) {
      if (e.accessor.get() !== e.original) continue;
      const replacement = buildReplacement(state, e, vault, refIds, newPreviewIds);
      if (replacement === null || e.length <= replacement.length) continue;
      const delta = e.length - replacement.length;
      e.accessor.set(replacement);
      committed.push(e);
      removedChars += delta;
      if (!isNonResultEntry(e)) removedResultChars += delta;
      if (cfg.hydratedDrops && cfg.hydratedDrops.has(e.id)) replayedChars += delta;
      recordPrunedMsgChars(at(state.event.messages, e.mi), delta);
    }
  } catch (cause) {
    if (cfg.plannedPreview) for (const id of newPreviewIds) cfg.plannedPreview.delete(id);
    for (const e of committed.reverse()) {
      try {
        const cur = e.accessor.get();
        const delta = typeof cur === 'string' ? Math.max(0, e.length - cur.length) : 0;
        e.accessor.set(e.original);
        if (delta > 0) recordPrunedMsgChars(at(state.event.messages, e.mi), -delta);
      } catch { /* immutable after commit */ }
    }
    throw cause;
  }
  return { removedChars, removedResultChars, replayedChars, committed, newPreviewIds };
}

/** Collapse paired read-only spans and assemble the public prune result. */
export function finalizePruneResult(state: PruneState, warmCacheDeferred: boolean, commit: PruneCommit): PruneResult {
  const spanRes = collapseSpanPairs(state.event.messages, state.pairedReadOnly, state.directives, state.cfg.plannedDrops, state.cfg.plannedSpanSummaries, state.cfg.newDrops, state.tail, state.tokenTail);
  const removedChars = commit.removedChars + spanRes.removedChars;
  const removedResultChars = commit.removedResultChars + spanRes.removedResultChars;
  const totalPruned = commit.committed.length + spanRes.collapsed;
  const reason = totalPruned ? 'pruned' : (!state.cfg.newDrops || warmCacheDeferred) ? 'cache-deferred'
    : !(state.dueToSize || state.dueToPressure || state.dueToSupersession || state.errorInputs.length > 0 || state.supersededWrites.length > 0 || state.resolvedErrors.length > 0 || state.reasoningEntries.length > 0 || state.hasDirectiveTargets) ? 'below-pressure' : 'no-safe-target';
  return {
    pruned: totalPruned,
    removedChars,
    removedResultChars,
    replayedChars: commit.replayedChars,
    reason,
    plannedIds: [...commit.committed.map((e) => e.id), ...spanRes.ids],
    eligibleChars: state.total,
    estimatedContextRatio: state.cfg.pressure?.ratio,
    consumedDirectives: state.directives.length > 0 && state.cfg.newDrops,
    warmCacheDeferred,
  };
}

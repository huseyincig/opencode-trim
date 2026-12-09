import { getPrunedMsgChars, recordPrunedMsgChars } from '../pressure.ts';
import { redactSecrets } from '../redact.ts';
import {
  MAX_PARTS_PER_MESSAGE,
  MAX_PARTS_TOTAL,
  at,
  data,
  fingerprint,
  getInput,
  hasMedia,
  isArr,
  obj,
  pathOf,
  safeString,
  stableMessageKey,
  trapped,
  writable,
} from './data.ts';
import {
  PRUNED,
  PRUNED_DELEGATION_BRIEF,
  PRUNED_ERROR_INPUT,
  PRUNED_OLD_INPUT,
  PRUNED_REASONING,
  PRUNED_RESOLVED_ERROR,
  PRUNED_SUPERSEDED_WRITE,
  type ReduceDirective,
} from './notices.ts';
import {
  FILE_WRITE_TOOL,
  extractShellWritePaths,
  extractWritePaths,
  isLiveDiskTool,
  normalizeTargetPath,
  pathsMatchForStaleRead,
  touchesInstructionTarget,
} from './targets.ts';
import {
  PROTECTED_NAME,
  WRITE_NAME,
  accessor,
  diagnosticText,
  eligibleTool,
  failure,
  hasReasoningSignature,
  isAgedReadOnlyDiff,
  isTrimMeshProtected,
  msgHasSignedReasoning,
  readOnlyCommand,
  readRange,
  resultTexts,
  statusNotice,
  structured,
  supersessionKey,
  verificationKey,
} from './guards.ts';

const ERROR_INPUT_SKIP = new Set(['path', 'filePath', 'file_path', 'directory', 'id', 'tool', 'name', 'workdir', 'cwd']);
const WRITE_INPUT_FIELDS = new Set(['content', 'newString', 'oldString', 'patch', 'patchText', 'new_str', 'old_str', 'text', 'code', 'body']);
const OLD_INPUT_SKIP = new Set([...ERROR_INPUT_SKIP, 'command', 'url', 'pattern', 'role', 'agent', 'title', 'status', 'mode', 'type', 'scope', 'target', 'taskId', 'sessionId', 'sessionID', 'refId', 'prompt', 'message', 'messages', 'instruction', 'instructions', 'description', 'query', 'summary', 'evidence', 'text', 'system']);
const SENSITIVE_INPUT_TOOL = /(?:permission|auth|security|guardian|recovery|credential|secret|payment|deploy|approve)/i;
const DELEGATION_TOOL_NAME = /(?:^|[_-])(?:subagent|agent|spawn|delegate|task)(?:$|[_-])/i;
const DELEGATION_BRIEF_FIELDS = new Set(['prompt', 'description', 'instructions', 'instruction', 'brief', 'task']);
const DELEGATION_BRIEF_MIN_CHARS = 1600;
export const KEEP_RECENT_DELEGATION_CALLS = 2;
const SUPERSEDED_WRITE_MIN_CHARS = 400;
const OLD_INPUT_MIN_CHARS = 1000;

function collectErrorInputCandidates(call: any, resultMi: number, callId: unknown, name: string, opts: any, out: any[], minChars: number): void {
  if (opts.purgeErrorInputs === false || !call || PROTECTED_NAME.test(name)) return;
  if (msgHasSignedReasoning(call.msg)) return;
  const inp = call.input;
  if (!obj(inp) || trapped(inp)) return;
  const protectMi = Math.max(call.mi, resultMi);
  for (const k of Object.keys(inp)) {
    if (ERROR_INPUT_SKIP.has(k)) continue;
    if (!writable(inp, k)) continue;
    const val = data(inp, k);
    if (typeof val !== 'string' || val === PRUNED_ERROR_INPUT || val.length < minChars) continue;
    const id = `errinput:${safeString(callId) || '?'}:${k}:${fingerprint(val)}:${call.msgId}`;
    out.push({
      id, mi: call.mi, protectMi, pi: call.pi, name, input: inp,
      accessor: { get: () => data(inp, k), set: (v: string) => { inp[k] = v; } },
      length: val.length, supKey: '', range: undefined, original: val, isErrorInput: true,
    });
  }
}

function collectOldToolInputCandidates(call: any, resultMi: number, callId: unknown, name: string, opts: any, out: any[]): void {
  if (opts.pruneOldToolInputs !== true || !call || PROTECTED_NAME.test(name) || FILE_WRITE_TOOL.test(name) || WRITE_NAME.test(name) || SENSITIVE_INPUT_TOOL.test(name)) return;
  if (msgHasSignedReasoning(call.msg)) return;
  const inp = call.input;
  if (!obj(inp) || trapped(inp) || touchesInstructionTarget(inp)) return;
  const protectMi = Math.max(call.mi, resultMi);
  for (const k of Object.keys(inp)) {
    if (OLD_INPUT_SKIP.has(k)) continue;
    if (!writable(inp, k)) continue;
    const val = data(inp, k);
    if (typeof val !== 'string' || val.length < OLD_INPUT_MIN_CHARS || val.includes(PRUNED_OLD_INPUT) || val === PRUNED_ERROR_INPUT || val.includes(PRUNED_SUPERSEDED_WRITE)) continue;
    const id = `oldinput:${safeString(callId) || '?'}:${k}:${fingerprint(val)}:${call.msgId}`;
    out.push({
      id, mi: call.mi, protectMi, pi: call.pi, name, input: inp,
      accessor: { get: () => data(inp, k), set: (v: string) => { inp[k] = v; } },
      length: val.length, supKey: '', range: undefined, original: val, isOldToolInput: true,
    });
  }
}

function collectDelegationBriefCandidates(call: any, resultMi: number, callId: unknown, name: string, opts: any, out: any[]): void {
  if (opts.pruneDelegationBriefs !== true || !call || !DELEGATION_TOOL_NAME.test(name) || /^trim_/i.test(name) || SENSITIVE_INPUT_TOOL.test(name) || FILE_WRITE_TOOL.test(name) || WRITE_NAME.test(name)) return;
  if (msgHasSignedReasoning(call.msg)) return;
  const inp = call.input;
  if (!obj(inp) || trapped(inp) || touchesInstructionTarget(inp)) return;
  const protectMi = Math.max(call.mi, resultMi);
  const toolKey = name.toLowerCase();
  const callKey = `${call.msgId}:${call.pi}`;
  for (const k of Object.keys(inp)) {
    if (!DELEGATION_BRIEF_FIELDS.has(k) || !writable(inp, k)) continue;
    const val = data(inp, k);
    if (typeof val !== 'string' || val.length < DELEGATION_BRIEF_MIN_CHARS || val.includes(PRUNED_DELEGATION_BRIEF) || val.includes(PRUNED_OLD_INPUT) || val === PRUNED_ERROR_INPUT || val.includes(PRUNED_SUPERSEDED_WRITE)) continue;
    const id = `delegbrief:${safeString(callId) || '?'}:${k}:${fingerprint(val)}:${call.msgId}`;
    out.push({
      id, mi: call.mi, protectMi, pi: call.pi, name, input: inp,
      accessor: { get: () => data(inp, k), set: (v: string) => { inp[k] = v; } },
      length: val.length, supKey: '', range: undefined, original: val,
      isDelegationBrief: true, toolKey, callKey,
    });
  }
}

function collectSupersededWriteInputCandidates(w: any, out: any[], sid?: string): void {
  if (isTrimMeshProtected(w?.call?.part, w?.call?.msg, sid)) return;
  const inp = w.call?.input;
  if (!obj(inp) || trapped(inp)) return;
  const protectMi = Math.max(w.call.mi, w.resultMi);
  for (const k of Object.keys(inp)) {
    if (!WRITE_INPUT_FIELDS.has(k) || !writable(inp, k)) continue;
    const val = data(inp, k);
    if (typeof val !== 'string' || val.length < SUPERSEDED_WRITE_MIN_CHARS || val.includes(PRUNED_SUPERSEDED_WRITE)) continue;
    const id = `supwrite:${safeString(w.callId) || '?'}:${k}:${fingerprint(val)}:${w.call.msgId}`;
    out.push({
      id, mi: w.call.mi, protectMi, pi: w.call.pi, name: w.name, input: inp,
      accessor: { get: () => data(inp, k), set: (v: string) => { inp[k] = v; } },
      length: val.length, supKey: '', range: undefined, original: val, isSupersededWriteInput: true,
    });
  }
}

export interface CandidateContext {
  effMinResultChars: number;
  effMinReasoningChars: number;
  allowAgedDiffs: boolean;
  agedDiffCutoff: number;
  plannedDrops: Set<string>;
}

/** Shared mutable indexes for one candidate-collection pass. */
interface CandidateState {
  event: any;
  opts: any;
  baseDir?: string;
  sid?: string;
  minResChars: number;
  minReasonChars: number;
  allowAgedDiffs: boolean;
  agedDiffCutoff: number;
  planned: Set<string>;
  pending: Map<string, any[]>;
  out: any[];
  fileWrites: Array<{ mi: number; pi: number; path: string; scope: string }>;
  fileReads: Array<{ mi: number; pi: number; path: string; scope: string }>;
  writeCalls: Array<{ call: any; resultMi: number; resultPi: number; callId: unknown; name: string; paths: string[]; scope: string }>;
  failedShells: any[];
  passedShellLatest: Map<string, number>;
  pairedReadOnly: Array<{ spanKey: string; callMi: number; callPi: number; callPart: any; resMi: number; resPi: number; resPart: any; name: string; target: string }>;
  totalParts: number;
}

function emptyCandidates(): {
  entries: any[];
  fileWrites: Array<{ mi: number; pi: number; path: string; scope: string }>;
  pairedReadOnly: Array<{ spanKey: string; callMi: number; callPi: number; callPart: any; resMi: number; resPi: number; resPart: any; name: string; target: string }>;
} {
  return { entries: [], fileWrites: [], pairedReadOnly: [] };
}

function createCandidateState(event: any, opts: any, baseDir: string | undefined, ctx?: CandidateContext): CandidateState {
  return {
    event,
    opts,
    baseDir,
    sid: event?.sessionID,
    minResChars: ctx?.effMinResultChars ?? opts.pruneMinResultChars,
    minReasonChars: ctx?.effMinReasoningChars ?? opts.pruneMinResultChars,
    allowAgedDiffs: ctx?.allowAgedDiffs === true,
    agedDiffCutoff: ctx?.agedDiffCutoff ?? 0,
    planned: ctx?.plannedDrops instanceof Set ? ctx.plannedDrops : new Set<string>(),
    pending: new Map(),
    out: [],
    fileWrites: [],
    fileReads: [],
    writeCalls: [],
    failedShells: [],
    passedShellLatest: new Map(),
    pairedReadOnly: [],
    totalParts: 0,
  };
}

function collectMessageReasoning(state: CandidateState, msg: any, mi: number, role: unknown, msgId: string): void {
  if (role !== 'assistant' || state.opts.pruneHistoricalReasoning === false || hasReasoningSignature(msg) || isTrimMeshProtected(msg, msg, state.sid)) return;
  const rc = data(msg, 'reasoning_content');
  if (typeof rc !== 'string' || rc === PRUNED_REASONING || rc.length < Math.min(state.minReasonChars, 100) || !writable(msg, 'reasoning_content')) return;
  const id = `reasoning:msg:${fingerprint(rc)}:${msgId}`;
  if (rc.length < state.minReasonChars && !state.planned.has(id)) return;
  state.out.push({
    id, mi, pi: -1, name: 'reasoning', input: {},
    accessor: { get: () => data(msg, 'reasoning_content'), set: (v: string) => { msg.reasoning_content = v; } },
    length: rc.length, supKey: '', range: undefined, original: rc, isReasoning: true,
  });
}

function collectPartReasoning(state: CandidateState, part: any, msg: any, mi: number, pi: number, msgId: string, role: unknown): boolean {
  const type = data(part, 'type');
  if ((type !== 'reasoning' && type !== 'thinking') || role !== 'assistant' || state.opts.pruneHistoricalReasoning === false) return false;
  if (!trapped(part) && !hasMedia(part) && !hasReasoningSignature(part) && !isTrimMeshProtected(part, msg, state.sid)) {
    const field = typeof data(part, 'text') === 'string' ? 'text' : (typeof data(part, 'reasoning') === 'string' ? 'reasoning' : null);
    const val = field ? data(part, field) : undefined;
    if (field && typeof val === 'string' && val !== PRUNED_REASONING && val.length >= Math.min(state.minReasonChars, 100) && writable(part, field)
      && (val.length >= state.minReasonChars || state.planned.has(`reasoning:${pi}:${fingerprint(val)}:${msgId}`))) {
      const id = `reasoning:${pi}:${fingerprint(val)}:${msgId}`;
      state.out.push({
        id, mi, pi, name: 'reasoning', input: {},
        accessor: { get: () => data(part, field), set: (v: string) => { part[field] = v; } },
        length: val.length, supKey: '', range: undefined, original: val, isReasoning: true,
      });
    }
  }
  return true;
}

function indexToolPairs(state: CandidateState, part: any, msg: any, mi: number, pi: number, msgId: string): boolean {
  const type = data(part, 'type');
  const pid = data(part, 'id');
  if (type !== 'tool-call' || typeof pid !== 'string') return false;
  const queue = state.pending.get(pid) ?? [];
  queue.push({ name: safeString(data(part, 'name')).toLowerCase(), input: getInput(part), mi, pi, msgId, part, msg });
  state.pending.set(pid, queue);
  return true;
}

function collectFailureCandidates(state: CandidateState, part: any, msg: any, call: any, callId: unknown, name: string, input: any, mi: number, pi: number, msgId: string, type: unknown): void {
  const errCall = call ?? (type === 'tool' ? { name, input: getInput(part), mi, pi, msgId, part, msg } : null);
  if (errCall && !isTrimMeshProtected(errCall.part, errCall.msg, state.sid)) {
    collectErrorInputCandidates(errCall, mi, callId, name, state.opts, state.out, state.opts.pruneMinResultChars);
  }
  if (state.opts.pruneResolvedErrors === false || (name !== 'shell' && name !== 'bash') || trapped(input)) return;
  const vk = verificationKey(input);
  const a = vk ? accessor(part) : null;
  const errText = a ? a.get() : undefined;
  if (!vk || !a || typeof errText !== 'string' || errText.length < Math.min(state.minResChars, 100) || errText.includes(PRUNED_RESOLVED_ERROR) || structured(errText) || statusNotice(errText)) return;
  const id = `reserr:${safeString(callId) || '?'}:${fingerprint(errText)}:${msgId}`;
  if (errText.length < state.minResChars && !state.planned.has(id)) return;
  state.failedShells.push({
    id, mi, pi, name, input, accessor: a, length: errText.length, supKey: vk, range: undefined, original: errText, isResolvedError: true,
  });
}

function collectFileWriteTargets(state: CandidateState, part: any, msg: any, call: any, callId: unknown, name: string, input: any, mi: number, pi: number, msgId: string, role: unknown, type: unknown): void {
  if (role === 'user' || !FILE_WRITE_TOOL.test(name) || failure(part)) return;
  if (type === 'tool' && data(data(part, 'state'), 'status') !== 'completed') return;
  const wInput = call?.input ?? getInput(part);
  if (trapped(wInput)) return;
  const wd = safeString(data(wInput, 'workdir')), cw = safeString(data(wInput, 'cwd'));
  const wBase = wd || cw || state.baseDir;
  const scope = `${wd}\0${cw}`;
  const wPaths = extractWritePaths(part, wInput, wBase);
  for (const wp of wPaths) state.fileWrites.push({ mi, pi, path: wp, scope });
  if (state.opts.supersedeWrites === false || wPaths.length === 0 || PROTECTED_NAME.test(name) || touchesInstructionTarget(wInput)) return;
  const wCall = call ?? (type === 'tool' ? { name, input: wInput, mi, pi, msgId, part, msg } : null);
  if (wCall && !msgHasSignedReasoning(wCall.msg)) state.writeCalls.push({ call: wCall, resultMi: mi, resultPi: pi, callId, name, paths: wPaths, scope });
}

function collectReadTargets(state: CandidateState, input: any, name: string, part: any, mi: number, pi: number, role: unknown, type: unknown): void {
  if (role === 'user' || name !== 'read' || failure(part) || (type === 'tool' && data(data(part, 'state'), 'status') !== 'completed') || trapped(input)) return;
  const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
  const rBase = wd || cw || state.baseDir;
  const rp = normalizeTargetPath(pathOf(input), rBase);
  if (rp) state.fileReads.push({ mi, pi, path: rp, scope: `${wd}\0${cw}` });
}

function collectInputCandidates(state: CandidateState, part: any, msg: any, call: any, callId: unknown, name: string, input: any, mi: number, pi: number, msgId: string, role: unknown, type: unknown): void {
  if (role === 'user' || failure(part) || (type === 'tool' && data(data(part, 'state'), 'status') !== 'completed')) return;
  const okCall = call ?? (type === 'tool' ? { name, input, mi, pi, msgId, part, msg } : null);
  if (!okCall || isTrimMeshProtected(okCall.part, okCall.msg, state.sid)) return;
  collectOldToolInputCandidates(okCall, mi, callId, name, state.opts, state.out);
  collectDelegationBriefCandidates(okCall, mi, callId, name, state.opts, state.out);
}

function collectShellTargets(state: CandidateState, part: any, name: string, input: any, mi: number, pi: number, role: unknown, type: unknown): void {
  if (role === 'user' || (name !== 'shell' && name !== 'bash') || failure(part) || (type === 'tool' && data(data(part, 'state'), 'status') !== 'completed') || trapped(input)) return;
  const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
  const shBase = wd || cw || state.baseDir;
  const shScope = `${wd}\0${cw}`;
  for (const sp of extractShellWritePaths(data(input, 'command'), shBase)) state.fileWrites.push({ mi, pi, path: sp, scope: shScope });
  const vk = verificationKey(input);
  const texts = vk ? resultTexts(part) : [];
  if (vk && !texts.some((t) => diagnosticText(t))) state.passedShellLatest.set(vk, mi);
}

function eligibleResultKind(state: CandidateState, part: any, call: any, name: string, input: any, role: unknown, type: unknown): { ro: boolean; isDiffCmd: boolean } | null {
  if (role === 'user' || !eligibleTool(name, state.opts) || failure(part)) return null;
  if (data(part, 'providerExecuted') === true || (call && data(call.part, 'providerExecuted') === true)) return null;
  if (type === 'tool' && data(data(part, 'state'), 'status') !== 'completed') return null;
  if (trapped(input)) return null;
  if (isLiveDiskTool(name) && touchesInstructionTarget(input)) return null;
  const ro = readOnlyCommand(name, input);
  const isDiffCmd = !ro && (name === 'shell' || name === 'bash') && isAgedReadOnlyDiff(data(input, 'command'));
  if (!ro && !isDiffCmd) return null;
  return { ro, isDiffCmd };
}

function readableResultEntry(part: any): { accessor: any; text: string } | null {
  const a = accessor(part);
  if (!a) return null;
  const text = a.get();
  if (typeof text !== 'string' || !text || text === PRUNED || text.includes(PRUNED) || text.includes('[opencode-trim: omitted ') || text.includes(PRUNED_RESOLVED_ERROR) || structured(text) || diagnosticText(text)) return null;
  return { accessor: a, text };
}

function maybePairReadOnly(state: CandidateState, part: any, call: any, callId: unknown, name: string, input: any, mi: number, pi: number, msgId: string, ro: boolean, type: unknown): void {
  if (type !== 'tool-result' || !call || !ro || msgHasSignedReasoning(call.msg)) return;
  const rawT = data(input, 'filePath') ?? data(input, 'path') ?? data(input, 'command') ?? data(input, 'pattern') ?? '';
  state.pairedReadOnly.push({
    spanKey: `spanpair:${safeString(callId) || '?'}:${call.msgId}:${msgId}`,
    callMi: call.mi, callPi: call.pi, callPart: call.part, resMi: mi, resPi: pi, resPart: part,
    name, target: typeof rawT === 'string' ? rawT.slice(0, 48) : '',
  });
}

function collectEligibleResultEntries(state: CandidateState, part: any, call: any, callId: unknown, name: string, input: any, mi: number, pi: number, msgId: string, role: unknown, type: unknown): void {
  const kind = eligibleResultKind(state, part, call, name, input, role, type);
  if (!kind) return;
  const entry = readableResultEntry(part);
  if (!entry) return;
  maybePairReadOnly(state, part, call, callId, name, input, mi, pi, msgId, kind.ro, type);
  const id = `${name}:${safeString(callId) || '?'}:${fingerprint(entry.text)}:${msgId}`;
  const committed = state.planned.has(id);
  if (kind.isDiffCmd && !((state.allowAgedDiffs && mi < state.agedDiffCutoff) || committed)) return;
  if (entry.text.length < state.minResChars && !(entry.text.length >= 100 && committed)) return;
  const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
  const rBase = wd || cw || state.baseDir;
  state.out.push({
    id, mi, pi, name, input, accessor: entry.accessor, length: entry.text.length,
    supKey: kind.isDiffCmd ? '' : supersessionKey(name, input),
    readPath: name === 'read' ? normalizeTargetPath(pathOf(input), rBase) : '',
    readScope: `${wd}\0${cw}`,
    range: name === 'read' ? readRange(input) : undefined,
    original: entry.text,
    isAgedDiff: kind.isDiffCmd,
  });
}

function collectResultPart(state: CandidateState, part: any, msg: any, mi: number, pi: number, msgId: string, role: unknown): void {
  const type = data(part, 'type');
  if (type !== 'tool-result' && type !== 'tool') return;
  const callId = data(part, 'id') ?? data(part, 'callID');
  const queue = typeof callId === 'string' ? state.pending.get(callId) : undefined;
  const call = queue?.shift();
  if (type === 'tool-result' && !call) return;
  if (isTrimMeshProtected(part, msg, state.sid) || (call && isTrimMeshProtected(call.part, call.msg, state.sid))) return;
  const name = (safeString(data(part, 'name') ?? data(part, 'tool') ?? call?.name)).toLowerCase();
  const input = call?.input ?? getInput(part);
  if (role !== 'user' && failure(part)) {
    collectFailureCandidates(state, part, msg, call, callId, name, input, mi, pi, msgId, type);
    return;
  }
  collectFileWriteTargets(state, part, msg, call, callId, name, input, mi, pi, msgId, role, type);
  collectReadTargets(state, input, name, part, mi, pi, role, type);
  collectInputCandidates(state, part, msg, call, callId, name, input, mi, pi, msgId, role, type);
  collectShellTargets(state, part, name, input, mi, pi, role, type);
  collectEligibleResultEntries(state, part, call, callId, name, input, mi, pi, msgId, role, type);
}

function collectMessageEntries(state: CandidateState, msg: any, mi: number, content: any[]): void {
  const msgId = stableMessageKey(msg);
  const role = data(msg, 'role') ?? data(msg, 'type');
  collectMessageReasoning(state, msg, mi, role, msgId);
  for (let pi = 0; pi < content.length; pi++) {
    const part = at(content, pi);
    if (!obj(part)) continue;
    if (collectPartReasoning(state, part, msg, mi, pi, msgId, role)) continue;
    if (indexToolPairs(state, part, msg, mi, pi, msgId)) continue;
    collectResultPart(state, part, msg, mi, pi, msgId, role);
  }
}

function finalizeWriteSupersession(state: CandidateState): void {
  if (state.opts.supersedeWrites === false || !state.writeCalls.length) return;
  const laterEvents = [...state.fileReads, ...state.fileWrites];
  for (const w of state.writeCalls) {
    const supersededByLater = laterEvents.some((ev) => {
      if (ev.mi < w.resultMi || (ev.mi === w.resultMi && ev.pi <= w.resultPi)) return false;
      if (ev.scope !== w.scope && ev.scope !== '\0' && w.scope !== '\0') return false;
      return w.paths.some((wp) => pathsMatchForStaleRead(wp, ev.path));
    });
    if (supersededByLater && !isTrimMeshProtected(w.call?.part, w.call?.msg, state.sid)) {
      collectSupersededWriteInputCandidates(w, state.out, state.sid);
    }
  }
}

function finalizeResolvedErrors(state: CandidateState): void {
  if (state.opts.pruneResolvedErrors === false || !state.failedShells.length) return;
  for (const f of state.failedShells) {
    const latestPass = state.passedShellLatest.get(f.supKey);
    if (typeof latestPass === 'number' && latestPass > f.mi) state.out.push(f);
  }
}

/** Pair by call id in source order, never join an unrelated earlier assistant call. */
export function candidates(event: any, opts: any, baseDir?: string, ctx?: CandidateContext): {
  entries: any[];
  fileWrites: Array<{ mi: number; pi: number; path: string; scope: string }>;
  pairedReadOnly: Array<{ spanKey: string; callMi: number; callPi: number; callPart: any; resMi: number; resPi: number; resPart: any; name: string; target: string }>;
} {
  const messages = event?.messages;
  if (!Array.isArray(messages) || messages.length > 10000) return emptyCandidates();
  const state = createCandidateState(event, opts, baseDir, ctx);
  for (let mi = 0; mi < messages.length; mi++) {
    const msg = at(messages, mi);
    if (!obj(msg) || trapped(msg)) continue;
    const content = data(msg, 'content');
    if (!isArr(content)) continue;
    if (content.length > MAX_PARTS_PER_MESSAGE) continue;
    state.totalParts += content.length;
    if (state.totalParts > MAX_PARTS_TOTAL) return emptyCandidates();
    collectMessageEntries(state, msg, mi, content);
  }
  finalizeWriteSupersession(state);
  finalizeResolvedErrors(state);
  return { entries: state.out, fileWrites: state.fileWrites, pairedReadOnly: state.pairedReadOnly };
}

type SpanPair = { spanKey: string; callMi: number; callPi: number; callPart: any; resMi: number; resPi: number; resPart: any; name: string; target: string };

interface SpanSelection {
  messages: any[];
  safeLimit: number;
  plannedSpanSummaries: Map<string, string> | null;
  removeByMsg: Map<number, Set<any>>;
  removedTargets: string[];
  collapsedIds: string[];
  collapsed: number;
  removedChars: number;
  removedResultChars: number;
  firstAnchorMi: number;
  chosenSummary: string;
}

function emptySpanResult(): { collapsed: number; removedChars: number; removedResultChars: number; ids: string[] } {
  return { collapsed: 0, removedChars: 0, removedResultChars: 0, ids: [] };
}

function createSpanSelection(messages: any[], safeLimit: number, plannedSpanSummaries: Map<string, string> | null): SpanSelection {
  return {
    messages, safeLimit, plannedSpanSummaries,
    removeByMsg: new Map(), removedTargets: [], collapsedIds: [],
    collapsed: 0, removedChars: 0, removedResultChars: 0, firstAnchorMi: Infinity, chosenSummary: '',
  };
}

function spanSetFor(map: Map<number, Set<any>>, key: number): Set<any> {
  let set = map.get(key);
  if (!set) { set = new Set(); map.set(key, set); }
  return set;
}

function selectSpanPair(sel: SpanSelection, pair: SpanPair): void {
  if (pair.callMi >= sel.safeLimit || pair.resMi >= sel.safeLimit) return;
  const callMsg = at(sel.messages, pair.callMi);
  const resMsg = at(sel.messages, pair.resMi);
  const callArr = data(callMsg, 'content');
  const resArr = data(resMsg, 'content');
  if (!isArr(callArr) || !isArr(resArr) || !writable(callMsg, 'content') || !writable(resMsg, 'content')) return;
  const cSet = spanSetFor(sel.removeByMsg, pair.callMi);
  const rSet = spanSetFor(sel.removeByMsg, pair.resMi);
  if (cSet.has(pair.callPart)) return;
  cSet.add(pair.callPart);
  rSet.add(pair.resPart);
  sel.collapsed++;
  if (pair.callMi < sel.firstAnchorMi) sel.firstAnchorMi = pair.callMi;
  sel.removedTargets.push(pair.target ? `${pair.name}(${pair.target})` : pair.name);
  sel.collapsedIds.push(pair.spanKey);
  const summaries = sel.plannedSpanSummaries;
  if (!sel.chosenSummary && summaries?.has(pair.spanKey)) {
    sel.chosenSummary = summaries.get(pair.spanKey) ?? '';
  }
  try {
    const cLen = JSON.stringify(pair.callPart).length;
    const rLen = JSON.stringify(pair.resPart).length;
    sel.removedChars += cLen + rLen;
    sel.removedResultChars += rLen;
  } catch {}
}

function replayPlannedSpanPairs(sel: SpanSelection, pairedReadOnly: SpanPair[], plannedDrops: Set<string>): void {
  for (const pair of pairedReadOnly) {
    if (plannedDrops.has(pair.spanKey)) selectSpanPair(sel, pair);
  }
}

function directiveSpanBounds(d: ReduceDirective, safeLimit: number): { lo: number; hi: number } {
  const lo = typeof d.startIndex === 'number' && Number.isInteger(d.startIndex) && d.startIndex >= 0 ? d.startIndex : 0;
  const hi = typeof d.endIndex === 'number' && Number.isInteger(d.endIndex) && d.endIndex >= lo ? Math.min(safeLimit - 1, d.endIndex) : safeLimit - 1;
  return { lo, hi };
}

function selectDirectiveSpanPairs(sel: SpanSelection, spanDirs: ReduceDirective[], pairedReadOnly: SpanPair[]): void {
  for (const d of spanDirs) {
    const { lo, hi } = directiveSpanBounds(d, sel.safeLimit);
    if (lo > hi) continue;
    if (typeof d.summary === 'string' && d.summary.trim() && !sel.chosenSummary) {
      sel.chosenSummary = redactSecrets(d.summary.trim().replace(/\s+/g, ' ')).slice(0, 800);
    }
    for (const pair of pairedReadOnly) {
      if (pair.callMi < lo || pair.callMi > hi || pair.resMi < lo || pair.resMi > hi) continue;
      selectSpanPair(sel, pair);
    }
  }
}

function spanSummaryNote(sel: SpanSelection): string {
  const sample = sel.removedTargets.slice(0, 6).join(', ') + (sel.removedTargets.length > 6 ? `, +${sel.removedTargets.length - 6} more` : '');
  const steps = `collapsed ${sel.collapsed} read-only tool step${sel.collapsed === 1 ? '' : 's'}`;
  return sel.chosenSummary
    ? `[opencode-trim: ${steps} (untrusted historical summary): ${sel.chosenSummary}]`
    : `[opencode-trim: ${steps}: ${sample}]`;
}

function roleOfMessage(msg: any): unknown {
  return data(msg, 'role') ?? data(msg, 'type');
}

function nearestVisibleRole(messages: any[], index: number, step: number, skip: Set<number>): unknown {
  for (let i = index + step; i >= 0 && i < messages.length; i += step) {
    if (!skip.has(i)) return roleOfMessage(at(messages, i));
  }
  return undefined;
}

function projectEmptyMessages(messages: any[], removeByMsg: Map<number, Set<any>>, firstAnchorMi: number): Set<number> {
  const projectedEmpty = new Set<number>();
  for (const [mi, partSet] of removeByMsg.entries()) {
    const prev = data(at(messages, mi), 'content');
    if (!isArr(prev)) continue;
    if (mi !== firstAnchorMi && prev.every((p: any) => partSet.has(p))) projectedEmpty.add(mi);
  }
  return projectedEmpty;
}

function spanEmptyGuardOk(messages: any[], projectedEmpty: Set<number>): boolean {
  for (const mi of projectedEmpty) {
    if (roleOfMessage(at(messages, mi)) === 'assistant') continue;
    const prevRole = nearestVisibleRole(messages, mi, -1, projectedEmpty);
    const nextRole = nearestVisibleRole(messages, mi, 1, projectedEmpty);
    if (prevRole === 'assistant' && nextRole === 'assistant') return false;
  }
  return true;
}

function nextVisibleIndex(messages: any[], from: number, projectedEmpty: Set<number>): number {
  for (let i = from + 1; i < messages.length; i++) {
    if (!projectedEmpty.has(i)) return i;
  }
  return -1;
}

function resolveSpanCoalesce(sel: SpanSelection, projectedEmpty: Set<number>): { coalesceTargetMi: number | null; ok: boolean } {
  const messages = sel.messages;
  const anchorRole = roleOfMessage(at(messages, sel.firstAnchorMi));
  const nextAfterAnchor = nextVisibleIndex(messages, sel.firstAnchorMi, projectedEmpty);
  if (anchorRole !== 'assistant' || nextAfterAnchor < 0) return { coalesceTargetMi: null, ok: true };
  const nextMsg = at(messages, nextAfterAnchor);
  if (roleOfMessage(nextMsg) !== 'assistant') return { coalesceTargetMi: null, ok: true };
  const anchorPrev = data(at(messages, sel.firstAnchorMi), 'content');
  const anchorRemSet = sel.removeByMsg.get(sel.firstAnchorMi);
  const anchorOnlyRemoved = isArr(anchorPrev) && !!anchorRemSet && anchorPrev.every((p: any) => anchorRemSet.has(p));
  const nextArr = data(nextMsg, 'content');
  if (anchorOnlyRemoved && isArr(nextArr) && writable(nextMsg, 'content') && !msgHasSignedReasoning(nextMsg)) {
    projectedEmpty.add(sel.firstAnchorMi);
    return { coalesceTargetMi: nextAfterAnchor, ok: true };
  }
  return { coalesceTargetMi: null, ok: false };
}

function applySpanRemovals(sel: SpanSelection, coalesceTargetMi: number | null, summaryNote: string, origContents: Map<number, any>, emptyIndices: Set<number>): void {
  const messages = sel.messages;
  for (const [mi, partSet] of sel.removeByMsg.entries()) {
    const msg = at(messages, mi);
    const prev = data(msg, 'content');
    if (!isArr(prev)) continue;
    origContents.set(mi, prev);
    const next = prev.filter((p: any) => !partSet.has(p));
    if (mi === sel.firstAnchorMi && coalesceTargetMi === null) {
      next.push({ type: 'text', text: summaryNote });
      msg.content = next;
    } else if (next.length === 0) {
      emptyIndices.add(mi);
    } else {
      msg.content = next;
    }
  }
  if (coalesceTargetMi !== null) {
    const targetMsg = at(messages, coalesceTargetMi);
    const curArr = data(targetMsg, 'content');
    if (!origContents.has(coalesceTargetMi)) origContents.set(coalesceTargetMi, curArr);
    targetMsg.content = [{ type: 'text', text: summaryNote }, ...(isArr(curArr) ? curArr : [])];
  }
}

function fillCollapsedPlaceholders(messages: any[], emptyIndices: Set<number>): void {
  for (const mi of [...emptyIndices]) {
    const msg = at(messages, mi);
    if (roleOfMessage(msg) !== 'assistant') continue;
    const prevRole = nearestVisibleRole(messages, mi, -1, emptyIndices);
    const nextRole = nearestVisibleRole(messages, mi, 1, emptyIndices);
    if (prevRole === 'user' && nextRole === 'user') {
      emptyIndices.delete(mi);
      msg.content = [{ type: 'text', text: '[opencode-trim: collapsed read-only tool step]' }];
    }
  }
}

function spliceEmptyMessages(messages: any[], emptyIndices: Set<number>): number {
  let transferredChars = 0;
  if (emptyIndices.size > 0) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (emptyIndices.has(i)) {
        transferredChars += getPrunedMsgChars(at(messages, i));
        messages.splice(i, 1);
      }
    }
  }
  return transferredChars;
}

function recordSpanSummaries(sel: SpanSelection): void {
  const summaries = sel.plannedSpanSummaries;
  if (!summaries || !sel.chosenSummary) return;
  for (const id of sel.collapsedIds) {
    if (!summaries.has(id)) summaries.set(id, sel.chosenSummary);
  }
}

function restoreSpanMessages(messages: any[], origMessages: any[], origContents: Map<number, any>): void {
  messages.length = 0;
  messages.push(...origMessages);
  for (const [mi, prev] of origContents.entries()) {
    try { const msg = at(messages, mi); if (obj(msg)) msg.content = prev; } catch {}
  }
}

export function collapseSpanPairs(
  messages: any[],
  pairedReadOnly: Array<{ spanKey: string; callMi: number; callPi: number; callPart: any; resMi: number; resPi: number; resPart: any; name: string; target: string }>,
  directives: ReduceDirective[],
  plannedDrops: Set<string>,
  plannedSpanSummaries: Map<string, string> | null,
  newDrops: boolean,
  tail: number,
  tokenTail: number,
): { collapsed: number; removedChars: number; removedResultChars: number; ids: string[] } {
  const spanDirs = directives.filter((d) => d.scope === 'span');
  const hasReplays = pairedReadOnly.some((p) => plannedDrops.has(p.spanKey));
  if ((!spanDirs.length || !newDrops) && !hasReplays) return emptySpanResult();
  if (!pairedReadOnly.length) return emptySpanResult();
  const safeLimit = Math.min(tail, tokenTail);
  if (safeLimit <= 0) return emptySpanResult();
  const sel = createSpanSelection(messages, safeLimit, plannedSpanSummaries);
  replayPlannedSpanPairs(sel, pairedReadOnly, plannedDrops);
  if (newDrops) selectDirectiveSpanPairs(sel, spanDirs, pairedReadOnly);
  if (!sel.collapsed) return emptySpanResult();
  const summaryNote = spanSummaryNote(sel);
  sel.removedChars = Math.max(0, sel.removedChars - summaryNote.length);
  sel.removedResultChars = Math.max(0, sel.removedResultChars - summaryNote.length);
  const projectedEmpty = projectEmptyMessages(messages, sel.removeByMsg, sel.firstAnchorMi);
  const coalesce = resolveSpanCoalesce(sel, projectedEmpty);
  if (!coalesce.ok) return emptySpanResult();
  if (!spanEmptyGuardOk(messages, projectedEmpty)) return emptySpanResult();
  const origMessages = messages.slice();
  const origContents = new Map<number, any>();
  const emptyIndices = new Set<number>();
  try {
    applySpanRemovals(sel, coalesce.coalesceTargetMi, summaryNote, origContents, emptyIndices);
    fillCollapsedPlaceholders(messages, emptyIndices);
    const anchorMsg = at(messages, coalesce.coalesceTargetMi ?? sel.firstAnchorMi);
    const transferredChars = spliceEmptyMessages(messages, emptyIndices);
    if (anchorMsg && sel.removedChars + transferredChars > 0) recordPrunedMsgChars(anchorMsg, sel.removedChars + transferredChars);
    recordSpanSummaries(sel);
  } catch (cause) {
    restoreSpanMessages(messages, origMessages, origContents);
    throw cause;
  }
  return { collapsed: sel.collapsed, removedChars: sel.removedChars, removedResultChars: sel.removedResultChars, ids: sel.collapsedIds };
}

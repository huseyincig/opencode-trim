import { applyCustomRules, applyLineFilters, isProtectedCommand, programOf } from "./filters.ts";
import { compressPassingTests } from "./runners.ts";
import { FAMILIES } from "./families/index.ts";
import { gitSubcommands, hasTopLevelChain, shellWords, skipPrefixWords, splitSegments } from "./git.ts";
import { FAILURE as D_FAILURE, WARNING as D_WARNING, STACK, SUCCESS_ROW, extractDiagnosticManifest, manifestPreserved, hasFailureText, isDiagnosticLine, isExitNotice, hasNonZeroExitCode } from "./diagnostics.ts";
import { SUMMARY, importantLine as important, normalizeTerminalText, resolveProgram, stripAnsi, tokenizeCommand } from "./terminal.ts";
import {
  applyStructuralCleaners,
  collapseRepetitionLoops,
  collapseStackTraces,
  collapseTablePadding,
  deduplicateConsecutive,
  filterDebugLogs,
  foldTemplateRuns,
  scrubBlobs,
} from "./cleaners.ts";
import { looksStructured } from "./structured.ts";

export {
  stripAnsi,
  normalizeTerminalText,
  tokenizeCommand,
  resolveProgram,
  deduplicateConsecutive,
  scrubBlobs,
  filterDebugLogs,
  collapseStackTraces,
  collapseTablePadding,
  collapseRepetitionLoops,
  foldTemplateRuns,
  looksStructured,
};

export type CompressionStatus = "unchanged" | "compacted" | "protected" | "bypassed";
export type CompressionLossiness = "lossless" | "diagnostic-preserving";

export interface CompressionResult {
  text: any;
  changed: boolean;
  reason?: string;
  status?: CompressionStatus;
  lossiness?: CompressionLossiness;
  beforeChars?: number;
  afterChars?: number;
}
export interface CompressionCacheStats {
  hits: number;
  misses: number;
  entries: number;
  chars: number;
}

const FAILURE = D_FAILURE;
const WARN = D_WARNING;
const hasSignal = (text: string): boolean => FAILURE.test(text) || WARN.test(text) || /exit\s*(?:code|status)|\btim(?:ed\s+out|eout)\b/i.test(text) || isExitNotice(text);

const MAX_LRU_ENTRIES = 128;
const MAX_LRU_CHARS = 512_000;
const MAX_CACHEABLE_INPUT = 200_000;
const compressionLru = new Map();
let lruChars = 0;
let lruHits = 0;
let lruMisses = 0;

export function clearCompressionCache(): void {
  compressionLru.clear();
  lruChars = 0;
  lruHits = 0;
  lruMisses = 0;
}

export function compressionCacheStats(): CompressionCacheStats {
  return { hits: lruHits, misses: lruMisses, entries: compressionLru.size, chars: lruChars };
}

function lruKey(command: string, exitCode: number | undefined, externalFailureNotice: boolean, options: any, text: string): string | null {
  if (!options || text.length > MAX_CACHEABLE_INPUT || options.filterRules?.length) return null;
  return `${command}\u001f${exitCode ?? ""}\u001f${externalFailureNotice ? 1 : 0}\u001f${options.minOutputChars}:${options.maxOutputLines}:${options.maxOutputChars}:${options.minSavingsRatio}\u001f${text}`;
}

function lruGet(key: string | null): CompressionResult | undefined {
  if (key === null) return undefined;
  const cached = compressionLru.get(key);
  if (cached !== undefined) {
    compressionLru.delete(key);
    compressionLru.set(key, cached);
    lruHits++;
    return cached as CompressionResult;
  }
  lruMisses++;
  return undefined;
}

function lruStore(key: string | null, res: CompressionResult): void {
  if (key === null || !res || typeof res.text !== "string") return;
  const cost = key.length + res.text.length;
  if (cost > MAX_LRU_CHARS) return;
  while ((lruChars + cost > MAX_LRU_CHARS || compressionLru.size >= MAX_LRU_ENTRIES) && compressionLru.size > 0) {
    const oldest = compressionLru.keys().next().value as string;
    const oldVal = compressionLru.get(oldest);
    lruChars -= oldest.length + (oldVal?.text?.length ?? 0);
    compressionLru.delete(oldest);
  }
  compressionLru.set(key, { ...res });
  lruChars += cost;
}

const GIT_KIND = new Set(["status", "diff", "log", "show", "fetch", "pull", "push", "branch"]);
function kind(command: string, output: string): string {
  const cmd0 = String(command ?? "").toLowerCase();
  const gitSubs = gitSubcommands(cmd0);
  if (gitSubs.some(function (sub) { return GIT_KIND.has(sub); })) return "git";
  // Other git subcommands (remote, grep, ls-files, tag, stash, reflog...) are listings:
  // ignore git segments so they are not treated as build output or line-selected.
  const cmd = gitSubs.length
    ? splitSegments(cmd0).filter(function (seg) { return !gitSubcommands(seg).length; }).join(";")
    : cmd0;
  // Classify by the real program of each top-level segment (plus its first words), never by
  // arbitrary argument tokens: `grep npm build.log` / `echo npm install` are not builds.
  const heads = splitSegments(cmd).map(programHead).filter(Boolean);
  const any = (re: RegExp): boolean => heads.some((h: string) => re.test(h));
  if (any(/^(?:pytest|python\S*\s+-m\s+pytest)(?:\s|$)/) || /^=+ (?:FAILURES|ERRORS|short test summary info) =+/m.test(output)) return "pytest";
  if (any(/^(?:vitest|jest|npm\s+test|pnpm\s+test|bun\s+test)(?:\s|$)/) || /^\s*(?:Test Files|Test Suites:|Tests:)\s+\d+/m.test(output)) return "test";
  if (any(/^(?:cargo|rustc|tsc|eslint|biome|ruff|go|gradle|make|xcodebuild|npm|pnpm|yarn|bun|npx|bunx|git)(?:\s|$)/)) return "build";
  return "generic";
}
/** First words of a segment starting at its actual program: prefix wrappers and npx/bunx runners skipped. */
function programHead(segment: string): string {
  const words = shellWords(segment).slice(0, 48);
  let i = skipPrefixWords(words);
  const base = (w: unknown): string => (String(w ?? "").replace(/\\/g, "/").split("/").at(-1) ?? "").replace(/\.(?:exe|cmd)$/i, "").toLowerCase();
  if (i >= words.length) return "";
  const first = base(words[i]);
  if ((first === "npx" || first === "bunx") && i + 1 < words.length) {
    const next = words.slice(i + 1).filter(w => !w.startsWith("-"))[0];
    if (next) return base(next) + " " + words.slice(i + 2).join(" ").toLowerCase();
  }
  return [first, ...words.slice(i + 1, i + 3).map(w => w.toLowerCase())].join(" ");
}
function withContext(lines: string[], indices: number[], before: number, after: number, maxLines: number): number[] {
  const want = new Set<number>();
  for (const idx of indices) {
    for (let j = Math.max(0, idx - before); j <= Math.min(lines.length - 1, idx + after); j++) want.add(j);
  }
  // Take earliest and latest signals when above budget; always disclose omissions.
  const selected = [...want].sort((a,b) => a-b);
  if (selected.length <= maxLines) return selected;
  const front = Math.ceil(maxLines * 0.65), back = maxLines - front;
  return [...new Set([...selected.slice(0, front), ...selected.slice(-back)])].sort((a,b)=>a-b);
}
function renderSelection(lines: string[], indices: number[]): string {
  const out = []; let previous = -1;
  for (const idx of indices) {
    const omitted = idx - previous - 1;
    if (omitted) out.push(`[${omitted} lines omitted]`);
    out.push(lines[idx]); previous = idx;
  }
  if (previous < lines.length - 1) out.push(`[${lines.length - previous - 1} lines omitted]`);
  return out.join("\n");
}
const meaningful = important;
function diagnosticIndices(lines: string[], cmdKind: string, failed: boolean, maxLines: number): number[] {
  const signal = [];
  for (let i=0;i<lines.length;i++) {
    if (meaningful(lines[i]) || (/^\s*(?:={3,}|-{3,}|#{3,})\s*(?:fail|error|summary|warn)/i.test(lines[i]))) signal.push(i);
  }
  const head = cmdKind === "generic" ? 8 : 5;
  const tail = failed ? 22 : 12;
  for (let i=0;i<Math.min(head,lines.length);i++) signal.push(i);
  for (let i=Math.max(0,lines.length-tail);i<lines.length;i++) signal.push(i);
  if (!signal.length) return [];
  return withContext(lines, [...new Set(signal)].sort((a,b)=>a-b), failed ? 2 : 1, failed ? 4 : 1, maxLines);
}
function cutToChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  // Keep both beginning and tail; do not call this on a failure with unsaved diagnostics.
  let head = Math.floor(maxChars * 0.38), tail = Math.floor(maxChars * 0.52);
  // Never split a UTF-16 surrogate pair at either cut point.
  const isHigh = (i: number): boolean => { const c = text.charCodeAt(i); return c >= 0xd800 && c <= 0xdbff; };
  const isLow = (i: number): boolean => { const c = text.charCodeAt(i); return c >= 0xdc00 && c <= 0xdfff; };
  if (head > 0 && isHigh(head - 1)) head--;
  if (tail > 0 && isLow(text.length - tail)) tail--;
  return `${text.slice(0,head)}\n[${text.length-head-tail} characters omitted]\n${tail ? text.slice(text.length - tail) : ""}`;
}
export function failedExit(exitCode: number | undefined, output: string): boolean {
  if (typeof exitCode === "number") return exitCode !== 0;
  // Delegate exit-notice parsing to the canonical diagnostics implementation so
  // bracketed, colonless, "status", negative, and compound non-zero codes are all recognized.
  if (hasNonZeroExitCode(output)) return true;
  return /\b(?:command failed|ELIFECYCLE|npm error)\b/i.test(output);
}

type SelectionResult = { candidate: string } | { reason: string };

/** Generic signal selection and output-cap enforcement for non-family output. */
function selectOutput(lines: string[], compacted: string, normalized: string, failed: boolean, allowSelection: boolean, cmdKind: string, options: any): SelectionResult {
  let candidate = compacted;
  if (allowSelection && (lines.length > options.maxOutputLines || compacted.length > options.maxOutputChars)) {
    const indices = diagnosticIndices(lines, cmdKind, failed, options.maxOutputLines);
    if (!indices.length) return { reason: "no-signals" };
    candidate = renderSelection(lines, indices);
    if (candidate.split("\n").length > options.maxOutputLines) {
      const markerCount = Math.max(0, candidate.split("\n").length - indices.length);
      const tighterBudget = Math.max(1, options.maxOutputLines - markerCount);
      const tighterIndices = diagnosticIndices(lines, cmdKind, failed, tighterBudget);
      const tighterCandidate = tighterIndices.length ? renderSelection(lines, tighterIndices) : candidate;
      if (tighterCandidate.split("\n").length <= options.maxOutputLines) candidate = tighterCandidate;
      else return { reason: "cap-exceeded" };
    }
    if (candidate.length > options.maxOutputChars) {
      // For failure, never discard diagnostics by arbitrary character truncation.
      if (failed || FAILURE.test(normalized)) return { reason: "diagnostic-protected" };
      candidate = cutToChars(candidate, options.maxOutputChars);
    }
  }
  // Without line selection nothing may bring the result above the output caps.
  if (!allowSelection && (candidate.split("\n").length > options.maxOutputLines || candidate.length > options.maxOutputChars)) {
    return { reason: "cap-exceeded" };
  }
  return { candidate };
}

/** Every failure, warning, stack frame, exit code and summary line from the original must survive. */
function preservesImportant(original: string, candidate: string, limit: number = 400, failClosed: boolean = false): boolean {
  const cleanOriginal = stripAnsi(original);
  const manifest = extractDiagnosticManifest(cleanOriginal, { maxImportant: limit, excludeSuccessAnchors: true });
  if (!manifestPreserved(manifest, candidate, { failClosedOnOverflow: failClosed })) return false;
  let checked = 0;
  for (const line of cleanOriginal.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (important(line)) {
      if (checked >= limit) { if (failClosed) return false; break; }
      checked++;
      if (!candidate.includes(trimmed)) return false;
    }
  }
  return true;
}

function acceptCandidate(original: string, candidate: string | null | undefined, ctx: any, options: any, reason: string): CompressionResult | null {
  if (typeof candidate !== "string" || !candidate) return null;
  if (candidate === original) return null;
  if (candidate.length > options.maxOutputChars) return null;
  if (candidate.split("\n").length > options.maxOutputLines) return null;
  if (!preservesImportant(original, candidate, ctx.failed ? 5000 : 400, ctx.failed)) return null;
  if (ctx.failed && !ctx.externalFailureNotice && !hasSignal(candidate)) return null;
  // Failure-preserving guard: a nonzero exit never accepts a family candidate that loses
  // the failure evidence or the exit notice the original carried.
  if (ctx.failed) {
    if (hasFailureText(original) && !hasFailureText(candidate)) return null;
    if (isExitNotice(original) && !isExitNotice(candidate)) return null;
  }
  if (candidate.length >= original.length * (1 - options.minSavingsRatio)) return null;
  const losslessFamily = reason === "family:find";
  return {
    text: candidate,
    changed: true,
    reason,
    status: "compacted",
    lossiness: losslessFamily ? "lossless" : "diagnostic-preserving",
    beforeChars: original.length,
    afterChars: candidate.length,
  };
}

export function compressionStatusOf(res: CompressionResult | null | undefined): CompressionStatus {
  if (!res) return "bypassed";
  if (res.status) return res.status;
  if (res.changed) return "compacted";
  if (res.reason === "protected-command" || res.reason === "structured" || res.reason === "diagnostic-protected" || res.reason === "failure-protected" || res.reason === "exit-protected" || res.reason === "summary-protected") return "protected";
  if (res.reason === "non-text" || res.reason === "scan-limit") return "bypassed";
  return "unchanged";
}

function rejectEarlyCompress(command: string, text: any, options: any): string | null {
  if (typeof text !== "string") return "non-text";
  const beforeChars = text.length;
  if (beforeChars < options.minOutputChars) return "short";
  if (beforeChars > options.maxInputScanChars) return "scan-limit";
  if (isProtectedCommand(command)) return "protected-command";
  const ansiStripped = (text.includes("\x1b") || text.includes("\x08") || text.includes("\r")) ? normalizeTerminalText(text) : text;
  if (looksStructured(ansiStripped) || ansiStripped.includes("\u0000") || /[\x01-\x07\x0b\x0c\x0e-\x1f\x7f]/.test(ansiStripped)) return "structured";
  return null;
}

function tryFamilyCompression(
  work: string,
  originalText: string,
  customDropped: number,
  chained: boolean,
  ctx: any,
  options: any,
): CompressionResult | null {
  if (chained) return null;
  for (const family of FAMILIES) {
    let matched = false;
    try { matched = family.match(ctx) === true; } catch { matched = false; }
    if (!matched) continue;
    let candidate;
    try { candidate = family.compress(work, ctx); } catch { candidate = null; }
    const accepted = acceptCandidate(work, candidate, ctx, options, `family:${family.id}`);
    if (accepted && (!customDropped || accepted.text.length < originalText.length * (1 - options.minSavingsRatio))) {
      return accepted;
    }
  }
  return null;
}

function rejectGenericCandidate(
  lines: string[],
  normalized: string,
  candidate: string,
  originalText: string,
  failed: boolean,
  externalFailureNotice: boolean,
  options: any,
): string | null {
  const importantLines = lines.filter(important);
  if (importantLines.some((line: string) => !candidate.includes(line))) return "diagnostic-protected";
  if (FAILURE.test(normalized) && !FAILURE.test(candidate)) return "failure-protected";
  if (failed && !externalFailureNotice && !hasSignal(candidate) && !/(?:exit|failed)/i.test(candidate)) return "exit-protected";
  const allDiagnostics = lines.filter((line: string) => FAILURE.test(line) || STACK.test(line) || (!SUCCESS_ROW.test(line) && isDiagnosticLine(line)));
  if (allDiagnostics.length > options.maxOutputLines && allDiagnostics.some((line: string) => !candidate.includes(line))) {
    return "diagnostic-overflow";
  }
  const originalSummary = lines.filter((line: string) => SUMMARY.test(line));
  if (originalSummary.length && !originalSummary.some((line: string) => candidate.includes(line))) return "summary-protected";
  if (candidate.length >= originalText.length * (1 - options.minSavingsRatio)) return "insufficient-savings";
  return null;
}

export function compressOutput({ command = "", text, exitCode, options, externalFailureNotice = false }: { command?: string; text: any; exitCode?: number; options: any; externalFailureNotice?: boolean }): CompressionResult {
  const earlyReason = rejectEarlyCompress(command, text, options);
  if (earlyReason) return { text, changed: false, reason: earlyReason };
  const beforeChars = text.length;
  const cacheKey = lruKey(command, exitCode, externalFailureNotice, options, text);
  const cached = lruGet(cacheKey);
  if (cached !== undefined) return { ...cached };
  const memo = (res: CompressionResult): CompressionResult => {
    lruStore(cacheKey, res);
    return res;
  };
  const failed = failedExit(exitCode, text);
  const tokens = tokenizeCommand(command);
  const chained = hasTopLevelChain(command);
  const ctx = Object.freeze({
    command, tokens, program: chained ? "" : resolveProgram(tokens), failed,
    exitCode: typeof exitCode === "number" ? exitCode : undefined,
    externalFailureNotice: externalFailureNotice === true,
    head: text.slice(0, 4096), options,
  });
  let work = text, customDropped = 0;
  if (!chained && options.filterRules?.length) {
    const custom = applyCustomRules([ctx.program, programOf(command)], stripAnsi(text), options);
    if (custom.dropped) { work = custom.text; customDropped = custom.dropped; }
  }
  const familyResult = tryFamilyCompression(work, text, customDropped, chained, ctx, options);
  if (familyResult) return memo(familyResult);
  const normalized = deduplicateConsecutive(applyStructuralCleaners(normalizeTerminalText(work)));
  const filtered = applyLineFilters(command, normalized, options);
  const passes = compressPassingTests(command, filtered.text);
  const compacted = passes.text;
  const lines = compacted.split("\n");
  const cmdKind = kind(command, normalized);
  const allowSelection = cmdKind === "test" || cmdKind === "pytest" || cmdKind === "build";
  const selection = selectOutput(lines, compacted, normalized, failed, allowSelection, cmdKind, options);
  if ("reason" in selection) return memo({ text, changed: false, reason: selection.reason });
  const candidate = selection.candidate;
  const rejectReason = rejectGenericCandidate(lines, normalized, candidate, text, failed, externalFailureNotice, options);
  if (rejectReason) return memo({ text, changed: false, reason: rejectReason });
  return memo({
    text: candidate,
    changed: true,
    reason: filtered.dropped ? `${cmdKind}:filtered` : cmdKind,
    status: "compacted",
    lossiness: "diagnostic-preserving",
    beforeChars,
    afterChars: candidate.length,
  });
}

/** Restrict non-shell tool filtering to lossless duplicate folding; do not
 * truncate distinct code/search results or structured tool payloads. */
export function dedupToolOutput(text: any, options: any): CompressionResult {
  if (typeof text !== 'string' || text.length < options.minOutputChars ||
    text.length > options.maxInputScanChars)
    return {text,changed:false};
  const clean = text.includes('\x1b') ? stripAnsi(text) : text;
  if (looksStructured(clean) || clean.includes('\x00') || /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean))
    return {text,changed:false};
  const result=deduplicateConsecutive(clean);
  if (result.length >= text.length * (1-options.minSavingsRatio)) return {text,changed:false};
  return {text:result,changed:true};
}

const LIST_GREP_LINE = /^([^\s:]*[\\/][^\s:]{1,240}):(\d+(?::\d+)?):(.*)$/;
const LIST_PATH_LINE = /^([^\s:][^:\n]{1,260})\/([^/\s:\n][^/\n]{0,120})$/;

function stripCommonRootPrefix(rawLines: string[], directory?: string): { lines: string[]; rootHeader: string | null } {
  if (typeof directory !== 'string' || directory.length < 2) return { lines: rawLines, rootHeader: null };
  const norm = directory.replace(/[\\/]+$/, '');
  if (norm.length < 2) return { lines: rawLines, rootHeader: null };
  const posixPrefix = `${norm}/`;
  const winPrefix = `${norm}\\`;
  let hits = 0;
  for (const l of rawLines) {
    if (l.startsWith(posixPrefix) || l.startsWith(winPrefix)) hits++;
  }
  if (hits < 3) return { lines: rawLines, rootHeader: null };
  const lines = rawLines.map((l) =>
    l.startsWith(posixPrefix) ? l.slice(posixPrefix.length)
      : l.startsWith(winPrefix) ? l.slice(winPrefix.length)
      : l,
  );
  return { lines, rootHeader: `[root: ${norm}]` };
}

function tryGroupGrepRun(lines: string[], start: number, out: string[]): number {
  const gm = LIST_GREP_LINE.exec(lines[start]);
  if (!gm) return -1;
  const file = gm[1];
  let j = start + 1;
  const run: Array<[string, string]> = [[gm[2], gm[3]]];
  while (j < lines.length) {
    const next = LIST_GREP_LINE.exec(lines[j]);
    if (!next || next[1] !== file) break;
    run.push([next[2], next[3]]);
    j++;
  }
  if (run.length < 3) return -1;
  out.push(`${file}:`);
  for (const [ln, rest] of run) out.push(`  ${ln}:${rest}`);
  return j;
}

function tryGroupPathRun(lines: string[], start: number, out: string[]): number {
  const pm = LIST_PATH_LINE.exec(lines[start]);
  if (!pm || LIST_GREP_LINE.test(lines[start])) return -1;
  const dir = pm[1];
  let j = start + 1;
  const run: string[] = [pm[2]];
  while (j < lines.length) {
    const next = LIST_PATH_LINE.exec(lines[j]);
    if (!next || next[1] !== dir || LIST_GREP_LINE.test(lines[j])) break;
    run.push(next[2]);
    j++;
  }
  if (run.length < 3) return -1;
  out.push(`${dir}/:`);
  for (const base of run) out.push(`  ${base}`);
  return j;
}

/**
 * Losslessly compact repeated project root prefixes and group consecutive
 * file/directory entries in grep/glob/find/ls outputs without dropping matches.
 */
export function compactListPaths(text: any, directory?: string, options?: any): CompressionResult {
  if (typeof text !== 'string' || text.length < 300 ||
    (options?.maxInputScanChars && text.length > options.maxInputScanChars)) {
    return { text: typeof text === 'string' ? text : '', changed: false };
  }
  const clean = text.includes('\x1b') ? stripAnsi(text) : text;
  if (looksStructured(clean) || clean.includes('\x00') || /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean)) {
    return { text, changed: false };
  }
  const rawLines = clean.split('\n');
  if (rawLines.length < 4) return { text, changed: false };

  const { lines, rootHeader } = stripCommonRootPrefix(rawLines, directory);
  const out: string[] = rootHeader ? [rootHeader] : [];

  let i = 0;
  while (i < lines.length) {
    const nextGrep = tryGroupGrepRun(lines, i, out);
    if (nextGrep > i) { i = nextGrep; continue; }
    const nextPath = tryGroupPathRun(lines, i, out);
    if (nextPath > i) { i = nextPath; continue; }
    out.push(lines[i]);
    i++;
  }

  const candidate = out.join('\n');
  const saved = text.length - candidate.length;
  const minRatio = typeof options?.minSavingsRatio === 'number' ? Math.min(options.minSavingsRatio, 0.1) : 0.1;
  if (saved < 120 && candidate.length >= text.length * (1 - minRatio)) {
    return { text, changed: false };
  }
  if (candidate.length >= text.length) return { text, changed: false };
  return { text: candidate, changed: true, reason: 'list-paths' };
}

import { applyCustomRules, applyLineFilters, isProtectedCommand, programOf } from "./filters.js";
import { compressPassingTests } from "./runners.js";
import { FAMILIES } from "./families/index.js";
import { gitSubcommands, hasTopLevelChain, shellWords, skipPrefixWords, splitSegments } from "./git.js";
import { FAILURE as D_FAILURE, WARNING as D_WARNING, STACK, SUCCESS_ROW, extractDiagnosticManifest, manifestPreserved, hasFailureText, isDiagnosticLine, isExitNotice } from "./diagnostics.js";
import { SUMMARY, importantLine as important, normalizeTerminalText, resolveProgram, stripAnsi, tokenizeCommand } from "./terminal.js";
import { applyStructuralCleaners, collapseRepetitionLoops, collapseStackTraces, collapseTablePadding, deduplicateConsecutive, filterDebugLogs, foldTemplateRuns, scrubBlobs, } from "./cleaners.js";
import { looksStructured } from "./structured.js";
export { stripAnsi, normalizeTerminalText, tokenizeCommand, resolveProgram, deduplicateConsecutive, scrubBlobs, filterDebugLogs, collapseStackTraces, collapseTablePadding, collapseRepetitionLoops, foldTemplateRuns, looksStructured, };
const FAILURE = D_FAILURE;
const WARN = D_WARNING;
const hasSignal = (text) => FAILURE.test(text) || WARN.test(text) || /exit\s*(?:code|status)|\btim(?:ed\s+out|eout)\b/i.test(text) || isExitNotice(text);
const MAX_LRU_ENTRIES = 128;
const MAX_LRU_CHARS = 512_000;
const MAX_CACHEABLE_INPUT = 200_000;
const compressionLru = new Map();
let lruChars = 0;
let lruHits = 0;
let lruMisses = 0;
export function clearCompressionCache() {
    compressionLru.clear();
    lruChars = 0;
    lruHits = 0;
    lruMisses = 0;
}
export function compressionCacheStats() {
    return { hits: lruHits, misses: lruMisses, entries: compressionLru.size, chars: lruChars };
}
function lruKey(command, exitCode, externalFailureNotice, options, text) {
    if (!options || text.length > MAX_CACHEABLE_INPUT || options.filterRules?.length)
        return null;
    return `${command}\u001f${exitCode ?? ""}\u001f${externalFailureNotice ? 1 : 0}\u001f${options.minOutputChars}:${options.maxOutputLines}:${options.maxOutputChars}:${options.minSavingsRatio}\u001f${text}`;
}
const GIT_KIND = new Set(["status", "diff", "log", "show", "fetch", "pull", "push", "branch"]);
function kind(command, output) {
    const cmd0 = String(command ?? "").toLowerCase();
    const gitSubs = gitSubcommands(cmd0);
    if (gitSubs.some(function (sub) { return GIT_KIND.has(sub); }))
        return "git";
    // Other git subcommands (remote, grep, ls-files, tag, stash, reflog...) are listings:
    // ignore git segments so they are not treated as build output or line-selected.
    const cmd = gitSubs.length
        ? splitSegments(cmd0).filter(function (seg) { return !gitSubcommands(seg).length; }).join(";")
        : cmd0;
    // Classify by the real program of each top-level segment (plus its first words), never by
    // arbitrary argument tokens: `grep npm build.log` / `echo npm install` are not builds.
    const heads = splitSegments(cmd).map(programHead).filter(Boolean);
    const any = (re) => heads.some((h) => re.test(h));
    if (any(/^(?:pytest|python\S*\s+-m\s+pytest)(?:\s|$)/) || /^=+ (?:FAILURES|ERRORS|short test summary info) =+/m.test(output))
        return "pytest";
    if (any(/^(?:vitest|jest|npm\s+test|pnpm\s+test|bun\s+test)(?:\s|$)/) || /^\s*(?:Test Files|Test Suites:|Tests:)\s+\d+/m.test(output))
        return "test";
    if (any(/^(?:cargo|rustc|tsc|eslint|biome|ruff|go|gradle|make|xcodebuild|npm|pnpm|yarn|bun|npx|bunx|git)(?:\s|$)/))
        return "build";
    return "generic";
}
/** First words of a segment starting at its actual program: prefix wrappers and npx/bunx runners skipped. */
function programHead(segment) {
    const words = shellWords(segment).slice(0, 48);
    let i = skipPrefixWords(words);
    const base = (w) => (String(w ?? "").replace(/\\/g, "/").split("/").at(-1) ?? "").replace(/\.(?:exe|cmd)$/i, "").toLowerCase();
    if (i >= words.length)
        return "";
    const first = base(words[i]);
    if ((first === "npx" || first === "bunx") && i + 1 < words.length) {
        const next = words.slice(i + 1).filter(w => !w.startsWith("-"))[0];
        if (next)
            return base(next) + " " + words.slice(i + 2).join(" ").toLowerCase();
    }
    return [first, ...words.slice(i + 1, i + 3).map(w => w.toLowerCase())].join(" ");
}
function withContext(lines, indices, before, after, maxLines) {
    const want = new Set();
    for (const idx of indices) {
        for (let j = Math.max(0, idx - before); j <= Math.min(lines.length - 1, idx + after); j++)
            want.add(j);
    }
    // Take earliest and latest signals when above budget; always disclose omissions.
    const selected = [...want].sort((a, b) => a - b);
    if (selected.length <= maxLines)
        return selected;
    const front = Math.ceil(maxLines * 0.65), back = maxLines - front;
    return [...new Set([...selected.slice(0, front), ...selected.slice(-back)])].sort((a, b) => a - b);
}
function renderSelection(lines, indices) {
    const out = [];
    let previous = -1;
    for (const idx of indices) {
        const omitted = idx - previous - 1;
        if (omitted)
            out.push(`[${omitted} lines omitted]`);
        out.push(lines[idx]);
        previous = idx;
    }
    if (previous < lines.length - 1)
        out.push(`[${lines.length - previous - 1} lines omitted]`);
    return out.join("\n");
}
const meaningful = important;
function diagnosticIndices(lines, cmdKind, failed, maxLines) {
    const signal = [];
    for (let i = 0; i < lines.length; i++) {
        if (meaningful(lines[i]) || (/^\s*(?:={3,}|-{3,}|#{3,})\s*(?:fail|error|summary|warn)/i.test(lines[i])))
            signal.push(i);
    }
    const head = cmdKind === "generic" ? 8 : 5;
    const tail = failed ? 22 : 12;
    for (let i = 0; i < Math.min(head, lines.length); i++)
        signal.push(i);
    for (let i = Math.max(0, lines.length - tail); i < lines.length; i++)
        signal.push(i);
    if (!signal.length)
        return [];
    return withContext(lines, [...new Set(signal)].sort((a, b) => a - b), failed ? 2 : 1, failed ? 4 : 1, maxLines);
}
function cutToChars(text, maxChars) {
    if (text.length <= maxChars)
        return text;
    // Keep both beginning and tail; do not call this on a failure with unsaved diagnostics.
    let head = Math.floor(maxChars * 0.38), tail = Math.floor(maxChars * 0.52);
    // Never split a UTF-16 surrogate pair at either cut point.
    const isHigh = (i) => { const c = text.charCodeAt(i); return c >= 0xd800 && c <= 0xdbff; };
    const isLow = (i) => { const c = text.charCodeAt(i); return c >= 0xdc00 && c <= 0xdfff; };
    if (head > 0 && isHigh(head - 1))
        head--;
    if (tail > 0 && isLow(text.length - tail))
        tail--;
    return `${text.slice(0, head)}\n[${text.length - head - tail} characters omitted]\n${tail ? text.slice(text.length - tail) : ""}`;
}
function failedExit(exitCode, output) {
    if (typeof exitCode === "number")
        return exitCode !== 0;
    return /(?:^|\n)(?:Process exited with code [1-9]\d*|exit code: [1-9]\d*|command failed|ELIFECYCLE|npm error)/im.test(output);
}
/** Every failure, warning, stack frame, exit code and summary line from the original must survive. */
function preservesImportant(original, candidate, limit = 400, failClosed = false) {
    const cleanOriginal = stripAnsi(original);
    const manifest = extractDiagnosticManifest(cleanOriginal, { maxImportant: limit, excludeSuccessAnchors: true });
    if (!manifestPreserved(manifest, candidate, { failClosedOnOverflow: failClosed }))
        return false;
    let checked = 0;
    for (const line of cleanOriginal.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        if (important(line)) {
            if (checked >= limit) {
                if (failClosed)
                    return false;
                break;
            }
            checked++;
            if (!candidate.includes(trimmed))
                return false;
        }
    }
    return true;
}
function acceptCandidate(original, candidate, ctx, options, reason) {
    if (typeof candidate !== "string" || !candidate)
        return null;
    if (candidate === original)
        return null;
    if (candidate.length > options.maxOutputChars)
        return null;
    if (candidate.split("\n").length > options.maxOutputLines)
        return null;
    if (!preservesImportant(original, candidate, ctx.failed ? 5000 : 400, ctx.failed))
        return null;
    if (ctx.failed && !ctx.externalFailureNotice && !hasSignal(candidate))
        return null;
    // Failure-preserving guard: a nonzero exit never accepts a family candidate that loses
    // the failure evidence or the exit notice the original carried.
    if (ctx.failed) {
        if (hasFailureText(original) && !hasFailureText(candidate))
            return null;
        if (isExitNotice(original) && !isExitNotice(candidate))
            return null;
    }
    if (candidate.length >= original.length * (1 - options.minSavingsRatio))
        return null;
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
export function compressionStatusOf(res) {
    if (!res)
        return "bypassed";
    if (res.status)
        return res.status;
    if (res.changed)
        return "compacted";
    if (res.reason === "protected-command" || res.reason === "structured" || res.reason === "diagnostic-protected" || res.reason === "failure-protected" || res.reason === "exit-protected" || res.reason === "summary-protected")
        return "protected";
    if (res.reason === "non-text" || res.reason === "scan-limit")
        return "bypassed";
    return "unchanged";
}
export function compressOutput({ command = "", text, exitCode, options, externalFailureNotice = false }) {
    if (typeof text !== "string")
        return { text, changed: false, reason: "non-text" };
    const beforeChars = text.length;
    if (beforeChars < options.minOutputChars)
        return { text, changed: false, reason: "short" };
    // Avoid pathological CPU/memory use on multi-megabyte stdout floods.
    if (beforeChars > options.maxInputScanChars)
        return { text, changed: false, reason: "scan-limit" };
    if (isProtectedCommand(command))
        return { text, changed: false, reason: "protected-command" };
    const ansiStripped = (text.includes("\x1b") || text.includes("\x08") || text.includes("\r")) ? normalizeTerminalText(text) : text;
    if (looksStructured(ansiStripped) || ansiStripped.includes("\u0000") || /[\x01-\x07\x0b\x0c\x0e-\x1f\x7f]/.test(ansiStripped))
        return { text, changed: false, reason: "structured" };
    const cacheKey = lruKey(command, exitCode, externalFailureNotice, options, text);
    if (cacheKey !== null) {
        const cached = compressionLru.get(cacheKey);
        if (cached !== undefined) {
            compressionLru.delete(cacheKey);
            compressionLru.set(cacheKey, cached);
            lruHits++;
            return { ...cached };
        }
        lruMisses++;
    }
    const memo = (res) => {
        if (cacheKey !== null && res && typeof res.text === "string") {
            const cost = cacheKey.length + res.text.length;
            if (cost <= MAX_LRU_CHARS) {
                while ((lruChars + cost > MAX_LRU_CHARS || compressionLru.size >= MAX_LRU_ENTRIES) && compressionLru.size > 0) {
                    const oldest = compressionLru.keys().next().value;
                    const oldVal = compressionLru.get(oldest);
                    lruChars -= oldest.length + (oldVal?.text?.length ?? 0);
                    compressionLru.delete(oldest);
                }
                compressionLru.set(cacheKey, { ...res });
                lruChars += cost;
            }
        }
        return res;
    };
    const failed = failedExit(exitCode, text);
    const tokens = tokenizeCommand(command);
    // A top-level pipe/chain/list means the output is not one program's report
    // (e.g. `npm test | tail`, `a && b`): never trust a single family; use generic handling.
    const chained = hasTopLevelChain(command);
    const ctx = Object.freeze({
        command, tokens, program: chained ? "" : resolveProgram(tokens), failed,
        exitCode: typeof exitCode === "number" ? exitCode : undefined,
        externalFailureNotice: externalFailureNotice === true,
        head: text.slice(0, 4096), options,
    });
    // User filterRules apply before family dispatch, so families (and the
    // preservation checks) work on the already-filtered text. Chained commands
    // get their rules in the generic path below.
    let work = text, customDropped = 0;
    if (!chained && options.filterRules?.length) {
        const custom = applyCustomRules([ctx.program, programOf(command)], stripAnsi(text), options);
        if (custom.dropped) {
            work = custom.text;
            customDropped = custom.dropped;
        }
    }
    // Tier 1-3: command-specific and output-shape compressors, highest priority first.
    for (const family of chained ? [] : FAMILIES) {
        let matched = false;
        try {
            matched = family.match(ctx) === true;
        }
        catch {
            matched = false;
        }
        if (!matched)
            continue;
        let candidate;
        try {
            candidate = family.compress(work, ctx);
        }
        catch {
            candidate = null;
        }
        const accepted = acceptCandidate(work, candidate, ctx, options, `family:${family.id}`);
        if (accepted && (!customDropped || accepted.text.length < text.length * (1 - options.minSavingsRatio)))
            return memo(accepted);
    }
    const normalized = deduplicateConsecutive(applyStructuralCleaners(normalizeTerminalText(work)));
    // Filter noise before the expensive signal selection. Never strip error
    // markers, summaries, trace frames or file:line references.
    const filtered = applyLineFilters(command, normalized, options);
    const retained = filtered.text;
    const passes = compressPassingTests(command, retained);
    const compacted = passes.text;
    const lines = compacted.split("\n");
    const cmdKind = kind(command, normalized);
    let candidate = compacted;
    // Generic text, git status and listings may contain unique records that are
    // not identifiable as "noise". Never discard middle lines from them.
    const allowSelection = cmdKind === "test" || cmdKind === "pytest" || cmdKind === "build";
    if (allowSelection && (lines.length > options.maxOutputLines || compacted.length > options.maxOutputChars)) {
        const indices = diagnosticIndices(lines, cmdKind, failed, options.maxOutputLines);
        if (!indices.length)
            return memo({ text, changed: false, reason: "no-signals" });
        candidate = renderSelection(lines, indices);
        if (candidate.split("\n").length > options.maxOutputLines) {
            const markerCount = Math.max(0, candidate.split("\n").length - indices.length);
            const tighterBudget = Math.max(1, options.maxOutputLines - markerCount);
            const tighterIndices = diagnosticIndices(lines, cmdKind, failed, tighterBudget);
            const tighterCandidate = tighterIndices.length ? renderSelection(lines, tighterIndices) : candidate;
            if (tighterCandidate.split("\n").length <= options.maxOutputLines)
                candidate = tighterCandidate;
            else
                return memo({ text, changed: false, reason: "cap-exceeded" });
        }
        if (candidate.length > options.maxOutputChars) {
            // For failure, never discard diagnostics by arbitrary character truncation.
            if (failed || FAILURE.test(normalized))
                return memo({ text, changed: false, reason: "diagnostic-protected" });
            candidate = cutToChars(candidate, options.maxOutputChars);
        }
    }
    // Without line selection nothing may bring the result above the output caps.
    if (!allowSelection && (candidate.split("\n").length > options.maxOutputLines || candidate.length > options.maxOutputChars)) {
        return memo({ text, changed: false, reason: "cap-exceeded" });
    }
    // Every distinct important diagnostic, stack frame and summary must remain,
    // not merely one matching indicator. If capacity is too low, preserve raw.
    const importantLines = lines.filter(important);
    if (importantLines.some((line) => !candidate.includes(line)))
        return memo({ text, changed: false, reason: "diagnostic-protected" });
    // Never compress away the only failure/error indicator or the final summary.
    if (FAILURE.test(normalized) && !FAILURE.test(candidate))
        return memo({ text, changed: false, reason: "failure-protected" });
    if (failed && !externalFailureNotice && !hasSignal(candidate) && !/(?:exit|failed)/i.test(candidate))
        return memo({ text, changed: false, reason: "exit-protected" });
    // If there are too many distinct diagnostic lines to keep, preserve raw
    // rather than showing a deceptively complete-looking error report.
    const allDiagnostics = lines.filter((line) => FAILURE.test(line) || STACK.test(line) || (!SUCCESS_ROW.test(line) && isDiagnosticLine(line)));
    if (allDiagnostics.length > options.maxOutputLines && allDiagnostics.some((line) => !candidate.includes(line))) {
        return memo({ text, changed: false, reason: "diagnostic-overflow" });
    }
    const originalSummary = lines.filter((line) => SUMMARY.test(line));
    if (originalSummary.length && !originalSummary.some((line) => candidate.includes(line)))
        return memo({ text, changed: false, reason: "summary-protected" });
    if (candidate.length >= text.length * (1 - options.minSavingsRatio))
        return memo({ text, changed: false, reason: "insufficient-savings" });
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
export function dedupToolOutput(text, options) {
    if (typeof text !== 'string' || text.length < options.minOutputChars ||
        text.length > options.maxInputScanChars)
        return { text, changed: false };
    const clean = text.includes('\x1b') ? stripAnsi(text) : text;
    if (looksStructured(clean) || clean.includes('\x00') || /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean))
        return { text, changed: false };
    const result = deduplicateConsecutive(clean);
    if (result.length >= text.length * (1 - options.minSavingsRatio))
        return { text, changed: false };
    return { text: result, changed: true };
}
/**
 * Losslessly compact repeated project root prefixes and group consecutive
 * file/directory entries in grep/glob/find/ls outputs without dropping matches.
 */
export function compactListPaths(text, directory, options) {
    if (typeof text !== 'string' || text.length < 300 ||
        (options?.maxInputScanChars && text.length > options.maxInputScanChars)) {
        return { text: typeof text === 'string' ? text : '', changed: false };
    }
    const clean = text.includes('\x1b') ? stripAnsi(text) : text;
    if (looksStructured(clean) || clean.includes('\x00') || /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean)) {
        return { text, changed: false };
    }
    const rawLines = clean.split('\n');
    if (rawLines.length < 4)
        return { text, changed: false };
    let lines = rawLines;
    let rootHeader = null;
    if (typeof directory === 'string' && directory.length >= 2) {
        const norm = directory.replace(/[\\/]+$/, '');
        if (norm.length >= 2) {
            const posixPrefix = `${norm}/`;
            const winPrefix = `${norm}\\`;
            let hits = 0;
            for (const l of lines) {
                if (l.startsWith(posixPrefix) || l.startsWith(winPrefix))
                    hits++;
            }
            if (hits >= 3) {
                rootHeader = `[root: ${norm}]`;
                lines = lines.map((l) => l.startsWith(posixPrefix) ? l.slice(posixPrefix.length)
                    : l.startsWith(winPrefix) ? l.slice(winPrefix.length)
                        : l);
            }
        }
    }
    // Group consecutive grep matches (`dir/file:line:...`) sharing the same path (>=3 in a run),
    // or consecutive plain path lines (`dir/file`) sharing the same parent dir (>=3 in a run).
    // Require a path separator so bare single-filename lines (e.g. `file.ts:1:hit`) stay untouched.
    const GREP_LINE = /^([^\s:]*[\\/][^\s:]{1,240}):(\d+(?::\d+)?):(.*)$/;
    const PATH_LINE = /^([^\s:][^:\n]{1,260})\/([^/\s:\n][^/\n]{0,120})$/;
    const out = [];
    if (rootHeader)
        out.push(rootHeader);
    let i = 0;
    while (i < lines.length) {
        const gm = GREP_LINE.exec(lines[i]);
        if (gm) {
            const file = gm[1];
            let j = i + 1;
            const run = [[gm[2], gm[3]]];
            while (j < lines.length) {
                const next = GREP_LINE.exec(lines[j]);
                if (!next || next[1] !== file)
                    break;
                run.push([next[2], next[3]]);
                j++;
            }
            if (run.length >= 3) {
                out.push(`${file}:`);
                for (const [ln, rest] of run)
                    out.push(`  ${ln}:${rest}`);
                i = j;
                continue;
            }
        }
        const pm = PATH_LINE.exec(lines[i]);
        if (pm && !GREP_LINE.test(lines[i])) {
            const dir = pm[1];
            let j = i + 1;
            const run = [pm[2]];
            while (j < lines.length) {
                const next = PATH_LINE.exec(lines[j]);
                if (!next || next[1] !== dir || GREP_LINE.test(lines[j]))
                    break;
                run.push(next[2]);
                j++;
            }
            if (run.length >= 3) {
                out.push(`${dir}/:`);
                for (const base of run)
                    out.push(`  ${base}`);
                i = j;
                continue;
            }
        }
        out.push(lines[i]);
        i++;
    }
    const candidate = out.join('\n');
    const saved = text.length - candidate.length;
    const minRatio = typeof options?.minSavingsRatio === 'number' ? Math.min(options.minSavingsRatio, 0.1) : 0.1;
    if (saved < 120 && candidate.length >= text.length * (1 - minRatio)) {
        return { text, changed: false };
    }
    if (candidate.length >= text.length)
        return { text, changed: false };
    return { text: candidate, changed: true, reason: 'list-paths' };
}

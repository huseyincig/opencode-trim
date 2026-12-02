import { types } from 'node:util';
import { isProtectedCommand } from "../filters.js";
import { splitSegments, shellWords, skipPrefixWords } from "../families/util.js";
import { MAX_LINE, STACK as DIAG_STACK, SUMMARY as DIAG_SUMMARY, ANCHOR as DIAG_ANCHOR, CODE as DIAG_CODE, hasFailureText, parseExitCode } from "../diagnostics.js";
import { isVerifiedMeshProtectedPart } from '../../mesh/public.js';
import { GIT_VALUE, KEY_MAX, MAX_PARTS_PER_MESSAGE, READ_DEFAULT_LINES, at, data, gitBase, hasMedia, isArr, obj, pathOf, safeString, trapped, writable, } from "./data.js";
import { INSTRUCTION_PATH, READONLY_EPHEMERAL_SUFFIX, READONLY_TOOL_SUFFIX } from "./targets.js";
export const PROTECTED_NAME = /(?:^hi_|^lazy_skill|^trim_|skill_(?:load|search|info|unload|status)|subagent|(?:^|[_-])(?:agent|spawn)(?:$|[_-])|question|ask|task|delegate|work|board|todo|permission|auth|security|guardian|recovery|session|codebase|memory|mcp|approve|credential|secret|payment|deploy)/i;
export const WRITE_NAME = /(?:write|edit|patch|delete|remove|apply|create|commit|push|upload|post|send|update|exec)/i;
// Line-shaped diagnostics: a line must *look like* a log/failure/summary line.
const DIAG_LEVEL = /^\s{0,20}(?:\[?\d{4}-\d\d-\d\d[T ][^\]\s]{1,30}\]?\s+)?[\[<(]?\s{0,3}(?:ERROR|FATAL|CRITICAL|PANIC|SEVERE|WARN(?:ING)?|FAIL(?:ED|URE)?)\b/;
const DIAG_START = /^\s{0,20}(?:npm (?:ERR|error)!|error(?:\[E\d+\])?:|fatal:|panic:|Traceback \(most recent call last\)|Uncaught\b|Unhandled\s?(?:Promise)?\s?[Rr]ejection|[A-Z][A-Za-z]{0,40}(?:Error|Exception)(?::|\s\[)|AssertionError|Segmentation fault|thread '[^'\n]{0,100}' panicked|E[A-Z]{3,12}:|[✗✘✖❌✕]|×(?=\s))/;
const DIAG_BARE = /^\s{0,20}(?:Error|FATAL|Fatal|FATAL ERROR)\s{0,3}:/;
const DIAG_TSLEVEL = /^\s{0,20}[\[(]?\d{4}-\d\d-\d\d[T ][^\]\s]{1,30}[\])]?\s{1,3}[\[<(]?\s{0,3}(?:error|fatal|critical)\s{0,3}[:\]>)]/i;
const DIAG_JSON = /^\s{0,20}\{[^\n]{0,1900}?"(?:level|severity)"\s{0,3}:\s{0,3}"(?:error|fatal|critical)"/i;
const DIAG_TS = /\b(?:error|warning)\s+TS\d{4,5}\b/;
const DIAG_ANCHORED = /:\s{0,3}(?:error|warning|fatal)\b|\b(?:error|warning)\s{1,3}[A-Z]{1,4}\d{2,5}\b/i;
const DIAG_DENIED = /:\s{0,3}(?:permission|access) denied\s{0,5}$/i;
const DIAG_SEC = /^\s{0,20}(?:#{1,6}\s{0,3})?(?:\d{1,6}\s{1,3})?(?:high|critical)\s{1,3}(?:severity|vulnerabilit)|\bCVE-\d{4}-\d{4,7}\b|\bGHSA(?:-[a-z0-9]{4}){3}\b/i;
const DIAG_FAILED_SUMMARY = /\b[1-9]\d{0,6}\s{1,3}(?:failed|failing|errors?)\b|\bFAILED\b|\bfailed:\s{0,3}[1-9]/i;
function diagnosticLine(raw) {
    const l = raw.length > MAX_LINE ? raw.slice(0, MAX_LINE) : raw;
    if (DIAG_LEVEL.test(l) || DIAG_START.test(l) || DIAG_TS.test(l) || DIAG_STACK.test(l) || DIAG_DENIED.test(l) || DIAG_SEC.test(l) || DIAG_BARE.test(l) || DIAG_TSLEVEL.test(l) || DIAG_JSON.test(l))
        return true;
    if (DIAG_ANCHOR.test(l) && (DIAG_ANCHORED.test(l) || DIAG_CODE.test(l)))
        return true;
    return DIAG_SUMMARY.test(l) && DIAG_FAILED_SUMMARY.test(l);
}
const MAX_SCAN_LINES = 20000;
function eachLine(text, fn, failClosedOnOverflow = false) {
    let start = 0, n = 0;
    while (start <= text.length) {
        if (++n > MAX_SCAN_LINES)
            return failClosedOnOverflow;
        let end = text.indexOf('\n', start);
        if (end < 0)
            end = text.length;
        if (fn(text.slice(start, Math.min(end, start + MAX_LINE))))
            return true;
        start = end + 1;
    }
    return false;
}
const DIAG_KEYWORD = /error|fail|fatal|panic|exception|traceback|timeout|timed out|killed|interrupted|cancel+ed|terminated|denied|security|vulnerab|severe|critical|CVE-|GHSA|warn|deprecated|uncaught|unhandled|assert|segmentation|found \d|ERR!|\bE[A-Z]{3,12}:|\b(?:TS|[EFW])\d{3}|(?:^|\s)[✗✘✖✕❌]|^\s*×(?=\s)|^\s*at |File "|Caused by/im;
/** True when any line is an actual failure/log/summary diagnostic (not a mere source token), or fails closed past MAX_SCAN_LINES. */
export function diagnosticText(text) {
    return DIAG_KEYWORD.test(text) && eachLine(text, diagnosticLine, true);
}
const STATUS_NOTICE = /^\s{0,20}[\[(<]?\s{0,3}(?:(?:command|process|execution|tool|shell|run|task|operation|request|job)\b[^\n]{0,80}?)?\b(?:timed out|killed|interrupted|cancelled|canceled|terminated|timeout(?=\s{1,3}(?:after|exceeded|reached|expired)\b|\s{0,3}[\])]))\b(?!\s{0,3}[:=(,;])/i;
const STATUS_KEYWORD = /timed out|killed|interrupted|cancell?ed|terminated|timeout/i;
export function statusNotice(text) {
    return STATUS_KEYWORD.test(text) && eachLine(text, (l) => l.length < 240 && STATUS_NOTICE.test(l));
}
const SAFE_SHELL = /^\s*(?:(?:cd|ls|pwd|echo|cat|nl|sed|seq|date|grep|rg|find|head|tail|wc|tree|stat|file|which|uname|sqlite3\s+-readonly|node\s+(?:--(?:import|loader|conditions|no-warnings|experimental-\S+)\s+\S+\s+)*--test|git\s+(?:(?:-C|--git-dir|--work-tree)\s+\S+\s+)*(?:--no-pager\s+)*(?:status|log|branch|ls-files|ls-tree|rev-parse|describe|merge-base|diff\s+--stat)|npm\s+(?:test|run\s+(?:test|lint|check|typecheck|build))|pnpm\s+(?:test|run\s+(?:test|lint|check|typecheck|build))|bun\s+(?:test|run\s+(?:test|lint|check|typecheck|build))|cargo\s+(?:test|check|build|clippy)|pytest|vitest|jest|tsc|eslint|biome|[a-z][a-z0-9_-]{1,31}\s+(?:validate|status|list|show|view|info|doctor|--version|--help))\b)/i;
const MUTATING_JS_API = /\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|rmSync|rmdir(?:Sync)?|unlink(?:Sync)?|rename(?:Sync)?|copyFile(?:Sync)?|cpSync|mkdir(?:Sync)?|chmod(?:Sync)?|chown(?:Sync)?|truncate(?:Sync)?|createWriteStream|child_process|exec(?:Sync|File|FileSync)?|spawn(?:Sync)?|fork|fetch)\b/;
function isReadOnlyInlineEval(seg) {
    const trimmed = seg.trim();
    if (!/^(?:node|bun)\s+(?:--(?:input-type=module|no-warnings|experimental-\S+)\s+)*-e\s+/i.test(trimmed))
        return false;
    if (MUTATING_JS_API.test(trimmed))
        return false;
    if (trimmed.split(/[\s"'`=<>:;|&(),[\]]+/).some((t) => t && INSTRUCTION_PATH.test(t)))
        return false;
    return true;
}
const EXIT_LINE = /exit\s*code:?\s*(\d+)/gi;
const EXIT_NOTICE = /\b(?:process|command)\s+exited\s+with\s+(?:exit\s+)?code:?\s*(\d+)/gi;
function failedNotice(text) {
    if (typeof text !== 'string')
        return false;
    for (const m of text.matchAll(EXIT_NOTICE))
        if (Number(m[1]) !== 0)
            return true;
    for (const m of text.matchAll(EXIT_LINE))
        if (Number(m[1]) !== 0)
            return true;
    return false;
}
export function structured(text) {
    const s = text.trimStart();
    if (/^-----BEGIN /i.test(s) || text.includes('\x00'))
        return true;
    return false;
}
const REASONING_SIG_KEYS = [
    'signature', 'thought_signature', 'thoughtSignature', 'encrypted_content', 'encrypted', 'redacted_thinking',
    'reasoningEncryptedContent', 'redactedData', 'encryptedReasoningContent', 'messageThoughtSignature', 'reasoningOpaque',
];
function hasSignedRecordField(rec) {
    if (!obj(rec) || trapped(rec))
        return false;
    for (const k of REASONING_SIG_KEYS) {
        const v = data(rec, k);
        if (typeof v === 'string' && v.length > 0)
            return true;
    }
    const itemId = data(rec, 'itemId');
    if (typeof itemId === 'string' && itemId.startsWith('rs_'))
        return true;
    const rd = data(rec, 'reasoningDetails');
    if (isArr(rd) && rd.length > 0)
        return true;
    return false;
}
export function hasReasoningSignature(part) {
    if (!obj(part) || trapped(part))
        return true;
    if (hasSignedRecordField(part))
        return true;
    const id = data(part, 'id');
    if (typeof id === 'string' && id.startsWith('rs_'))
        return true;
    for (const hKey of ['metadata', 'providerMetadata', 'providerOptions']) {
        const holder = data(part, hKey);
        if (!obj(holder) || trapped(holder))
            continue;
        if (hasSignedRecordField(holder))
            return true;
        for (const subKey of Object.keys(holder)) {
            const sub = data(holder, subKey);
            if (hasSignedRecordField(sub))
                return true;
        }
    }
    return false;
}
export function msgHasSignedReasoning(msg) {
    if (!obj(msg) || trapped(msg))
        return true;
    if (hasReasoningSignature(msg))
        return true;
    const content = data(msg, 'content');
    if (!isArr(content))
        return false;
    const lim = Math.min(content.length, MAX_PARTS_PER_MESSAGE);
    for (let i = 0; i < lim; i++) {
        const p = at(content, i);
        if (!obj(p))
            continue;
        if (hasReasoningSignature(p))
            return true;
    }
    return false;
}
/** Own-data text fragments of every result shape: plain string, value string, text items, state.output. */
export function resultTexts(part) {
    const out = [];
    const res = data(part, 'result');
    if (typeof res === 'string')
        out.push(res);
    else if (obj(res)) {
        const v = data(res, 'value');
        if (typeof v === 'string')
            out.push(v);
        for (const list of [v, data(res, 'content')]) {
            if (!isArr(list))
                continue;
            const n = Math.min(list.length, 200);
            for (let i = 0; i < n; i++) {
                const item = at(list, i);
                const t = obj(item) ? data(item, 'text') : undefined;
                if (typeof t === 'string')
                    out.push(t);
            }
        }
    }
    const st = data(part, 'state');
    const o = data(st, 'output');
    if (typeof o === 'string')
        out.push(o);
    const sc = data(st, 'content');
    if (isArr(sc)) {
        const n = Math.min(sc.length, 200);
        for (let i = 0; i < n; i++) {
            const item = at(sc, i);
            const t = obj(item) ? data(item, 'text') : undefined;
            if (typeof t === 'string')
                out.push(t);
        }
    }
    return out;
}
function textFailed(t) {
    if (failedNotice(t))
        return true;
    const code = parseExitCode(t);
    if (code !== null && code !== 0)
        return true;
    if (t.length < 240 && hasFailureText(t))
        return true;
    return statusNotice(t);
}
export function failure(part) {
    if (!obj(part))
        return true;
    if (trapped(part))
        return true;
    if (data(part, 'isError') === true || data(part, 'error') != null)
        return true;
    const value = data(part, 'result'), state = data(part, 'state');
    if (trapped(value) || trapped(state))
        return true;
    if (obj(value) && (data(value, 'isError') === true || data(value, 'error') != null || data(value, 'type') === 'error'))
        return true;
    for (const t of resultTexts(part))
        if (textFailed(t))
            return true;
    if (obj(state) && (data(state, 'status') === 'error' || data(state, 'error') != null))
        return true;
    for (const v of [value, obj(value) ? data(value, 'output') : undefined, state, part]) {
        if (!obj(v) || trapped(v))
            continue;
        const c = data(v, 'exitCode') ?? data(v, 'exit_code') ?? data(v, 'exit');
        if (typeof c === 'number' && c !== 0)
            return true;
        const meta = data(v, 'metadata');
        if (obj(meta)) {
            if (trapped(meta))
                return true;
            const mc = data(meta, 'exitCode') ?? data(meta, 'exit_code') ?? data(meta, 'exit');
            if (typeof mc === 'number' && mc !== 0)
                return true;
        }
    }
    return false;
}
export function accessor(part) {
    const ptype = data(part, 'type');
    if (ptype === 'tool-result') {
        if (hasMedia(part))
            return null;
        const result = data(part, 'result');
        if (typeof result === 'string') {
            if (!writable(part, 'result'))
                return null;
            return { get: () => data(part, 'result'), set: (v) => { part.result = v; } };
        }
        if (!obj(result) || hasMedia(result))
            return null;
        const type = data(result, 'type');
        if (type !== undefined && type !== 'text' && type !== 'content')
            return null;
        if (type === undefined && 'type' in result)
            return null;
        const value = data(result, 'value');
        const contentArr = value === undefined ? data(result, 'content') : undefined;
        const arrField = isArr(value) ? 'value' : (isArr(contentArr) ? 'content' : null);
        const list = arrField === 'value' ? value : contentArr;
        if (type === 'content' && arrField && isArr(list)) {
            if (trapped(list) || list.length !== 1)
                return null;
            const item = at(list, 0);
            if (!obj(item) || trapped(item) || hasMedia(item) || data(item, 'type') !== 'text')
                return null;
            if (typeof data(item, 'text') !== 'string' || !writable(item, 'text'))
                return null;
            return {
                get: () => {
                    if (data(part, 'result') !== result || data(result, arrField) !== list || list.length !== 1 || at(list, 0) !== item)
                        return undefined;
                    return data(item, 'text');
                },
                set: (v) => { item.text = v; },
            };
        }
        if (typeof value !== 'string' || !writable(result, 'value'))
            return null;
        return {
            get: () => data(part, 'result') === result ? data(result, 'value') : undefined,
            set: (v) => { result.value = v; },
        };
    }
    if (ptype === 'tool') {
        const state = data(part, 'state');
        if (obj(state) && !hasMedia(state)) {
            const out = data(state, 'output');
            if (typeof out === 'string' && writable(state, 'output')) {
                const meta = data(state, 'metadata');
                const mirrorMeta = obj(meta) && !trapped(meta) && data(meta, 'output') === out && writable(meta, 'output');
                return {
                    get: () => data(part, 'state') === state ? data(state, 'output') : undefined,
                    set: (v) => {
                        state.output = v;
                        if (mirrorMeta)
                            meta.output = v;
                    },
                };
            }
            const list = data(state, 'content');
            if (isArr(list) && !trapped(list) && list.length === 1) {
                const item = at(list, 0);
                if (obj(item) && !trapped(item) && !hasMedia(item) && data(item, 'type') === 'text' && typeof data(item, 'text') === 'string' && writable(item, 'text')) {
                    const itemText = data(item, 'text');
                    const meta = data(state, 'metadata');
                    const mirrorMeta = obj(meta) && !trapped(meta) && data(meta, 'output') === itemText && writable(meta, 'output');
                    return {
                        get: () => {
                            if (data(part, 'state') !== state || data(state, 'content') !== list || list.length !== 1 || at(list, 0) !== item)
                                return undefined;
                            return data(item, 'text');
                        },
                        set: (v) => {
                            item.text = v;
                            if (mirrorMeta)
                                meta.output = v;
                        },
                    };
                }
            }
        }
    }
    return null;
}
export function eligibleTool(name, opts) {
    if (!name || PROTECTED_NAME.test(name) || WRITE_NAME.test(name))
        return false;
    return opts.pruneEligibleTools.includes(name) || READONLY_TOOL_SUFFIX.test(name) || READONLY_EPHEMERAL_SUFFIX.test(name);
}
const PATCH_FLAG = /^(?:--(?:patch|patch-with-stat|patch-with-raw|cc|remerge-diff|diff-merges|word-diff|color-words|full-diff|unified|textconv|ext-diff)(?:=|$)|-(?:[A-Za-z0-9]*[pucm]|L|U\d*)(?:\W|\w|$))/;
const STATUS_VERBOSE = /^(?:--verbose$|-[A-Za-z]*v)/;
const FILE_READERS = /\b(?:cat|head|tail|grep|egrep|fgrep|rg|less|more|sed|awk|nl|bat|tac|type|strings|xxd|od)\b/i;
const GIT_PATCH_SUBS = new Set(['log', 'reflog', 'whatchanged', 'stash', 'show-branch']);
function gitPatchCommand(cmd) {
    for (const seg of splitSegments(cmd).slice(0, 32)) {
        const w = shellWords(seg).slice(0, 64);
        let i = skipPrefixWords(w);
        if (i >= w.length || gitBase(w[i]) !== 'git')
            continue;
        i++;
        while (i < w.length && w[i].startsWith('-'))
            i += GIT_VALUE.has(w[i]) ? 2 : 1;
        const sub = (w[i] ?? '').toLowerCase(), args = w.slice(i + 1);
        if (sub === 'request-pull' || sub === 'diff-index' || sub === 'diff-files' || sub === 'cherry-pick' || sub === 'format-patch')
            return true;
        if (sub === 'status' && args.some((a) => STATUS_VERBOSE.test(a)))
            return true;
        if (GIT_PATCH_SUBS.has(sub) && args.some((a) => PATCH_FLAG.test(a)))
            return true;
    }
    return false;
}
/** Shell commands whose output may carry instructions, secrets or patches: never pruned. */
export function protectedShell(cmd) {
    if (typeof cmd !== 'string')
        return true;
    if (isProtectedCommand(cmd) || gitPatchCommand(cmd))
        return true;
    if (FILE_READERS.test(cmd) && cmd.split(/[\s"'`=<>:;|&()]+/).some((t) => t && INSTRUCTION_PATH.test(t)))
        return true;
    return false;
}
function argv(cmd) {
    return (cmd.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^(["'])(.*)\1$/, '$2'));
}
const GIT_BRANCH_READ = new Set(['-a', '-r', '-v', '-vv', '--all', '--remotes', '--verbose', '--list', '--show-current', '--no-color', '--color', '--no-column']);
const FIND_MUTATING = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
const MUTATING = {
    find: (t) => FIND_MUTATING.has(t),
    sed: (t) => /^-(?:[A-Za-z]*[if]|-in-place|-file)\b/i.test(t) || /(?:^|[;/])\s*\d*(?:,\d*)?w\s+\S/i.test(t),
    eslint: (t) => t === '--fix' || t === '--fix-type' || t === '--init',
    biome: (t) => ['init', 'migrate', '--write', '--apply', '--apply-unsafe', '--fix', '--unsafe'].includes(t),
    prettier: (t) => t === '--write' || t === '-w',
    tree: (t) => /^-[^-]*o/.test(t),
    tsc: (t) => t === '--init',
    rg: (t) => t === '--pre' || t === '--hostname-bin',
    jest: (t) => t === '-u' || t === '--updateSnapshot' || t === '--update-snapshot' || t === '--init' || /^--clear-?cache$/i.test(t),
    vitest: (t) => t === '-u' || t === '--update' || t === '--update-snapshot' || t === '--update-snapshots',
    pytest: (t) => t === '--snapshot-update' || t === '--force-regen' || t === '--cache-clear' || t === '--basetemp',
};
function mutatingArgs(tokens) {
    const prog = (tokens[0] ?? '').toLowerCase();
    const rest = tokens.slice(1).map((t) => t.split('=')[0]);
    if (prog === 'cargo')
        return rest.some((t) => t === '--fix' || t === '--allow-dirty');
    if (prog === 'git') {
        let idx = 0;
        while (idx < rest.length && rest[idx].startsWith('-')) {
            idx += GIT_VALUE.has(rest[idx]) ? 2 : 1;
        }
        if (rest[idx] === 'branch')
            return rest.slice(idx + 1).some((t) => !GIT_BRANCH_READ.has(t));
        return rest.some((t) => t === '--output' || t === '--ext-diff' || t === '--textconv');
    }
    const check = MUTATING[prog];
    if (check && rest.some(check))
        return true;
    if (/^(?:npm|pnpm|bun|yarn)$/.test(prog)) {
        if (rest.some((t) => /^(?:-u|--update\w*|--update-snapshots?|--fix\w*|--write|--init|--clear-?cache|--cache-clear|--basetemp)$/i.test(t)))
            return true;
        const atIdx = rest[0] === 'run' || rest[0] === 'run-script' ? 1 : 0;
        return /(?:fix|update|write|init|migrate|clean|reset)/i.test(rest[atIdx] ?? '');
    }
    return false;
}
/** Pure read-only git diff/show command eligible ONLY when strictly aged under high pressure. */
export function isAgedReadOnlyDiff(cmd) {
    if (typeof cmd !== 'string')
        return false;
    const stripped = cmd.replace(/(?:^|(?<=\s))(?:[12]>&[12]|[12]?>\s*\/dev\/null)(?=\s|$)/g, ' ').replace(/\$\?/g, '0').trim();
    if (!stripped)
        return false;
    if (/[><`\r\n\x00]|\$\(|\$\{|\$[A-Za-z_]|(?:^|[^&])&(?:[^&]|$)/.test(stripped))
        return false;
    if (stripped.split(/[\s"'`=<>:;|&()]+/).some((t) => t && INSTRUCTION_PATH.test(t)))
        return false;
    const segments = splitSegments(stripped);
    if (!segments.length || segments.length > 16)
        return false;
    let hasDiff = false;
    for (const rawSeg of segments) {
        const seg = rawSeg.trim();
        if (!seg)
            return false;
        const w = shellWords(seg).slice(0, 64);
        let i = skipPrefixWords(w);
        if (i < w.length && gitBase(w[i]) === 'git') {
            i++;
            while (i < w.length && w[i].startsWith('-'))
                i += GIT_VALUE.has(w[i]) ? 2 : 1;
            const sub = (w[i] ?? '').toLowerCase();
            const rest = w.slice(i + 1).map((t) => t.split('=')[0]);
            if (rest.some((t) => t === '--output' || t === '--ext-diff' || t === '--textconv'))
                return false;
            if (sub === 'diff' || sub === 'show' || sub === 'blame' || (sub === 'log' && rest.some((t) => PATCH_FLAG.test(t)))) {
                hasDiff = true;
                continue;
            }
        }
        if (isReadOnlyInlineEval(seg))
            continue;
        if (!SAFE_SHELL.test(seg) || mutatingArgs(argv(seg)))
            return false;
    }
    return hasDiff;
}
export function readOnlyCommand(name, input) {
    if (!['shell', 'bash'].includes(name))
        return true;
    const cmd = safeString(data(input, 'command'));
    if (!cmd || protectedShell(cmd))
        return false;
    const stripped = cmd.replace(/(?:^|(?<=\s))(?:[12]>&[12]|[12]?>\s*\/dev\/null)(?=\s|$)/g, ' ').replace(/\$\?/g, '0').trim();
    if (!stripped)
        return false;
    if (/[><`\r\n\x00]|\$\(|\$\{|\$[A-Za-z_]|(?:^|[^&])&(?:[^&]|$)/.test(stripped))
        return false;
    const segments = splitSegments(stripped);
    if (!segments.length || segments.length > 16)
        return false;
    for (const rawSeg of segments) {
        const seg = rawSeg.trim();
        if (!seg)
            return false;
        if (isReadOnlyInlineEval(seg))
            continue;
        if (!SAFE_SHELL.test(seg) || mutatingArgs(argv(seg)))
            return false;
    }
    return true;
}
export function readRange(input) {
    const num = (v) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    const start = num(data(input, 'offset') ?? data(input, 'startLine') ?? data(input, 'start_line')) ?? 0;
    const limit = num(data(input, 'limit') ?? data(input, 'lineCount') ?? data(input, 'count'));
    const endLine = num(data(input, 'endLine') ?? data(input, 'end_line'));
    if (start < 0 || (limit !== undefined && limit <= 0))
        return null;
    const end = limit !== undefined ? start + limit : endLine !== undefined ? endLine : start + READ_DEFAULT_LINES;
    return { start, end };
}
const KEY_SKIP = new Set(['description', 'timeout', 'id', 'workdir', 'cwd']);
const READ_SKIP = new Set([...KEY_SKIP, 'offset', 'limit', 'startLine', 'start_line', 'lineCount', 'count', 'endLine', 'end_line']);
function smallJson(v, budget) {
    let nodes = 0;
    const walk = (x, d) => {
        if (--budget.n < 0 || ++nodes > 64 || d > 4)
            return false;
        if (typeof x === 'string') {
            budget.n -= x.length;
            return budget.n >= 0;
        }
        if (x === null || typeof x === 'number' || typeof x === 'boolean')
            return true;
        if (typeof x !== 'object' || types.isProxy(x))
            return false;
        const proto = Object.getPrototypeOf(x);
        if (Array.isArray(x)) {
            if (proto !== Array.prototype || x.length > 32)
                return false;
            for (let i = 0; i < x.length; i++) {
                const dsc = Object.getOwnPropertyDescriptor(x, String(i));
                if (!dsc || !('value' in dsc) || !walk(dsc.value, d + 1))
                    return false;
            }
            return !Object.prototype.hasOwnProperty.call(x, 'toJSON');
        }
        if (proto !== Object.prototype && proto !== null)
            return false;
        let seen = 0;
        for (const k in x) {
            if (!Object.prototype.hasOwnProperty.call(x, k))
                continue;
            if (k === 'toJSON')
                return false;
            if (++seen > 32)
                return false;
            const dsc = Object.getOwnPropertyDescriptor(x, k);
            if (!dsc || !('value' in dsc) || !walk(dsc.value, d + 1))
                return false;
            budget.n -= k.length;
        }
        return budget.n >= 0;
    };
    return walk(v, 0);
}
function effective(input, skip) {
    const out = [];
    let size = 0;
    const keys = Object.keys(input);
    if (keys.length > 64)
        return null;
    for (const k of keys.sort()) {
        if (k.length > KEY_MAX)
            return null;
        if (skip.has(k))
            continue;
        const d = Object.getOwnPropertyDescriptor(input, k);
        if (!d || !('value' in d))
            return null;
        const v = d.value;
        if (v === undefined || v === null)
            continue;
        let triple;
        if (typeof v === 'object') {
            if (!smallJson(v, { n: KEY_MAX }))
                return null;
            let j;
            try {
                j = JSON.stringify(v);
            }
            catch {
                return null;
            }
            if (typeof j !== 'string')
                return null;
            triple = [k, 'j', j];
        }
        else if (typeof v === 'string') {
            if (v.length > KEY_MAX)
                return null;
            triple = [k, 's', v];
        }
        else if (typeof v === 'number' || typeof v === 'boolean') {
            triple = [k, typeof v === 'number' ? 'n' : 'b', String(v)];
        }
        else
            return null;
        size += triple[0].length + triple[2].length + 2;
        if (size > KEY_MAX)
            return null;
        out.push(triple);
    }
    return out;
}
export function supersessionKey(name, input) {
    const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
    if (wd.length > KEY_MAX || cw.length > KEY_MAX)
        return '';
    const scope = [wd, cw];
    let parts = null;
    if (name === 'read' || name === 'ls' || name === 'list') {
        const extra = effective(input, new Set([...(name === 'read' ? READ_SKIP : KEY_SKIP), 'path', 'filePath', 'file_path', 'directory']));
        const p = pathOf(input);
        if (extra === null || p.length > KEY_MAX)
            return '';
        parts = [name, scope, p, extra];
    }
    else if (['grep', 'glob', 'search', 'find'].includes(name)) {
        const opts = effective(input, KEY_SKIP);
        if (opts === null)
            return '';
        parts = [name, scope, opts];
    }
    else if (name === 'shell' || name === 'bash') {
        const cmd = safeString(data(input, 'command')).trim().replace(/\s+/g, ' ');
        if (cmd.length > KEY_MAX || !SAFE_SHELL.test(cmd))
            return '';
        const opts = effective(input, new Set([...KEY_SKIP, 'command']));
        if (opts === null)
            return '';
        parts = [name, scope, opts, cmd];
    }
    if (!parts)
        return '';
    const key = JSON.stringify(parts);
    return key.length <= KEY_MAX * 4 ? key : '';
}
export function supersedes(later, earlier) {
    if (!later?.supKey || later.supKey !== earlier?.supKey)
        return false;
    if (later.name !== 'read')
        return true;
    const a = earlier.range, b = later.range;
    if (!a || !b)
        return false;
    return b.start <= a.start && b.end >= a.end;
}
/** True when part, its nested holders (result/state/payload), or parent message carry strict ledger-verified mesh protection. */
export function isTrimMeshProtected(part, msg, sessionID) {
    const sid = typeof sessionID === 'string' && sessionID ? sessionID : '';
    if (!sid)
        return false;
    const safeMsg = obj(msg) && !trapped(msg) ? msg : undefined;
    if (obj(part) && !trapped(part) && isVerifiedMeshProtectedPart(part, sid, safeMsg))
        return true;
    const holders = [data(part, 'result'), data(part, 'state'), data(part, 'payload'), safeMsg, data(msg, 'payload'), data(msg, 'state'), data(msg, 'info'), data(msg, 'prompt')];
    for (const h of holders) {
        if (!obj(h) || trapped(h))
            continue;
        if (isVerifiedMeshProtectedPart(h, sid))
            return true;
    }
    return false;
}
const VERIFY_RUNNER_DIRECT = new Set(['pytest', 'vitest', 'jest', 'tsc', 'eslint', 'biome', 'ruff', 'mypy', 'pyright', 'basedpyright', 'oxlint']);
const VERIFY_PKG_MGR = new Set(['npm', 'pnpm', 'bun', 'yarn']);
const VERIFY_LAUNCHERS = new Set(['npx', 'bunx']);
function isVerificationSegment(seg) {
    const trimmed = seg.trim();
    if (!trimmed)
        return false;
    const w = shellWords(trimmed).slice(0, 48);
    let i = skipPrefixWords(w);
    if (i >= w.length)
        return false;
    const prog = gitBase(w[i]);
    if (prog === 'cd' || prog === 'pwd')
        return true;
    if (mutatingArgs(w.slice(i)))
        return false;
    if (VERIFY_RUNNER_DIRECT.has(prog))
        return true;
    if (VERIFY_LAUNCHERS.has(prog)) {
        let j = i + 1;
        while (j < w.length && w[j].startsWith('-'))
            j++;
        return j < w.length && VERIFY_RUNNER_DIRECT.has(gitBase(w[j]));
    }
    if (VERIFY_PKG_MGR.has(prog)) {
        const sub = (w[i + 1] ?? '').toLowerCase();
        if (sub === 'test')
            return true;
        if (sub === 'dlx' || sub === 'exec') {
            let j = i + 2;
            while (j < w.length && w[j].startsWith('-'))
                j++;
            return j < w.length && VERIFY_RUNNER_DIRECT.has(gitBase(w[j]));
        }
        if (sub === 'run' || sub === 'run-script') {
            const script = (w[i + 2] ?? '').toLowerCase();
            return /^(?:test|lint|check|typecheck|build)(?:[:_-][a-z0-9_-]+)?$/i.test(script);
        }
        return false;
    }
    if (prog === 'node')
        return w.slice(i + 1).some((t) => t === '--test');
    if (prog === 'cargo') {
        const sub = (w[i + 1] ?? '').toLowerCase();
        return sub === 'test' || sub === 'check' || sub === 'build' || sub === 'clippy';
    }
    if (prog === 'go') {
        const sub = (w[i + 1] ?? '').toLowerCase();
        return sub === 'test' || sub === 'vet' || sub === 'build';
    }
    return false;
}
export function verificationKey(input) {
    const cmd = safeString(data(input, 'command')).trim();
    if (!cmd || cmd.length > KEY_MAX || protectedShell(cmd))
        return '';
    const stripped = cmd.replace(/(?:^|(?<=\s))(?:[12]>&[12]|[12]?>\s*\/dev\/null)(?=\s|$)/g, ' ').replace(/\$\?/g, '0').trim();
    if (!stripped || /[><`\r\n\x00]|\$\(|\$\{|\$[A-Za-z_]|(?:^|[^&])&(?:[^&]|$)/.test(stripped))
        return '';
    const segments = splitSegments(stripped);
    if (!segments.length || segments.length > 8)
        return '';
    let hasVerify = false;
    for (const seg of segments) {
        const w = shellWords(seg.trim()).slice(0, 48);
        const i = skipPrefixWords(w);
        if (i >= w.length)
            return '';
        const prog = gitBase(w[i]);
        if (prog === 'cd' || prog === 'pwd')
            continue;
        if (!isVerificationSegment(seg))
            return '';
        hasVerify = true;
    }
    if (!hasVerify)
        return '';
    const wd = safeString(data(input, 'workdir')), cw = safeString(data(input, 'cwd'));
    if (wd.length > KEY_MAX || cw.length > KEY_MAX)
        return '';
    return JSON.stringify(['verify', [wd, cw], stripped.replace(/\s+/g, ' ')]);
}

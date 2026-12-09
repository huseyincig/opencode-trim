import { isAbsolute, posix as posixPath, win32 as win32Path } from 'node:path';
import { splitSegments, shellWords, skipPrefixWords } from "../families/util.js";
import { GIT_VALUE, KEY_MAX, at, data, gitBase, isArr, obj, pathOf, safeString, trapped } from "./data.js";
export const INSTRUCTION_PATH = /(?:^|[/\\])(?:AGENTS|PROTOCOL|CLAUDE|GEMINI|SECURITY|POLICY|INSTRUCTIONS|CONTRIBUTING|README|SKILL)\.md$|(?:^|[/\\])(?:opencode|plugin|secrets)\.jsonc?$|(?:^|[/\\])(?:\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa|dsa)(?:_sk)?)$|(?:^|[/\\])\.env(?:\.[^/\\]+)?$/i;
export const FILE_WRITE_TOOL = /^(?:edit|write|patch|apply_patch|[a-z][a-z0-9]{1,24}[_-](?:edit|write|patch|replace|create|delete))$/i;
export const READONLY_TOOL_SUFFIX = /^(?:[a-z][a-z0-9]{1,24}[_-])(?:read|grep|glob|ls|list|search|find|zoom|outline|inspect|view|lookup|symbols?|references|definitions?|callers|callees|imports|tree|stat)$/i;
export const READONLY_EPHEMERAL_SUFFIX = /^(?:[a-z][a-z0-9]{1,24}[_-])(?:status|watch|logs?|poll|check)$/i;
const LIVE_DISK_TOOLS = new Set(['read', 'grep', 'glob', 'ls', 'list', 'search', 'find']);
const LIVE_DISK_SHELL_READERS = new Set(['ls', 'cat', 'nl', 'sed', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'tree', 'wc', 'stat', 'file', 'bat']);
const LIVE_DISK_SHELL_NAV = new Set(['cd', 'pwd']);
/** True for tools that inspect live files/code on disk (should be re-read live, never vaulted as stale snapshots). */
export function isLiveDiskTool(name) {
    if (typeof name !== 'string' || !name)
        return false;
    const n = name.trim().toLowerCase();
    return LIVE_DISK_TOOLS.has(n) || READONLY_TOOL_SUFFIX.test(n);
}
/** True for live-disk tools OR pure file/dir-reading shell commands (`sed -n`, `cat`, `head`, `tail`, `grep`, `rg`, `wc`, `ls`, `find`, `tree`, `nl`). */
export function isLiveDiskOutput(name, input) {
    if (isLiveDiskTool(name))
        return true;
    if (typeof name !== 'string')
        return false;
    const n = name.trim().toLowerCase();
    if (n !== 'shell' && n !== 'bash')
        return false;
    const cmd = safeString(data(input, 'command')).trim();
    if (!cmd)
        return false;
    const segments = splitSegments(cmd);
    if (!segments.length || segments.length > 16)
        return false;
    let hasReader = false;
    for (const rawSeg of segments) {
        const w = shellWords(rawSeg).slice(0, 48);
        const i = skipPrefixWords(w);
        if (i >= w.length)
            return false;
        const prog = gitBase(w[i]);
        if (LIVE_DISK_SHELL_READERS.has(prog)) {
            hasReader = true;
            continue;
        }
        if (LIVE_DISK_SHELL_NAV.has(prog))
            continue;
        return false;
    }
    return hasReader;
}
export function touchesInstructionTarget(input) {
    if (!obj(input) || trapped(input))
        return false;
    if (INSTRUCTION_PATH.test(pathOf(input)))
        return true;
    for (const k of ['include', 'glob', 'file', 'target', 'filename']) {
        const v = data(input, k);
        if (typeof v === 'string' && v && v.split(/[\s,]+/).some((t) => t && INSTRUCTION_PATH.test(t)))
            return true;
    }
    const pat = data(input, 'pattern');
    if (typeof pat === 'string' && pat && INSTRUCTION_PATH.test(pat.trim()))
        return true;
    return false;
}
export function normalizeTargetPath(raw, baseDir) {
    if (typeof raw !== 'string' || !raw || raw.includes('\0') || raw.length > KEY_MAX)
        return '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '.')
        return '';
    const isWinBase = typeof baseDir === 'string' && (/^[a-z]:[\\/]/i.test(baseDir) || baseDir.startsWith('\\\\'));
    const isWinRaw = /^[a-z]:[\\/]/i.test(trimmed) || trimmed.startsWith('\\\\');
    if (isWinRaw || isWinBase) {
        const resolved = (isWinRaw || !baseDir) ? win32Path.normalize(trimmed) : win32Path.resolve(baseDir, trimmed);
        const norm = resolved.replace(/\\/g, '/');
        return /^[A-Z]:\//.test(norm) ? norm[0].toLowerCase() + norm.slice(1) : norm;
    }
    if (trimmed.startsWith('/'))
        return posixPath.normalize(trimmed);
    if (typeof baseDir === 'string' && baseDir) {
        const cleanBase = baseDir.replace(/\\/g, '/');
        const cleanRaw = trimmed.replace(/\\/g, '/');
        if (isAbsolute(baseDir))
            return posixPath.resolve(cleanBase, cleanRaw);
        let joined = posixPath.normalize(posixPath.join(cleanBase, cleanRaw));
        while (joined.startsWith('./'))
            joined = joined.slice(2);
        return joined === '.' ? '' : joined;
    }
    let p = posixPath.normalize(trimmed.replace(/\\/g, '/'));
    while (p.startsWith('./'))
        p = p.slice(2);
    return p === '.' ? '' : p;
}
export function extractWritePaths(part, input, baseDir) {
    const paths = [];
    const push = (v) => { const n = normalizeTargetPath(v, baseDir); if (n)
        paths.push(n); };
    if (obj(input) && !trapped(input)) {
        push(data(input, 'filePath') ?? data(input, 'path') ?? data(input, 'file_path'));
    }
    const meta = data(data(part, 'state'), 'metadata') ?? data(data(part, 'result'), 'metadata') ?? data(part, 'metadata');
    if (obj(meta) && !trapped(meta)) {
        const files = data(meta, 'files');
        if (isArr(files) && !trapped(files)) {
            const lim = Math.min(files.length, 64);
            for (let i = 0; i < lim; i++) {
                const f = at(files, i);
                if (!obj(f) || trapped(f))
                    continue;
                push(data(f, 'filePath') ?? data(f, 'path'));
                push(data(f, 'movePath'));
            }
        }
    }
    return paths;
}
export function pathsMatchForStaleRead(readPath, writePath) {
    if (!readPath || !writePath)
        return false;
    return readPath === writePath;
}
const SHELL_WRITE_VAL_FLAGS = new Set([
    '-c', '--config', '--ignore-path', '--parser', '--plugin', '--tab-width', '--print-width',
    '--config-path', '--resolve-plugins-relative-to', '--rulesdir', '--ext', '--format', '-f',
    '--output-file', '-o', '--cache-location', '--fix-type', '--stdin-filename', '--edition',
]);
function isConcreteShellFileTarget(raw) {
    const s = raw.trim();
    if (!s || s === '.' || s === '..' || s === '-' || s === '/dev/null' || s.startsWith('-'))
        return false;
    if (s.length > KEY_MAX || /[*?[\]$`<>|\r\n\x00]/.test(s))
        return false;
    return true;
}
function extractRedirectTargets(seg) {
    const targets = [];
    let q = '';
    for (let i = 0; i < seg.length; i++) {
        const ch = seg[i];
        if (q) {
            if (ch === '\\' && q === '"' && i + 1 < seg.length) {
                i++;
                continue;
            }
            if (ch === q)
                q = '';
            continue;
        }
        if (ch === "'" || ch === '"') {
            q = ch;
            continue;
        }
        if (ch === '\\' && i + 1 < seg.length) {
            i++;
            continue;
        }
        if (ch !== '>')
            continue;
        let j = i + 1;
        if (seg[j] === '>')
            j++;
        // Skip fd duplication such as 2>&1
        if (seg[j] === '&')
            continue;
        while (j < seg.length && /\s/.test(seg[j]))
            j++;
        if (j >= seg.length)
            continue;
        let tok = '';
        const tq = seg[j] === '"' || seg[j] === "'" ? seg[j++] : '';
        while (j < seg.length) {
            const c = seg[j];
            if (tq) {
                if (c === '\\' && tq === '"' && j + 1 < seg.length) {
                    tok += seg[++j];
                    j++;
                    continue;
                }
                if (c === tq) {
                    j++;
                    break;
                }
                tok += c;
            }
            else {
                if (/[\s;|&<>]/.test(c))
                    break;
                if (c === '\\' && j + 1 < seg.length) {
                    tok += seg[++j];
                    j++;
                    continue;
                }
                tok += c;
            }
            j++;
        }
        if (isConcreteShellFileTarget(tok))
            targets.push(tok);
        i = j - 1;
    }
    return targets;
}
function collectShellPositionals(list, startAt = 0, valFlags = SHELL_WRITE_VAL_FLAGS) {
    const out = [];
    let afterDashDash = false;
    for (let k = startAt; k < list.length; k++) {
        const tok = list[k];
        if (!afterDashDash && tok === '--') {
            afterDashDash = true;
            continue;
        }
        if (!afterDashDash && tok.startsWith('-')) {
            if (!tok.includes('=') && valFlags.has(tok))
                k++;
            continue;
        }
        out.push(tok);
    }
    return out;
}
/** Track chained `cd <dir>` within one shell invocation; fail closed (null) on dynamic/bare cd. */
function resolveCdTarget(dirArg, curDir) {
    if (!dirArg || dirArg === '-' || dirArg.startsWith('~') || dirArg.startsWith('-') || dirArg.length > KEY_MAX || /[*?[\]$`<>|\r\n\x00]/.test(dirArg))
        return null;
    if (curDir === null && !isAbsolute(dirArg) && !/^[a-z]:[\\/]/i.test(dirArg))
        return null;
    const nextDir = dirArg === '.' ? (curDir ?? '.') : normalizeTargetPath(dirArg, curDir ?? undefined);
    return nextDir || null;
}
/** Unwrap npx/bunx and npm/pnpm/yarn/bun exec/dlx launchers to inspect the underlying formatter/linter. */
function unwrapShellLauncher(prog, idx, words) {
    if (prog === 'npx' || prog === 'bunx') {
        idx++;
        while (idx < words.length && words[idx].startsWith('-')) {
            idx += (words[idx] === '-p' || words[idx] === '--package') ? 2 : 1;
        }
        if (idx >= words.length)
            return null;
        return { prog: gitBase(words[idx]), idx };
    }
    if (prog === 'npm' || prog === 'pnpm' || prog === 'yarn' || prog === 'bun') {
        const sub = (words[idx + 1] ?? '').toLowerCase();
        if (sub !== 'exec' && sub !== 'dlx' && sub !== 'x')
            return null;
        idx += 2;
        while (idx < words.length && words[idx].startsWith('-'))
            idx++;
        if (idx >= words.length)
            return null;
        return { prog: gitBase(words[idx]), idx };
    }
    return { prog, idx };
}
function shellArgsAfter(words, idx) {
    const args = [];
    for (let k = idx + 1; k < words.length; k++) {
        const tok = words[k];
        if (/^(?:\d?>|>>|&>)/.test(tok)) {
            if (/^(?:\d?>|>>|&>)$/.test(tok))
                k++;
            continue;
        }
        args.push(tok);
    }
    return args;
}
function extractFormatterTargets(prog, args, curDir, add) {
    if (prog === 'prettier') {
        if (args.some((t) => t === '--write' || t === '-w')) {
            for (const p of collectShellPositionals(args))
                add(p, curDir);
        }
    }
    else if (prog === 'eslint') {
        if (args.some((t) => t === '--fix' || t === '--fix-type' || t.startsWith('--fix-type='))) {
            for (const p of collectShellPositionals(args))
                add(p, curDir);
        }
    }
    else if (prog === 'biome') {
        if (args.some((t) => t === '--write' || t === '--apply' || t === '--apply-unsafe')) {
            const startAt = args[0] && !args[0].startsWith('-') && /^(?:check|format|lint|migrate)$/i.test(args[0]) ? 1 : 0;
            for (const p of collectShellPositionals(args, startAt))
                add(p, curDir);
        }
    }
}
function extractLanguageFormatterTargets(prog, args, curDir, add) {
    if (prog === 'ruff') {
        const sub = (args[0] ?? '').toLowerCase();
        if (sub === 'format' && !args.some((t) => t === '--check' || t === '--diff')) {
            for (const p of collectShellPositionals(args, 1))
                add(p, curDir);
        }
        else if (sub === 'check' && args.some((t) => t === '--fix')) {
            for (const p of collectShellPositionals(args, 1))
                add(p, curDir);
        }
    }
    else if (prog === 'gofmt') {
        if (args.some((t) => t === '-w')) {
            for (const p of collectShellPositionals(args))
                add(p, curDir);
        }
    }
    else if (prog === 'rustfmt') {
        if (!args.some((t) => t === '--check')) {
            for (const p of collectShellPositionals(args))
                add(p, curDir);
        }
    }
}
function extractGitTargets(prog, args, curDir, add) {
    if (prog !== 'git')
        return;
    let g = 0;
    let gitDir = curDir;
    while (g < args.length && args[g].startsWith('-')) {
        if (args[g] === '-C' && args[g + 1] && isConcreteShellFileTarget(args[g + 1])) {
            const cArg = args[g + 1];
            gitDir = (gitDir === null && !isAbsolute(cArg) && !/^[a-z]:[\\/]/i.test(cArg))
                ? null
                : (normalizeTargetPath(cArg, gitDir ?? undefined) || gitDir);
            g += 2;
        }
        else {
            g += GIT_VALUE.has(args[g]) ? 2 : 1;
        }
    }
    const sub = (args[g] ?? '').toLowerCase();
    const rest = args.slice(g + 1);
    if (sub === 'checkout') {
        const dd = rest.indexOf('--');
        if (dd >= 0) {
            for (const p of rest.slice(dd + 1))
                add(p, gitDir);
        }
    }
    else if (sub === 'restore') {
        const hasStaged = rest.some((t) => t === '--staged' || t === '-S');
        const hasWorktree = rest.some((t) => t === '--worktree' || t === '-W');
        if (!hasStaged || hasWorktree) {
            const gitVal = new Set(['-s', '--source', '--conflict']);
            for (const p of collectShellPositionals(rest, 0, gitVal))
                add(p, gitDir);
        }
    }
    else if (sub === 'rm') {
        if (!rest.some((t) => t === '--cached' || t === '-n' || t === '--dry-run')) {
            for (const p of collectShellPositionals(rest, 0, new Set()))
                add(p, gitDir);
        }
    }
}
function parseSedFilePositionals(args) {
    let hasExplicitScript = false;
    const pos = [];
    for (let k = 0; k < args.length; k++) {
        const tok = args[k];
        if (tok === '--') {
            pos.push(...args.slice(k + 1));
            break;
        }
        if (tok === '-e' || tok === '-f' || tok === '--expression' || tok === '--file') {
            hasExplicitScript = true;
            k++;
            continue;
        }
        if (tok.startsWith('-e') || tok.startsWith('-f') || tok.startsWith('--expression=') || tok.startsWith('--file=')) {
            hasExplicitScript = true;
            continue;
        }
        if (tok.startsWith('-'))
            continue;
        pos.push(tok);
    }
    return hasExplicitScript ? pos : pos.slice(1);
}
function extractSedTargets(prog, args, curDir, add) {
    if (prog !== 'sed')
        return;
    if (!args.some((t) => /^-(?:[A-Za-z]*i|-in-place)(?:=|$)/.test(t)))
        return;
    for (const p of parseSedFilePositionals(args))
        add(p, curDir);
}
function extractFileOpTargets(prog, args, curDir, add) {
    if (prog === 'rm' || prog === 'touch' || prog === 'truncate') {
        const valF = prog === 'truncate' ? new Set(['-s', '--size', '-r', '--reference']) : new Set();
        for (const p of collectShellPositionals(args, 0, valF))
            add(p, curDir);
    }
    else if (prog === 'mv') {
        for (const p of collectShellPositionals(args, 0, new Set(['-t', '--target-directory', '-S', '--suffix'])))
            add(p, curDir);
    }
    else if (prog === 'cp') {
        const pos = collectShellPositionals(args, 0, new Set(['-t', '--target-directory', '-S', '--suffix']));
        if (pos.length >= 2)
            add(pos[pos.length - 1], curDir);
    }
}
function extractProgWriteTargets(prog, args, curDir, add) {
    extractFormatterTargets(prog, args, curDir, add);
    extractLanguageFormatterTargets(prog, args, curDir, add);
    extractGitTargets(prog, args, curDir, add);
    extractSedTargets(prog, args, curDir, add);
    extractFileOpTargets(prog, args, curDir, add);
}
/**
 * Extract concrete canonical file paths modified by a completed mutating shell command
 * (formatters, auto-fixers, git restore/checkout/rm, sed -i, rm/mv/cp/touch, or output redirects).
 * Pure syntactic, bounded, fail-closed: globs, variables, check-only flags, and staged-only ops yield [].
 */
export function extractShellWritePaths(command, baseDir) {
    if (typeof command !== 'string' || !command.trim() || command.length > 2048 || command.includes('\0'))
        return [];
    const segments = splitSegments(command);
    if (!segments.length || segments.length > 8)
        return [];
    const found = new Set();
    const add = (raw, dir) => {
        if (found.size >= 32 || !isConcreteShellFileTarget(raw))
            return;
        if (dir === null && !isAbsolute(raw) && !/^[a-z]:[\\/]/i.test(raw))
            return;
        const norm = normalizeTargetPath(raw, dir ?? undefined);
        if (norm && norm !== '/dev/null')
            found.add(norm);
    };
    let curDir = baseDir;
    for (const rawSeg of segments) {
        const seg = rawSeg.trim();
        if (!seg)
            continue;
        for (const redir of extractRedirectTargets(seg))
            add(redir, curDir);
        const words = shellWords(seg).slice(0, 48);
        let idx = skipPrefixWords(words);
        if (idx >= words.length)
            continue;
        let prog = gitBase(words[idx]);
        if (prog === 'cd') {
            curDir = resolveCdTarget(words[idx + 1]?.trim(), curDir);
            continue;
        }
        const launcher = unwrapShellLauncher(prog, idx, words);
        if (!launcher)
            continue;
        prog = launcher.prog;
        idx = launcher.idx;
        extractProgWriteTargets(prog, shellArgsAfter(words, idx), curDir, add);
    }
    return [...found];
}

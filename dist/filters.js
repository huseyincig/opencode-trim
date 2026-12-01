/** Command-aware, declarative, bounded line filters. No shell command execution. */
import { isProtectedGit, skipPrefixWords, splitSegments, shellWords, MAX_COMMAND_CHARS, MAX_SEGMENTS } from "./git.js";
import { FAILURE as D_FAILURE, WARNING as D_WARNING, STACK as D_STACK, isImportantLine, isExitNotice } from "./diagnostics.js";
const DIAGNOSTIC = /\b(?:fail(?:ed|ure)?|error|exception|fatal|panic|traceback|assertion|denied|unauthorized|warning|warn|deprecated|security|permission|vulnerab|critical|high severity|CVE-\d{4})\b|\bTS\d{4}\b|\bE\d{3,}\b|✗|❌/i;
const SUMMARY = /(?:^\s*(?:Test Files|Test Suites:|Tests|Ran|BUILD\s+(?:SUCCESSFUL|FAILED)|Found\s+\d+\s+errors?|Checked\s+\d+\s+files?|Code style|Successfully installed|Installed\s+\d+\s+packages?|=+\s*\d+\s+(?:passed|failed)|exit\s*(?:code|status)|finished|completed|success|done)\b|\b\d+\s+(?:passed|failed|skipped|warnings?|errors?)\b)/im;
const PATH = /\b(?:[\w.-]{1,120}[/\\]){1,16}[\w.-]{1,120}(?::\d+(?::\d+)?)?/;
const STACK = D_STACK;
const BUILTINS = {
    npm: [/^\s*(?:npm (?:notice|sill|verb)\b|\[={3,}>+\]\s*\d+%)/i],
    pnpm: [/^\s*(?:Progress:|Packages:\s+[+\-]|Downloading\s+\d)/i],
    bun: [/^\s*(?:Resolved:\s+\d+|Downloaded:\s+\d+|\[\d+\/\d+\]\s+installing)/i],
    cargo: [/^\s*Compiling\s+[\w-]+\s+v\d+[^\n]*$/i, /^\s*Downloading\s+[\w-]+\s+v\d+/i],
    docker: [/^\s*(?:\d+(?:\.\d+)?%|Pulling fs layer|Waiting|Downloading|Extracting)\s*$/i],
    kubectl: [/^\s*\.+\s*$/],
    pip: [/^\s*(?:Downloading|Installing collected packages|Collecting)\s+[\w_.-]+/i],
    uv: [/^\s*(?:Resolved|Prepared|Audited)\s+\d+\s+packages?\b/i],
    gradle: [/^\s*> Task\s+:[\w:-]+\s+UP-TO-DATE\s*$/i],
    make: [/^\s*make\[\d+\]: (?:Entering|Leaving) directory\b/i],
    terraform: [/^\s*Refreshing state\.\.\.\s*$/i],
    curl: [/^\s*%\s+Total\s+%\s+Received\s+%\s+Xferd\b/i],
    wget: [/^\s*\d+%\s+\[=+>?.*\]\s*\d+/],
    xcodebuild: [/^\s*CompileAssetCatalogVariant\s+.*\bnormal\b/],
    helm: [/^\s*Pulled:\s+[^\s]+\s*$/],
    ansible: [/^\s*skipping:\s+\[[^\]]+\]\s*$/i],
    aws: [/^\s*upload:\s+.*\s+to\s+.*\s+\(.*\)$/i],
    psql: [/^\s*NOTICE:\s+relation\s+.*\s+already exists, skipping\s*$/i],
    deno: [/^\s*Download\s+https?:\/\/\S+\s*$/],
    gh: [/^\s*✓\s+Downloaded\s+.*\s*$/],
    prettier: [/^\s*Checking formatting\.\.\.\s*$/i],
    playwright: [/^\s*Running\s+\d+\s+tests?\s+using\s+\d+\s+workers?\s*$/i],
    next: [/^\s*○\s+Compiling.*$/],
    go: [/^\s*go:\s+downloading\s+[^\n]+$/],
    pytest: [/^\s*\.{20,}(?:\s+\[\s*\d+%\])?\s*$/],
};
const PROTECTED_CRYPTO_PROGS = new Set(['openssl', 'gpg', 'base64', 'ssh-keygen']);
const FILE_READ_PROGS = new Set(['head', 'tail', 'more', 'less', 'grep', 'rg', 'cat', 'sed', 'awk', 'nl', 'bat']);
const SECRET_FILE_RE = /(?:^|[\/\\:])(?:\.env(?:\.\w+)?|[^\/\\]*\.(?:pem|key)|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa|dsa)(?:_sk)?|secrets\.json)$/i;
const GH_VALUE_OPTS = new Set(['-R', '--repo', '--hostname', '-h']);
const GH_PROTECTED_FLAGS = /^--(?:json|jq|patch|raw|template)(?:=|$)|^-(?:q|t)$/;
function execBase(w) {
    return (w.replace(/^[({]+/, '').replace(/[)}]+$/, '').replace(/\\/g, '/').split('/').at(-1) ?? '').replace(/\.(?:exe|cmd)$/i, '').toLowerCase();
}
function isProtectedSegment(seg) {
    const raw = shellWords(seg);
    if (!raw.length)
        return false;
    const words = raw.slice(0, 64).map((w) => w.replace(/^[({]+/, '').replace(/[)}]+$/, '')).filter(Boolean);
    const i = skipPrefixWords(words);
    if (i >= words.length)
        return false;
    const prog = execBase(words[i]);
    if (PROTECTED_CRYPTO_PROGS.has(prog))
        return true;
    if (prog === 'gh') {
        const rest = words.slice(i + 1);
        for (const a of rest) {
            if (GH_PROTECTED_FLAGS.test(a))
                return true;
        }
        let j = 0;
        while (j < rest.length && rest[j].startsWith('-')) {
            j += GH_VALUE_OPTS.has(rest[j]) ? 2 : 1;
        }
        const sub = (rest[j] ?? '').toLowerCase();
        const sub2 = (rest[j + 1] ?? '').toLowerCase();
        if (sub === 'api' || ((sub === 'pr' || sub === 'issue') && sub2 === 'diff'))
            return true;
    }
    if (FILE_READ_PROGS.has(prog)) {
        for (let j = i + 1; j < words.length; j++) {
            if (SECRET_FILE_RE.test(words[j]))
                return true;
        }
    }
    return false;
}
const DECLARATIVE = Object.freeze(['program', 'dropPrefixes', 'dropExact']);
const KNOWN_PROGRAMS = new Set(['npm', 'pnpm', 'bun', 'cargo', 'docker', 'kubectl', 'pip', 'uv', 'gradle', 'make', 'terraform', 'curl', 'wget', 'pytest', 'vitest', 'jest', 'tsc', 'eslint', 'biome', 'go', 'git', 'ruff', 'next', 'prettier', 'playwright', 'xcodebuild', 'helm', 'ansible', 'aws', 'psql', 'deno', 'gh']);
const LAUNCHER_VALUE_OPTS = {
    npx: new Set(['--package', '-p', '--call', '-c', '--node-options', '--shell', '--prefix', '--userconfig', '--cache', '--registry']),
    pnpx: new Set(['--package', '-p', '--call', '-c']),
    bunx: new Set(['--package', '-p']),
    uvx: new Set(['--from', '--with', '--with-editable', '--with-requirements', '--python', '-p', '-w', '--index', '--index-url', '--directory', '--project']),
};
export function programOf(command) {
    if (typeof command !== 'string')
        return '';
    // Inspect only the leading executable token (after skipping env/sudo/timeout/launcher wrappers),
    // never arbitrary argument tokens such as `grep npm build.log` or `echo npm install`.
    const rawTokens = (command.match(/(?:"[^"]*"|'[^']*'|[^\s]+)/g)?.slice(0, 24) ?? []).map(t => t.replace(/^['"]|['"]$/g, ''));
    for (let i = 0; i < rawTokens.length; i++) {
        const skipped = skipPrefixWords(rawTokens, i);
        if (skipped !== i) {
            i = skipped - 1;
            continue;
        }
        const raw = rawTokens[i];
        if (!raw)
            continue;
        const token = (raw.replace(/\\/g, '/').split('/').at(-1) ?? '').replace(/\.(?:exe|cmd)$/i, '').toLowerCase();
        if (!token)
            continue;
        if (token === 'python' || token === 'python3' || token === 'py') {
            if (rawTokens[i + 1] === '-m' && rawTokens[i + 2]) {
                const mod = rawTokens[i + 2].toLowerCase();
                return KNOWN_PROGRAMS.has(mod) ? mod : '';
            }
            return '';
        }
        const launcherOpts = LAUNCHER_VALUE_OPTS[token];
        if (launcherOpts) {
            while (i + 1 < rawTokens.length && rawTokens[i + 1].startsWith('-')) {
                const opt = rawTokens[i + 1];
                i++;
                if (opt === '--')
                    break;
                if (launcherOpts.has(opt))
                    i++;
            }
            continue;
        }
        if (token === 'run')
            continue;
        return KNOWN_PROGRAMS.has(token) ? token : '';
    }
    return '';
}
export function hasDiagnostic(line) { return DIAGNOSTIC.test(line) || D_FAILURE.test(line) || D_WARNING.test(line) || SUMMARY.test(line) || STACK.test(line) || isImportantLine(line); }
export function hasFailure(line) { return DIAGNOSTIC.test(line) && /\b(?:fail(?:ed|ure)?|error|exception|fatal|panic|traceback|assertion|denied|unauthorized|vulnerab|CVE-\d{4})\b|\bTS\d{4}\b/i.test(line); }
export function hasImportantPath(line) { return PATH.test(line) || STACK.test(line); }
export function isProtectedCommand(command) {
    if (typeof command !== 'string' || !command)
        return false;
    if (isProtectedGit(command))
        return true;
    const bounded = command.length > MAX_COMMAND_CHARS ? command.slice(0, MAX_COMMAND_CHARS) : command;
    const segs = splitSegments(bounded);
    for (const seg of segs.slice(0, MAX_SEGMENTS)) {
        if (isProtectedSegment(seg))
            return true;
    }
    return false;
}
/** Drops only user-configured filterRules lines for `programs` (a program name or list). Diagnostics, summaries and anchors are always kept. */
export function applyCustomRules(programs, text, options) {
    const names = new Set([programs].flat().filter(Boolean));
    const rules = (options.filterRules ?? []).filter((x) => names.has(x.program));
    if (!rules.length || typeof text !== 'string')
        return { text, dropped: 0 };
    const keep = [];
    let dropped = 0;
    for (const line of text.split('\n')) {
        const t = line.trim();
        if (!t || isExitNotice(line) || hasDiagnostic(line) || hasImportantPath(line)) {
            keep.push(line);
            continue;
        }
        if (rules.some((r) => r.dropExact.includes(t) || r.dropPrefixes.some((x) => t.startsWith(x))))
            dropped++;
        else
            keep.push(line);
    }
    if (!dropped || !keep.some(x => x.trim()))
        return { text, dropped: 0 };
    return { text: `[${dropped} low-value lines omitted]\n${keep.join('\n')}`, dropped };
}
export function applyLineFilters(command, text, options) {
    const program = programOf(command);
    const patterns = BUILTINS[program] ?? [];
    const rules = (options.filterRules ?? []).filter((x) => x.program === program);
    if (!patterns.length && !rules.length)
        return { text, dropped: 0, program };
    const lines = text.split('\n');
    let dropped = 0;
    const keep = [];
    for (const line of lines) {
        const t = line.trim();
        // Always preserve diagnostics, result summaries and file-path anchors.
        if (isExitNotice(line) || hasDiagnostic(line) || hasImportantPath(line) || !t) {
            keep.push(line);
            continue;
        }
        const builtin = patterns.some((re) => re.test(line));
        const custom = rules.some((r) => r.dropExact.includes(t) || r.dropPrefixes.some((x) => t.startsWith(x)));
        if (builtin || custom)
            dropped++;
        else
            keep.push(line);
    }
    if (!dropped || !keep.some(x => x.trim()))
        return { text, dropped: 0, program };
    // Show that content was withheld. Exact line counts are retained.
    return { text: `[${dropped} low-value lines omitted]\n${keep.join('\n')}`, dropped, program };
}
export const BUILTIN_PROGRAMS = Object.freeze(Object.keys(BUILTINS));

/** Command-aware, declarative, bounded line filters. No shell command execution. */
import { isProtectedGit, skipPrefixWords } from "./git.js";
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
const PROTECTED_INPUT = /(?:^|\s)(?:git\s+(?:diff|show|blame|apply|patch)|gh\s+(?:api\b|(?:pr|issue)\s+diff\b|\S[^\n|;&]*\s--(?:json|jq|patch|raw)\b)|openssl\b|gpg\b|base64\b|ssh-keygen\b|cat\s+[^|;]+(?:\.pem|\.key|\.env)\b|\b(?:head|tail|more|less|grep|rg|cat|sed|awk|nl|bat)\b[^|;&\n]*(?:\.env(?:\.\w+)?|\.pem|\.key|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa|dsa)(?:_sk)?|secrets\.json)(?![\w.-]))/i;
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
export function isProtectedCommand(command) { return typeof command === 'string' && (PROTECTED_INPUT.test(command) || isProtectedGit(command)); }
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

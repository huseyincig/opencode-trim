import { skipPrefixWords } from "./git.js";
import { SUMMARY as D_SUMMARY, FAILURE as D_FAILURE, WARNING as D_WARNING, STACK as D_STACK, CODE as D_CODE, SUCCESS_ROW, isImportantLine } from "./diagnostics.js";
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]{0,4096}(?:\x07|\x1b\\)|[PX^_][\s\S]{0,4096}?\x1b\\|[@-_])/g;
export const SUMMARY = /(?:^\s*(?:Test Files|Test Suites:|Tests|Ran|BUILD\s+(?:SUCCESSFUL|FAILED)|Found\s+\d+\s+errors?|Checked\s+\d+\s+files?|Code style|Successfully installed|Installed\s+\d+\s+packages?|=+\s*\d+\s+(?:passed|failed)|exit\s*(?:code|status)|finished|completed|success|done)\b|\b\d+\s+(?:passed|failed|skipped|errors?|warnings?)\b)/im;
/** Central rule: failure/warning/summary/stack/anchor/code lines (unified with src/diagnostics.ts). */
export function importantLine(line) {
    if (D_FAILURE.test(line) || D_WARNING.test(line) || SUMMARY.test(line) || D_STACK.test(line) || D_SUMMARY.test(line))
        return true;
    if (SUCCESS_ROW.test(line))
        return D_FAILURE.test(line) || D_WARNING.test(line) || D_STACK.test(line) || D_CODE.test(line);
    return isImportantLine(line);
}
export function stripAnsi(input) {
    return input.replace(ANSI, "").replace(/\r\n?/g, "\n");
}
function applyBackspaces(line) {
    if (!line.includes("\x08"))
        return line;
    const chars = [];
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "\x08") {
            if (chars.length > 0)
                chars.pop();
        }
        else {
            chars.push(ch);
        }
    }
    return chars.join("");
}
/**
 * Bounded terminal control-sequence normalizer:
 * - Strips ANSI CSI, OSC (titles/hyperlinks), DCS/APC/PM/SOS, and 2-byte ESC sequences.
 * - Preserves CRLF line breaks while collapsing lone-CR progress overwrites to the
 *   final non-empty frame — without ever dropping an earlier diagnostic CR frame.
 * - Resolves bounded backspace spinner overwrites.
 */
export function normalizeTerminalText(input) {
    if (typeof input !== "string" || !input)
        return "";
    const stripped = input.replace(ANSI, "").replace(/\r\n/g, "\n");
    if (!stripped.includes("\r") && !stripped.includes("\x08"))
        return stripped;
    const rawLines = stripped.split("\n");
    const out = [];
    for (const rawLine of rawLines) {
        if (!rawLine.includes("\r")) {
            out.push(applyBackspaces(rawLine));
            continue;
        }
        const frames = rawLine.split("\r").map(applyBackspaces).filter((f) => f.length > 0);
        if (!frames.length) {
            out.push("");
            continue;
        }
        const last = frames[frames.length - 1];
        for (let i = 0; i < frames.length - 1; i++) {
            if (importantLine(frames[i]) && frames[i] !== last)
                out.push(frames[i]);
        }
        out.push(last);
    }
    return out.join("\n");
}
export function tokenizeCommand(command) {
    if (typeof command !== "string")
        return [];
    const raw = command.match(/(?:"[^"]*"|'[^']*'|[^\s]+)/g) ?? [];
    const out = [];
    for (const piece of raw.slice(0, 64)) {
        const word = piece.replace(/^["']|["']$/g, "");
        if (!word)
            continue;
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
            out.push(word);
            continue;
        }
        const winPath = /^(?:[A-Za-z]:\\|\\\\)/.test(word) || /\\[^\\/]*\.(?:exe|cmd|bat)$/i.test(word);
        out.push(((winPath ? word.replace(/\\/g, "/") : word).split("/").at(-1) ?? "").replace(/\.(?:exe|cmd)$/i, ""));
    }
    return out;
}
const PM_TERMINAL = new Set(["install", "i", "ci", "add", "remove", "rm", "uninstall", "update", "upgrade", "test", "t", "build", "start", "run", "run-script", "sync", "init", "publish", "audit", "outdated", "ls", "list", "link", "prune", "dedupe", "cache", "config", "info", "view", "pack", "version", "why", "create", "lock", "venv", "tree", "pip", "tool", "self", "python", "export", "fund", "rebuild", "store"]);
const PM_RUNNERS = new Set(["exec", "dlx", "x"]);
const LAUNCHER_VALUE_OPTS = {
    npx: new Set(["--package", "-p", "--call", "-c", "--node-options", "--shell", "--prefix", "--userconfig", "--cache", "--registry"]),
    pnpx: new Set(["--package", "-p", "--call", "-c"]),
    bunx: new Set(["--package", "-p"]),
    uvx: new Set(["--from", "--with", "--with-editable", "--with-requirements", "--python", "-p", "-w", "--index", "--index-url", "--default-index", "--extra-index-url", "--constraints", "--overrides", "--env-file", "--directory", "--project", "--config-file"]),
    pipx: new Set(["--spec", "--python", "--pip-args", "--index-url", "--verbosity"]),
};
const UV_RUN_VALUE_OPTS = new Set(["--with", "--with-editable", "--with-requirements", "-p", "--python", "--index", "--index-url", "--default-index", "--extra-index-url", "--constraints", "--overrides", "--env-file", "--directory", "--project", "--config-file", "--from"]);
const PM_RUNNER_VALUE_OPTS = new Set(["--package", "-p", "--call", "-c", "--workspace", "-w", "--prefix", "--registry", "--cache", "--userconfig", "--node-options", "--shell", "--filter", "--dir", "-C"]);
const POETRY_RUN_VALUE_OPTS = new Set(["--directory", "-C", "--project", "-P"]);
function skipOptions(tokens, i, valueOpts) {
    while (i + 1 < tokens.length && String(tokens[i + 1]).startsWith("-")) {
        if (tokens[i + 1] === "--")
            return i + 1;
        i += valueOpts.has(tokens[i + 1]) ? 2 : 1;
    }
    return i;
}
/** Finds the first real program token, skipping launchers; package-manager subcommands resolve to the manager. */
export function resolveProgram(tokens) {
    for (let i = 0; i < tokens.length; i++) {
        const skipped = skipPrefixWords(tokens, i);
        if (skipped !== i) {
            i = skipped - 1;
            continue;
        }
        const word = String(tokens[i]).toLowerCase();
        if (word === "python" || word === "python3" || word === "py") {
            if (tokens[i + 1] === "-m" && tokens[i + 2])
                return tokens[i + 2].toLowerCase();
            return word;
        }
        if (word === "go" && tokens[i + 1] === "test")
            return "go";
        if (LAUNCHER_VALUE_OPTS[word]) {
            const valueOpts = LAUNCHER_VALUE_OPTS[word];
            i = skipOptions(tokens, i, valueOpts);
            if (word === "pipx" && String(tokens[i + 1]).toLowerCase() === "run") {
                i++;
                i = skipOptions(tokens, i, valueOpts);
            }
            continue;
        }
        if (word === "npm" || word === "pnpm" || word === "yarn" || word === "bun") {
            const next = tokens[i + 1]?.toLowerCase();
            if (next && PM_RUNNERS.has(next)) {
                i = skipOptions(tokens, i + 1, PM_RUNNER_VALUE_OPTS);
                continue;
            }
            if (word === "npm" || !next || PM_TERMINAL.has(next) || next.startsWith("-"))
                return word;
            continue;
        }
        if (word === "uv" || word === "poetry") {
            const next = tokens[i + 1]?.toLowerCase();
            if (word === "uv" && (next === "run" || (next === "tool" && tokens[i + 2]?.toLowerCase() === "run"))) {
                i += next === "run" ? 1 : 2;
                i = skipOptions(tokens, i, UV_RUN_VALUE_OPTS);
                continue;
            }
            if (word === "poetry" && next === "run") {
                i = skipOptions(tokens, i + 1, POETRY_RUN_VALUE_OPTS);
                continue;
            }
            if (next === "run") {
                i++;
                continue;
            }
            return word;
        }
        return word;
    }
    return "";
}

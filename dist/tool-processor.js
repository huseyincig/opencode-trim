import { createHash } from 'node:crypto';
import { isAbsolute, normalize as normalizePath, relative as relativePath } from 'node:path';
import { CODE, hasFailureText, isExitNotice, MAX_LINE, STACK, WARNING } from "./diagnostics.js";
import { isProtectedCommand } from "./filters.js";
import { compressOutput, compactListPaths, dedupToolOutput, looksStructured, stripAnsi } from "./compress.js";
import { buildPreviewNotice, isLiveDiskOutput, isTrimMeshProtected, recoverableNotice } from "./prune.js";
import { EXPAND_TOOL_NAME, TOOL_NAME } from "./memory.js";
import { stampMeshMetadata, wasMeshBounded } from '../mesh/public.js';
import { EDIT_TOOLS, pruneEditDiagnostics, safeJsonLen } from "./edit-diagnostics.js";
export const SHELL_TOOLS = new Set(['shell', 'bash']);
const LIST_TOOLS = new Set(['grep', 'glob', 'ls', 'list', 'find']);
const EXIT_NOTICE = /(?:exit\s*code|timed out|interrupted|killed|failed)/i;
function obj(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** Tighten output line/char caps when session context pressure reaches force/critical bands. */
export function effectiveToolOptions(options, pressureRatio) {
    if (!options || typeof pressureRatio !== 'number' || !Number.isFinite(pressureRatio))
        return options;
    let scale = 1;
    if (pressureRatio >= options.pressureCriticalRatio)
        scale = 0.5;
    else if (pressureRatio >= options.pressureForceRatio)
        scale = 0.7;
    if (scale >= 1)
        return options;
    const maxOutputLines = Math.max(20, Math.round(options.maxOutputLines * scale));
    const maxOutputChars = Math.max(2000, options.minOutputChars, Math.round(options.maxOutputChars * scale));
    return { ...options, maxOutputLines, maxOutputChars };
}
/** Shorten absolute project directory prefix in built-in read tool header without touching file content. */
export function compactReadEnvelope(text, directory) {
    if (typeof text !== 'string' || typeof directory !== 'string' || !directory)
        return text;
    const m = text.match(/^Read file ([^\n]+?)(, lines \d+-\d+)?\n/);
    if (!m)
        return text;
    const absPath = normalizePath(m[1]);
    if (!isAbsolute(absPath))
        return text;
    const rel = relativePath(directory, absPath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || isAbsolute(rel))
        return text;
    return `Read file ${rel}${m[2] ?? ''}\n${text.slice(m[0].length)}`;
}
export function toolSessionOf(event) {
    for (const v of [event?.sessionID, event?.sessionId, event?.session?.id, event?.context?.sessionID]) {
        if (typeof v === 'string' && v)
            return v;
    }
    return undefined;
}
export function exitCodeOf(event) {
    let zero;
    for (const v of [event?.result?.output, event?.result, event?.result?.metadata, event?.input]) {
        if (!obj(v))
            continue;
        for (const key of ['exitCode', 'exit_code', 'exit']) {
            const n = v[key];
            if (!Number.isSafeInteger(n))
                continue;
            if (n !== 0)
                return n;
            zero = 0;
        }
    }
    return zero;
}
function keepsNotice(original, next) {
    if (isExitNotice(original) && !isExitNotice(next))
        return false;
    if (/\btimed out\b/i.test(original) && !/\btimed out\b/i.test(next))
        return false;
    return true;
}
function assignResult(event, next) {
    try {
        event.result = { ...event.result, ...next };
        return true;
    }
    catch {
        return false;
    }
}
function isEventMeshBounded(event, sid) {
    if (typeof sid !== 'string' || !sid)
        return false;
    for (const h of [event?.result, event, event?.result?.output]) {
        if (obj(h) && wasMeshBounded(h, sid))
            return true;
    }
    return false;
}
function isEventMeshProtected(event, sid) {
    return isTrimMeshProtected(event?.result, event, sid) || isTrimMeshProtected(event?.result?.output, event, sid);
}
function hasDedupeDiagnostic(text) {
    if (hasFailureText(text))
        return true;
    let start = 0, n = 0;
    while (start <= text.length) {
        if (++n > 20000)
            return true;
        let end = text.indexOf('\n', start);
        if (end < 0)
            end = text.length;
        const line = text.slice(start, Math.min(end, start + MAX_LINE));
        if (WARNING.test(line) || STACK.test(line) || CODE.test(line))
            return true;
        start = end + 1;
    }
    return false;
}
function prepareToolEvent(event, options, sink, runtime, vaultOverride) {
    if (event?.status !== 'completed')
        return { proceed: false, ok: false };
    const shell = SHELL_TOOLS.has(event?.tool);
    const isRead = event?.tool === 'read';
    const isEdit = EDIT_TOOLS.has(event?.tool);
    const dir = runtime?.directory;
    const sid = runtime?.sessionID ?? toolSessionOf(event);
    const code = exitCodeOf(event);
    if (runtime?.workingState && sid) {
        try {
            runtime.workingState.recordTool(sid, event, code, dir);
        }
        catch { /* observer only */ }
    }
    if (isEdit) {
        if (runtime?.dedupeRing && sid)
            runtime.dedupeRing.reset(sid);
        if (!options.toolFiltering || options.pruneUnrelatedDiagnostics === false || !obj(event.result))
            return { proceed: false, ok: false };
        if (isEventMeshProtected(event, sid))
            return { proceed: false, ok: false };
        const res = event.result;
        const pruned = pruneEditDiagnostics(event.tool, event.input, res.metadata, dir);
        if (!pruned.changed)
            return { proceed: false, ok: false };
        const beforeLen = safeJsonLen(res.metadata?.diagnostics ?? {});
        const afterLen = safeJsonLen(pruned.metadata?.diagnostics ?? {});
        const savedDiag = Math.max(0, beforeLen - afterLen);
        const applied = assignResult(event, { metadata: pruned.metadata });
        if (typeof sink === 'function') {
            try {
                sink({ kind: 'filtering', changed: applied, savedChars: applied ? savedDiag : 0 });
            }
            catch { /* observer only */ }
        }
        return { proceed: false, ok: applied };
    }
    const isWebFetch = event?.tool === 'webfetch';
    const virtThreshold = typeof options.virtualizeOutputChars === 'number' && Number.isSafeInteger(options.virtualizeOutputChars) ? options.virtualizeOutputChars : 0;
    const rawVault = vaultOverride ?? runtime?.vault;
    const virtVault = rawVault && typeof rawVault.store === 'function' && typeof rawVault.has === 'function' ? rawVault : null;
    if (isRead) {
        if (!options.toolFiltering || typeof dir !== 'string' || !dir)
            return { proceed: false, ok: false };
    }
    else if (isWebFetch) {
        if (!options.toolFiltering || virtThreshold <= 0 || !virtVault)
            return { proceed: false, ok: false };
    }
    else if (shell ? !options.shell : !options.toolFiltering || !LIST_TOOLS.has(event?.tool))
        return { proceed: false, ok: false };
    const result = event.result;
    if (!obj(result))
        return { proceed: false, ok: false };
    const rawContent = result.content;
    if (Array.isArray(rawContent) && rawContent.some((part) => !obj(part) || part.type !== 'text'))
        return { proceed: false, ok: false };
    const command = typeof event.input?.command === 'string' ? event.input.command : '';
    if (shell && !command)
        return { proceed: false, ok: false };
    const report = (didChange, savedChars) => {
        if (typeof sink !== 'function')
            return;
        try {
            sink({ kind: shell ? 'shell' : 'filtering', changed: didChange, savedChars });
        }
        catch { /* observer only */ }
    };
    if (isEventMeshProtected(event, sid) || (!isRead && isEventMeshBounded(event, sid))) {
        report(false, 0);
        return { proceed: false, ok: false };
    }
    return {
        proceed: true,
        ctx: {
            event, options, shell, isRead, isWebFetch, dir, sid, code, command, result,
            content: result.content, ring: runtime?.dedupeRing, virtThreshold, virtVault,
            nextContent: result.content, firstOriginal: null, firstNext: null, changed: false, saved: 0,
            primaryRaw: null, primaryFinal: null, primaryNoticePresent: false,
            dedupeSafe: false, dedupeKey: '', usedDedupeStub: false, usedVirtStub: false, report,
        },
    };
}
function transformToolContent(ctx) {
    const { shell, isRead, isWebFetch, dir, code, command, content } = ctx;
    const transformPart = (text, noticePresent) => {
        if (isRead) {
            const compacted = compactReadEnvelope(text, dir);
            return { text: compacted, changed: compacted !== text };
        }
        if (isWebFetch)
            return { text, changed: false };
        if (shell)
            return compressOutput({ command, text, exitCode: code, options: ctx.options, externalFailureNotice: noticePresent });
        const pathed = compactListPaths(text, dir, ctx.options);
        const baseText = pathed.changed ? pathed.text : text;
        const deduped = dedupToolOutput(baseText, ctx.options);
        if (deduped.changed)
            return { text: deduped.text, changed: true };
        return pathed.changed ? { text: pathed.text, changed: true } : { text, changed: false };
    };
    if (typeof content === 'string') {
        ctx.primaryRaw = content;
        const next = transformPart(content, false);
        if (next.changed && (!shell || keepsNotice(content, next.text))) {
            ctx.firstOriginal = content;
            ctx.firstNext = next.text;
            ctx.nextContent = next.text;
            ctx.primaryFinal = next.text;
            ctx.changed = true;
            ctx.saved += Math.max(0, content.length - next.text.length);
        }
        else {
            ctx.primaryFinal = content;
        }
        return;
    }
    if (!Array.isArray(content))
        return;
    ctx.nextContent = content.slice();
    let noticePresent = false;
    for (let i = 0; i < content.length; i++) {
        const part = content[i];
        if (obj(part) && part.type === 'text' && typeof part.text === 'string' && i > 0 && EXIT_NOTICE.test(part.text))
            noticePresent = true;
    }
    ctx.primaryNoticePresent = noticePresent;
    for (let i = 0; i < content.length; i++) {
        const part = content[i];
        if (!obj(part) || part.type !== 'text' || typeof part.text !== 'string')
            continue;
        if (i === 0)
            ctx.primaryRaw = part.text;
        const next = transformPart(part.text, noticePresent);
        if (!next.changed) {
            if (i === 0)
                ctx.primaryFinal = part.text;
            continue;
        }
        if (shell && !keepsNotice(part.text, next.text)) {
            if (i === 0)
                ctx.primaryFinal = part.text;
            continue;
        }
        if (i === 0) {
            ctx.firstOriginal = part.text;
            ctx.firstNext = next.text;
            ctx.primaryFinal = next.text;
        }
        ctx.nextContent[i] = { ...part, text: next.text };
        ctx.changed = true;
        ctx.saved += Math.max(0, part.text.length - next.text.length);
    }
}
function applyDedupeStub(ctx) {
    const { event, isRead, ring, sid, shell, code, command } = ctx;
    if (isRead || !ring || !sid || event?.codemode === true || (shell && code !== undefined && code !== 0) || ctx.primaryNoticePresent || ctx.primaryRaw === null || ctx.primaryFinal === null)
        return;
    const primaryRaw = ctx.primaryRaw, primaryFinal = ctx.primaryFinal;
    const strippedRaw = primaryRaw.includes('\x1b') ? stripAnsi(primaryRaw) : primaryRaw;
    const strippedFinal = primaryFinal === primaryRaw ? strippedRaw : (primaryFinal.includes('\x1b') ? stripAnsi(primaryFinal) : primaryFinal);
    ctx.dedupeSafe = (!shell || !isProtectedCommand(command)) && !looksStructured(strippedRaw) && !looksStructured(strippedFinal) && !strippedRaw.includes('\u0000') && !strippedFinal.includes('\u0000') && !isExitNotice(primaryRaw) && !/\btimed out\b/i.test(primaryRaw) && !hasDedupeDiagnostic(strippedRaw) && !hasDedupeDiagnostic(strippedFinal);
    if (!ctx.dedupeSafe)
        return;
    ctx.dedupeKey = shell ? command : safeJsonLen(event.input) ? JSON.stringify(event.input) : '';
    const stub = ring.lookup(sid, event.tool, ctx.dedupeKey, primaryFinal);
    if (!stub || stub.length >= primaryFinal.length || (shell && !keepsNotice(primaryRaw, stub)))
        return;
    const extraSaved = Math.max(0, primaryFinal.length - stub.length);
    if (typeof ctx.content === 'string') {
        ctx.nextContent = stub;
    }
    else if (Array.isArray(ctx.nextContent) && obj(ctx.nextContent[0])) {
        ctx.nextContent[0] = { ...ctx.nextContent[0], text: stub };
    }
    ctx.firstOriginal = primaryRaw;
    ctx.firstNext = stub;
    ctx.changed = true;
    ctx.saved += extraSaved;
    ctx.usedDedupeStub = true;
}
function applyVaultStub(ctx) {
    const { event, isRead, shell, code, command, virtThreshold, virtVault } = ctx;
    const isOwnRecallTool = event?.tool === EXPAND_TOOL_NAME || event?.tool === TOOL_NAME;
    if (ctx.usedDedupeStub || isRead || isOwnRecallTool || virtThreshold <= 0 || !virtVault || event?.codemode === true
        || (shell && code !== undefined && code !== 0) || ctx.primaryNoticePresent || ctx.primaryRaw === null || ctx.primaryFinal === null)
        return;
    if (ctx.primaryFinal.length < virtThreshold || isLiveDiskOutput(event.tool, event.input) || (shell && isProtectedCommand(command)))
        return;
    const primaryRaw = ctx.primaryRaw, primaryFinal = ctx.primaryFinal;
    const strippedRaw = primaryRaw.includes('\x1b') ? stripAnsi(primaryRaw) : primaryRaw;
    const strippedFinal = primaryFinal === primaryRaw ? strippedRaw : (primaryFinal.includes('\x1b') ? stripAnsi(primaryFinal) : primaryFinal);
    const virtSafe = !looksStructured(strippedRaw) && !looksStructured(strippedFinal) && !strippedRaw.includes('\u0000') && !strippedFinal.includes('\u0000') && !isExitNotice(primaryRaw) && !/\btimed out\b/i.test(primaryRaw) && !hasDedupeDiagnostic(strippedRaw) && !hasDedupeDiagnostic(strippedFinal);
    if (!virtSafe)
        return;
    const archiveText = primaryRaw;
    const refId = `trm_${createHash('sha256').update(`${ctx.sid ?? ''}\0virt\0${event.tool}\0${command}\0${archiveText}`).digest('hex').slice(0, 32)}`;
    try {
        virtVault.store(refId, { name: event.tool, input: event.input, original: archiveText, length: archiveText.length }, ctx.sid);
    }
    catch { /* best-effort vault store */ }
    if (!virtVault.has(refId))
        return;
    const lines = archiveText.split('\n').length;
    const estTok = Math.max(1, Math.ceil(archiveText.length / 3));
    const notice = recoverableNotice(refId, event.tool, estTok, lines, { truncated: archiveText.length > 1_000_000 });
    const stub = buildPreviewNotice(primaryFinal, notice, 4);
    if (stub.length >= primaryFinal.length || (shell && !keepsNotice(primaryRaw, stub)))
        return;
    const extraSaved = Math.max(0, primaryFinal.length - stub.length);
    if (typeof ctx.content === 'string') {
        ctx.nextContent = stub;
    }
    else if (Array.isArray(ctx.nextContent) && obj(ctx.nextContent[0])) {
        ctx.nextContent[0] = { ...ctx.nextContent[0], text: stub };
    }
    ctx.firstOriginal = primaryRaw;
    ctx.firstNext = stub;
    ctx.changed = true;
    ctx.saved += extraSaved;
    ctx.usedVirtStub = true;
}
function commitToolResult(ctx) {
    const { event, isRead, result, ring, sid } = ctx;
    if (!ctx.changed) {
        if (ctx.dedupeSafe && ctx.primaryFinal !== null && ring) {
            ring.record(sid, event.tool, ctx.dedupeKey, ctx.primaryFinal, false);
        }
        ctx.report(false, 0);
        return false;
    }
    const output = result.output;
    const baseMeta = obj(result.metadata) ? result.metadata : {};
    const hasConcreteSid = typeof sid === 'string' && sid.length > 0 && sid !== 'global';
    const patch = {
        content: ctx.nextContent,
        ...(isRead
            ? (obj(result.metadata) ? { metadata: baseMeta } : {})
            : hasConcreteSid
                ? {
                    metadata: stampMeshMetadata(sid, {
                        owner: 'opencode-trim',
                        kind: 'tool-output',
                        boundedBy: 'opencode-trim',
                        content: typeof ctx.nextContent === 'string' ? ctx.nextContent : { content: ctx.nextContent },
                    }, baseMeta),
                }
                : (obj(result.metadata) ? { metadata: baseMeta } : {})),
    };
    if (ctx.firstOriginal !== null && obj(output) && typeof output.output === 'string' && output.output === ctx.firstOriginal) {
        patch.output = { ...output, output: ctx.firstNext };
    }
    const applied = assignResult(event, patch);
    if (applied && ctx.dedupeSafe && ctx.primaryFinal !== null && ring) {
        ring.record(sid, event.tool, ctx.dedupeKey, ctx.primaryFinal, ctx.usedDedupeStub || ctx.usedVirtStub);
    }
    ctx.report(applied, applied ? ctx.saved : 0);
    return applied;
}
/**
 * Compress every text content part independently. Shell results carry the
 * command output in the first part and an exit/timeout notice in a later one;
 * the notice is left intact. When the structured output mirrors the first
 * part, it is updated too so stored and model-visible text stay consistent.
 */
export function processToolEvent(event, options, sink, runtime, vaultOverride) {
    const prepared = prepareToolEvent(event, options, sink, runtime, vaultOverride);
    if (!prepared.proceed)
        return prepared.ok;
    const ctx = prepared.ctx;
    transformToolContent(ctx);
    applyDedupeStub(ctx);
    applyVaultStub(ctx);
    return commitToolResult(ctx);
}

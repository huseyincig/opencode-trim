import { posix as posixPath, win32 as win32Path } from 'node:path';
export const EDIT_TOOLS = new Set(['edit', 'write', 'apply_patch']);
function obj(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function normDiagPath(value) {
    if (typeof value !== 'string' || !value || value.includes('\0'))
        return null;
    if (/^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value)) {
        return `win:${win32Path.normalize(value).replace(/\\/g, '/').replace(/^[A-Z]:/, (d) => d.toLowerCase())}`;
    }
    if (value.startsWith('/'))
        return `posix:${posixPath.normalize(value)}`;
    return null;
}
function resolveDiagFile(value, directory) {
    if (typeof value !== 'string' || !value || value.includes('\0'))
        return null;
    const base = normDiagPath(directory);
    if (base?.startsWith('posix:')) {
        if (value.includes('\\'))
            return null;
        return normDiagPath(posixPath.isAbsolute(value) ? value : posixPath.join(directory, value));
    }
    if (base?.startsWith('win:') && /^[\\/]/.test(value) && !/^\\\\[^\\]+\\[^\\]+/.test(value))
        return null;
    const direct = normDiagPath(value);
    if (direct)
        return direct;
    if (/^[a-z]:/i.test(value) || !base)
        return null;
    if (base.startsWith('win:'))
        return normDiagPath(win32Path.resolve(directory, value));
    if (value.includes('\\'))
        return null;
    return normDiagPath(posixPath.resolve(directory, value));
}
function editedTargetSet(tool, input, metadata, directory) {
    if (tool === 'edit' || tool === 'write') {
        const raw = obj(input) ? (input.filePath ?? input.path ?? input.file_path) : null;
        const f = resolveDiagFile(raw, directory);
        return f ? new Set([f]) : null;
    }
    if (tool === 'apply_patch') {
        if (obj(metadata) && Array.isArray(metadata.files) && metadata.files.length) {
            const set = new Set();
            for (const entry of metadata.files) {
                if (!obj(entry) || !['add', 'update', 'delete', 'move'].includes(entry.type))
                    return null;
                if (entry.type !== 'move' && entry.movePath !== undefined)
                    return null;
                const orig = resolveDiagFile(entry.filePath, directory);
                if (!orig)
                    return null;
                set.add(orig);
                if (entry.type === 'move') {
                    const dest = resolveDiagFile(entry.movePath, directory);
                    if (!dest)
                        return null;
                    set.add(dest);
                }
            }
            return set.size ? set : null;
        }
        const raw = obj(input) ? (input.filePath ?? input.path ?? input.file_path) : null;
        const f = resolveDiagFile(raw, directory);
        return f ? new Set([f]) : null;
    }
    return null;
}
export function safeJsonLen(v) {
    try {
        return JSON.stringify(v)?.length ?? 0;
    }
    catch {
        return 0;
    }
}
/** Keep LSP diagnostics only for files touched by edit/write/apply_patch; preserve non-file keys and metadata. */
export function pruneEditDiagnostics(tool, input, metadata, directory) {
    const unchanged = { metadata, removedFiles: 0, changed: false };
    if (!EDIT_TOOLS.has(tool) || !obj(metadata) || !obj(metadata.diagnostics))
        return unchanged;
    const targets = editedTargetSet(tool, input, metadata, directory);
    if (!targets)
        return unchanged;
    const kept = [];
    let removedFiles = 0;
    for (const [key, val] of Object.entries(metadata.diagnostics)) {
        const norm = resolveDiagFile(key, directory);
        if (norm && !targets.has(norm))
            removedFiles++;
        else
            kept.push([key, val]);
    }
    if (!removedFiles)
        return unchanged;
    return {
        metadata: { ...metadata, diagnostics: Object.fromEntries(kept) },
        removedFiles,
        changed: true,
    };
}

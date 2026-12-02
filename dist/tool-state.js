import { createHash } from 'node:crypto';
import { isAbsolute, normalize as normalizePath, relative as relativePath } from 'node:path';
const SHELL_TOOLS = new Set(['shell', 'bash']);
const MAX_RING_SESSIONS = 64;
function obj(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export class ToolDedupeRing {
    windowSize;
    minChars;
    rings;
    seq;
    constructor(windowSize = 4, minChars = 800) {
        this.windowSize = Math.max(0, Math.trunc(windowSize));
        this.minChars = Math.max(200, Math.trunc(minChars));
        this.rings = new Map();
        this.seq = new Map();
    }
    lookup(sessionID, tool, command, text) {
        if (!sessionID || this.windowSize <= 0 || tool === 'read' || typeof text !== 'string' || text.length < this.minChars)
            return null;
        const ring = this.rings.get(sessionID);
        if (!ring || !ring.length)
            return null;
        const hash = createHash('sha256').update(`${tool}\0${command ?? ''}\0${text}`).digest('hex').slice(0, 24);
        const match = ring.find((e) => e.tool === tool && e.hash === hash && !e.stubbed);
        if (!match)
            return null;
        const callSeq = (this.seq.get(sessionID) ?? 0) + 1;
        const callsBack = Math.max(1, callSeq - match.seq);
        return `[opencode-trim: ${text.length} chars withheld — byte-identical ${tool} output from ${callsBack} call${callsBack === 1 ? '' : 's'} ago still in context (verified by content hash)]`;
    }
    record(sessionID, tool, command, text, stubbed = false) {
        if (!sessionID || this.windowSize <= 0 || tool === 'read' || typeof text !== 'string' || text.length < this.minChars)
            return;
        let ring = this.rings.get(sessionID);
        if (ring) {
            this.rings.delete(sessionID);
            this.rings.set(sessionID, ring);
        }
        else {
            ring = [];
            if (this.rings.size >= MAX_RING_SESSIONS) {
                const oldest = this.rings.keys().next().value;
                this.rings.delete(oldest);
                this.seq.delete(oldest);
            }
            this.rings.set(sessionID, ring);
        }
        const callSeq = (this.seq.get(sessionID) ?? 0) + 1;
        this.seq.set(sessionID, callSeq);
        const hash = createHash('sha256').update(`${tool}\0${command ?? ''}\0${text}`).digest('hex').slice(0, 24);
        ring.push({ seq: callSeq, tool, hash, chars: text.length, stubbed });
        if (ring.length > this.windowSize)
            ring.splice(0, ring.length - this.windowSize);
    }
    check(sessionID, tool, command, text) {
        if (!sessionID || this.windowSize <= 0 || tool === 'read' || typeof text !== 'string' || text.length < this.minChars)
            return null;
        const stub = this.lookup(sessionID, tool, command, text);
        this.record(sessionID, tool, command, text, stub !== null);
        return stub;
    }
    reset(sessionID) {
        if (!sessionID)
            return;
        this.rings.delete(sessionID);
        this.seq.delete(sessionID);
    }
    clear() {
        this.rings.clear();
        this.seq.clear();
    }
}
function classifyShellCategory(command) {
    const cmd = String(command ?? '').trim().toLowerCase();
    if (/\b(?:test|vitest|jest|pytest|mocha|ava|cargo\s+test|go\s+test)\b/.test(cmd))
        return 'test';
    if (/\b(?:tsc|typecheck|pyright|mypy|vue-tsc)\b/.test(cmd))
        return 'typecheck';
    if (/\b(?:eslint|biome|lint|ruff|clippy|flake8)\b/.test(cmd))
        return 'lint';
    if (/\b(?:build|compile|webpack|vite\s+build|cargo\s+build|go\s+build)\b/.test(cmd))
        return 'build';
    return 'shell';
}
export class SessionWorkingState {
    maxSessions;
    maxFiles;
    maxErrors;
    sessions;
    constructor(maxSessions = 64, maxFiles = 32, maxErrors = 16) {
        this.maxSessions = maxSessions;
        this.maxFiles = maxFiles;
        this.maxErrors = maxErrors;
        this.sessions = new Map();
    }
    #ensure(sessionID) {
        let s = this.sessions.get(sessionID);
        if (s) {
            this.sessions.delete(sessionID);
            this.sessions.set(sessionID, s);
            return s;
        }
        if (this.sessions.size >= this.maxSessions) {
            this.sessions.delete(this.sessions.keys().next().value);
        }
        s = { files: new Map(), errors: new Map() };
        this.sessions.set(sessionID, s);
        return s;
    }
    recordTool(sessionID, event, exitCode, directory) {
        if (typeof sessionID !== 'string' || !sessionID || !obj(event))
            return;
        const tool = typeof event.tool === 'string' ? event.tool : '';
        const state = this.#ensure(sessionID);
        const now = Date.now();
        if (['read', 'grep', 'edit', 'write', 'apply_patch'].includes(tool)) {
            const raw = obj(event.input) ? (event.input.filePath ?? event.input.path ?? event.input.file_path) : null;
            if (typeof raw === 'string' && raw && !raw.includes('\0')) {
                let rel = raw;
                if (typeof directory === 'string' && directory && isAbsolute(raw)) {
                    const r = relativePath(directory, normalizePath(raw)).replace(/\\/g, '/');
                    if (r && !r.startsWith('..') && !isAbsolute(r))
                        rel = r;
                }
                const prev = state.files.get(rel);
                state.files.delete(rel);
                if (state.files.size >= this.maxFiles)
                    state.files.delete(state.files.keys().next().value);
                state.files.set(rel, {
                    path: rel,
                    action: tool,
                    count: (prev?.count ?? 0) + 1,
                    lastSeen: now,
                });
            }
        }
        if (SHELL_TOOLS.has(tool)) {
            const cmd = typeof event.input?.command === 'string' ? event.input.command.trim() : '';
            const category = classifyShellCategory(cmd);
            if (typeof exitCode === 'number' && exitCode !== 0) {
                const rawOut = typeof event.result?.content === 'string' ? event.result.content : '';
                const summary = rawOut.split('\n').find((l) => l.trim())?.slice(0, 160) ?? `exit ${exitCode}`;
                const prev = state.errors.get(category);
                state.errors.delete(category);
                if (state.errors.size >= this.maxErrors)
                    state.errors.delete(state.errors.keys().next().value);
                state.errors.set(category, {
                    category,
                    command: cmd.slice(0, 160),
                    summary,
                    status: 'open',
                    count: (prev?.count ?? 0) + 1,
                    lastSeen: now,
                });
            }
            else if (exitCode === 0) {
                const prev = state.errors.get(category);
                if (prev && prev.status === 'open') {
                    state.errors.set(category, { ...prev, status: 'resolved', lastSeen: now });
                }
            }
        }
    }
    snapshot(sessionID) {
        const s = this.sessions.get(sessionID);
        if (!s)
            return { activeFiles: [], openErrors: [] };
        return {
            activeFiles: [...s.files.values()],
            openErrors: [...s.errors.values()],
        };
    }
    reset(sessionID) {
        if (!sessionID)
            return;
        this.sessions.delete(sessionID);
    }
    clear() {
        this.sessions.clear();
    }
}

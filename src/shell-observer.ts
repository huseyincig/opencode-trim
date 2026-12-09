// Read-only, bounded, zero-timer native shell lifecycle observer.
// Never executes commands, never mutates tool/shell inputs, never spawns processes or intervals.
import { skipPrefixWords } from './git.ts';

export type ShellRunState = 'running' | 'stale' | 'completed' | 'failed' | 'cancelled' | 'timed-out' | 'interrupted';

export interface ShellActiveItem {
  label: string;
  elapsedMs: number;
  state: 'running' | 'stale';
  duplicate: boolean;
}

export interface ShellObserverSnapshot {
  active: number;
  stale: number;
  duplicateRunning: number;
  completed: number;
  failed: number;
  items: ShellActiveItem[];
}

export interface ShellObserverOptions {
  now?: () => number;
  maxActivePerSession?: number;
  maxSessions?: number;
  maxCompletedKeys?: number;
  staleAfterMs?: number;
}

const MAX_LABEL_LEN = 28;
const SAFE_TOKEN = /^[a-z0-9._:@/+=-]+$/i;
const SUBCMD_PROGRAMS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'git', 'cargo', 'go', 'docker', 'kubectl', 'terraform', 'gh', 'uv', 'pip', 'poetry', 'dotnet', 'mvn', 'gradle', 'helm']);
const RUN_SUBCMDS = new Set(['run', 'run-script', 'exec', 'dlx', 'x', 'compose', 'pr', 'issue', 'workflow']);
const FLAG_WITH_VALUE = new Set(['-C', '-c', '-f', '-p', '-w', '--prefix', '--dir', '--directory', '--filter', '--project', '--config', '--file', '--namespace', '-n']);

const COMMAND_TOKEN = /(?:"[^"]*"|'[^']*'|[^\s]+)/g;

function commandWords(command: string): string[] {
  const raw = command.slice(0, 512).match(COMMAND_TOKEN) ?? [];
  return raw.slice(0, 32).map((t) => t.replace(/^["']|["']$/g, '')).filter(Boolean);
}

function skipEnvAssignments(words: string[], start: number): number {
  let i = start;
  // Skip any leading VAR=VALUE env assignments or shell wrappers
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
  return i;
}

function baseCommandName(word: string): string {
  const clean = word.replace(/\\/g, '/').split('/').at(-1) ?? '';
  return clean.replace(/\.(?:exe|cmd|bat|sh|py|js|ts)$/i, '').replace(/[^a-zA-Z0-9._-]/g, '');
}

function isSubcommandStop(tok: string | undefined): boolean {
  return !tok || tok === '--' || tok === '&&' || tok === '||' || tok === '|' || tok === ';';
}

/** Paths, URLs, and key=value pairs must never reach a sanitized label. */
function isUnsafeSubToken(tok: string): boolean {
  return tok.includes('/') || tok.includes('\\') || tok.includes('://') || tok.includes('=');
}

/**
 * Extracts a short, sanitized printable ASCII program/subcommand label (e.g. "npm run test", "git status", "curl").
 * Strips environment assignments, secrets, flags, URLs, and filesystem paths.
 */
export function sanitizeCommandLabel(command: unknown): string {
  if (typeof command !== 'string') return 'shell';
  const trimmed = command.trim();
  if (!trimmed) return 'shell';
  const words = commandWords(trimmed);
  const i = skipEnvAssignments(words, skipPrefixWords(words));
  if (i >= words.length) return 'shell';

  const prog = baseCommandName(words[i]);
  if (!prog) return 'shell';
  const parts: string[] = [prog.toLowerCase()];

  if (SUBCMD_PROGRAMS.has(parts[0])) {
    let j = i + 1;
    while (j < words.length && parts.length < 3) {
      const tok = words[j];
      if (isSubcommandStop(tok)) break;
      if (tok.startsWith('-')) {
        if (FLAG_WITH_VALUE.has(tok)) { j += 2; continue; }
        if (tok.includes('=')) { j += 1; continue; }
        // Unknown flag may take a secret value (e.g. `--token <secret>`, `-H <header>`); stop extracting subcommands.
        break;
      }
      // Never include paths, URLs, or key=value pairs in sanitized label
      if (isUnsafeSubToken(tok)) break;
      if (!SAFE_TOKEN.test(tok) || tok.length > 20) break;
      const sub = tok.toLowerCase();
      parts.push(sub);
      j++;
      if (!RUN_SUBCMDS.has(sub)) break;
    }
  }

  const label = parts.join(' ').replace(/[^\x20-\x7e]/g, '').trim();
  if (!label) return 'shell';
  return label.length > MAX_LABEL_LEN ? `${label.slice(0, MAX_LABEL_LEN - 1)}~` : label;
}

interface ActiveRun {
  key: string;
  label: string;
  startedAt: number;
  lastActivityAt: number;
}

interface SessionBucket {
  active: Map<string, ActiveRun>;
  terminalKeys: Set<string>;
  completed: number;
  failed: number;
}

function classifyTerminalStatus(status: unknown, exitCode: unknown, errorMessage: unknown): ShellRunState {
  const errText = typeof errorMessage === 'string' ? errorMessage.toLowerCase() : '';
  if (/\b(?:timed?\s*out|timeout)\b/.test(errText)) return 'timed-out';
  if (/\b(?:cancel(?:led|ed)?|abort(?:ed)?)\b/.test(errText)) return 'cancelled';
  if (/\binterrupt(?:ed)?\b/.test(errText)) return 'interrupted';
  if (status === 'error') return 'failed';
  if (typeof exitCode === 'number' && Number.isFinite(exitCode) && exitCode !== 0) return 'failed';
  return 'completed';
}

export function createShellObserver({
  now = Date.now,
  maxActivePerSession = 16,
  maxSessions = 128,
  maxCompletedKeys = 256,
  staleAfterMs = 10 * 60_000,
}: ShellObserverOptions = {}) {
  const capActive = Math.max(1, Math.min(64, Math.floor(maxActivePerSession)));
  const capSessions = Math.max(1, Math.min(512, Math.floor(maxSessions)));
  const capTerminal = Math.max(16, Math.min(1024, Math.floor(maxCompletedKeys)));
  const staleMs = Math.max(1_000, Math.floor(staleAfterMs));
  const sessions = new Map<string, SessionBucket>();

  const clock = (): number => {
    try {
      const t = now();
      return Number.isFinite(t) ? t : Date.now();
    } catch {
      return Date.now();
    }
  };

  const makeKey = (location: unknown, sessionID: string, messageID: unknown, callID: unknown): string | null => {
    const cid = typeof callID === 'string' && callID ? callID.slice(0, 128) : '';
    if (!cid) return null;
    const loc = typeof location === 'string' ? location.slice(0, 256) : '';
    const mid = typeof messageID === 'string' ? messageID.slice(0, 128) : '';
    return `${loc}\0${sessionID}\0${mid}\0${cid}`;
  };

  const getBucket = (sessionID: string, create: boolean): SessionBucket | null => {
    const existing = sessions.get(sessionID);
    if (existing) {
      sessions.delete(sessionID);
      sessions.set(sessionID, existing);
      return existing;
    }
    if (!create) return null;
    const bucket: SessionBucket = { active: new Map(), terminalKeys: new Set(), completed: 0, failed: 0 };
    sessions.set(sessionID, bucket);
    while (sessions.size > capSessions) {
      const oldest = sessions.keys().next().value as string;
      sessions.delete(oldest);
    }
    return bucket;
  };

  const markTerminalKey = (bucket: SessionBucket, key: string): void => {
    bucket.terminalKeys.delete(key);
    bucket.terminalKeys.add(key);
    while (bucket.terminalKeys.size > capTerminal) {
      const oldest = bucket.terminalKeys.values().next().value as string;
      bucket.terminalKeys.delete(oldest);
    }
  };

  return {
    observeStart({ location, sessionID, messageID, callID, command }: {
      location?: unknown;
      sessionID?: unknown;
      messageID?: unknown;
      callID?: unknown;
      tool?: unknown;
      command?: unknown;
    } = {}): boolean {
      if (typeof sessionID !== 'string' || !sessionID || sessionID.length > 512) return false;
      const key = makeKey(location, sessionID, messageID, callID);
      if (!key) return false;
      const bucket = getBucket(sessionID, true)!;
      // Monotonic guard: late start for an already-terminal call must never reopen it.
      if (bucket.terminalKeys.has(key) || bucket.active.has(key)) return false;
      const t = clock();
      const label = sanitizeCommandLabel(command);
      bucket.active.set(key, { key, label, startedAt: t, lastActivityAt: t });
      while (bucket.active.size > capActive) {
        const oldest = bucket.active.keys().next().value as string;
        bucket.active.delete(oldest);
      }
      return true;
    },

    observeEnd({ location, sessionID, messageID, callID, status, exitCode, errorMessage }: {
      location?: unknown;
      sessionID?: unknown;
      messageID?: unknown;
      callID?: unknown;
      status?: unknown;
      exitCode?: unknown;
      errorMessage?: unknown;
    } = {}): ShellRunState | null {
      if (typeof sessionID !== 'string' || !sessionID || sessionID.length > 512) return null;
      const key = makeKey(location, sessionID, messageID, callID);
      if (!key) return null;
      const bucket = getBucket(sessionID, true)!;
      // Idempotent terminal guard: duplicate terminal events never double-count or flip state.
      if (bucket.terminalKeys.has(key)) return null;
      bucket.active.delete(key);
      markTerminalKey(bucket, key);
      const terminal = classifyTerminalStatus(status, exitCode, errorMessage);
      if (terminal === 'completed') bucket.completed += 1;
      else bucket.failed += 1;
      return terminal;
    },

    snapshot(sessionID: unknown): ShellObserverSnapshot {
      if (typeof sessionID !== 'string' || !sessionID) {
        return { active: 0, stale: 0, duplicateRunning: 0, completed: 0, failed: 0, items: [] };
      }
      const bucket = sessions.get(sessionID);
      if (!bucket) {
        return { active: 0, stale: 0, duplicateRunning: 0, completed: 0, failed: 0, items: [] };
      }
      const t = clock();
      const labelCounts = new Map<string, number>();
      for (const run of bucket.active.values()) {
        labelCounts.set(run.label, (labelCounts.get(run.label) ?? 0) + 1);
      }
      let stale = 0;
      let duplicateRunning = 0;
      for (const c of labelCounts.values()) {
        if (c > 1) duplicateRunning += c - 1;
      }
      const items: ShellActiveItem[] = [];
      for (const run of bucket.active.values()) {
        const elapsedMs = Math.max(0, t - run.startedAt);
        const isStale = Math.max(0, t - run.lastActivityAt) >= staleMs;
        if (isStale) stale++;
        if (items.length < 3) {
          items.push({
            label: run.label,
            elapsedMs,
            state: isStale ? 'stale' : 'running',
            duplicate: (labelCounts.get(run.label) ?? 0) > 1,
          });
        }
      }
      return {
        active: bucket.active.size,
        stale,
        duplicateRunning,
        completed: bucket.completed,
        failed: bucket.failed,
        items,
      };
    },

    forgetSession(sessionID: unknown): boolean {
      if (typeof sessionID !== 'string' || !sessionID) return false;
      return sessions.delete(sessionID);
    },

    clear(): void {
      sessions.clear();
    },

    stats(): { sessions: number; totalActive: number } {
      let totalActive = 0;
      for (const b of sessions.values()) totalActive += b.active.size;
      return { sessions: sessions.size, totalActive };
    },
  };
}

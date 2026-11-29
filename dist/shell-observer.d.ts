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
/**
 * Extracts a short, sanitized printable ASCII program/subcommand label (e.g. "npm run test", "git status", "curl").
 * Strips environment assignments, secrets, flags, URLs, and filesystem paths.
 */
export declare function sanitizeCommandLabel(command: unknown): string;
export declare function createShellObserver({ now, maxActivePerSession, maxSessions, maxCompletedKeys, staleAfterMs, }?: ShellObserverOptions): {
    observeStart({ location, sessionID, messageID, callID, command }?: {
        location?: unknown;
        sessionID?: unknown;
        messageID?: unknown;
        callID?: unknown;
        tool?: unknown;
        command?: unknown;
    }): boolean;
    observeEnd({ location, sessionID, messageID, callID, status, exitCode, errorMessage }?: {
        location?: unknown;
        sessionID?: unknown;
        messageID?: unknown;
        callID?: unknown;
        status?: unknown;
        exitCode?: unknown;
        errorMessage?: unknown;
    }): ShellRunState | null;
    snapshot(sessionID: unknown): ShellObserverSnapshot;
    forgetSession(sessionID: unknown): boolean;
    clear(): void;
    stats(): {
        sessions: number;
        totalActive: number;
    };
};

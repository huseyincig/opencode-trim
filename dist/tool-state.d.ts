export interface ActiveFileEntry {
    path: string;
    action: string;
    count: number;
    lastSeen: number;
}
export interface OpenErrorEntry {
    category: string;
    command: string;
    summary: string;
    status: 'open' | 'resolved';
    count: number;
    lastSeen: number;
}
export interface WorkingStateSnapshot {
    activeFiles: ActiveFileEntry[];
    openErrors: OpenErrorEntry[];
}
export declare class ToolDedupeRing {
    windowSize: number;
    minChars: number;
    rings: Map<string, any[]>;
    seq: Map<string, number>;
    constructor(windowSize?: number, minChars?: number);
    lookup(sessionID: string, tool: string, command: string, text: string): string | null;
    record(sessionID: string, tool: string, command: string, text: string, stubbed?: boolean): void;
    check(sessionID: string, tool: string, command: string, text: string): string | null;
    reset(sessionID?: string): void;
    clear(): void;
}
export declare class SessionWorkingState {
    #private;
    maxSessions: number;
    maxFiles: number;
    maxErrors: number;
    sessions: Map<string, {
        files: Map<string, ActiveFileEntry>;
        errors: Map<string, OpenErrorEntry>;
    }>;
    constructor(maxSessions?: number, maxFiles?: number, maxErrors?: number);
    recordTool(sessionID: string, event: any, exitCode?: number, directory?: string): void;
    snapshot(sessionID: string): WorkingStateSnapshot;
    reset(sessionID?: string): void;
    clear(): void;
}

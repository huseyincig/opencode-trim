import { type EvidenceRef, type ExtractedCandidate, type TameOptions, type TameStatsSnapshot } from './types.ts';
export interface TameRuntimeDeps {
    readonly ctx: any;
    readonly project: string;
    readonly localDir: string;
    readonly tameOpts?: TameOptions;
    readonly tameNamespace: string;
    readonly sharedDb: any;
    readonly hasAgentPolicy: boolean;
    readonly isAgentAllowed: (holder: any) => boolean;
    readonly onSessionPurged: (sid: string) => void;
    readonly regs: Array<{
        dispose: () => any;
    }>;
    readonly isDisposed: () => boolean;
}
export declare function createTameRuntime(deps: TameRuntimeDeps): {
    getStore: () => {
        ingestEnvelope(input: {
            namespace?: string;
            sessionID: string;
            eventKey: string;
            eventID?: string;
            sequence?: string;
            streamKind?: string;
            candidates: readonly ExtractedCandidate[];
            now?: number;
            dryRun?: boolean;
            disableNearDedup?: boolean;
        }): {
            status: "committed" | "deferred" | "duplicate" | "closed";
            committed: boolean;
            results: import("./schema.ts").TameIngestResult[];
            duplicateReceipt: boolean;
            deferred: boolean;
            evictedCount: number;
        };
        ingestCandidate(rawCandidate: ExtractedCandidate, ingestOpts?: import("./schema.ts").TameIngestOptions): import("./schema.ts").TameIngestResult;
        getById: (namespace: string, id: string, caller?: import("./types.ts").CallerScope, now?: number) => import("./types.ts").MemoryRecord | null;
        getEvidence: (namespace: string, memoryID: string) => EvidenceRef[];
        searchFts: (namespace: string, query: string, opts?: {
            limit?: number;
            kind?: import("./types.ts").MemoryKind;
            sessionID?: string;
            callerSessionID?: string;
            callerWorktreeID?: string;
            callerTaskID?: string;
            includeHistorical?: boolean;
            allowAllNamespaces?: boolean;
            days?: number;
            now?: number;
        }) => import("./schema.ts").TameFtsMatch[];
        listRecent: (namespace: string, opts?: {
            limit?: number;
            kind?: import("./types.ts").MemoryKind;
            sessionID?: string;
            callerSessionID?: string;
            callerWorktreeID?: string;
            callerTaskID?: string;
            includeHistorical?: boolean;
            allowAllNamespaces?: boolean;
            days?: number;
            now?: number;
        }) => import("./types.ts").MemoryRecord[];
        recordAccess: (namespace: string, id: string, now?: number) => void;
        recordAccessBatch: (namespace: string, ids: readonly string[], now?: number, onError?: (err: unknown) => void) => boolean;
        getCursor: (namespace: string, sessionID: string, streamKind?: string) => import("./schema.ts").TameCursorState | null;
        hardDeleteRecord(namespace: string, id: string, now?: number): boolean;
        onSessionDeleted(namespace: string, sessionID: string): void;
        onSessionMovedOut(namespace: string, sessionID: string): void;
        onSessionReverted(namespace: string, sessionID: string, revertToMessageID?: string, _now?: number): void;
        runMaintenance(namespace: string, now?: number): {
            expiredRecords: number;
            expiredCandidates: number;
        };
        close(): void;
        stats: (namespace: string) => {
            active: number;
            candidates: number;
            conflicts: number;
            sourceUnavailable: number;
            logicalBytes: number;
        };
    } | null;
    markDegraded: (code?: string) => void;
    setStreamState: (state: {
        connected: boolean;
        gapUnknown?: boolean;
        lastErrorCode?: string | null;
    }) => void;
    hasCapture: () => boolean;
    subscribedEvents: () => readonly string[];
    registerHooks(): Promise<void>;
    handleEvent(e: any): Promise<void>;
    forgetSession(sid: string): void;
    flushCapture(): Promise<void>;
    flushRetries(now?: number): void;
    getStats(): TameStatsSnapshot;
    dispose(): Promise<void>;
    closeStore(): void;
};

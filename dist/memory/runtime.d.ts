import { type ExtractedCandidate, type TameOptions, type TameStatsSnapshot } from './types.ts';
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
        ingestCandidate(rawCandidate: ExtractedCandidate, ingestOpts?: import("./schema.ts").TameIngestOptions): import("./schema.ts").TameIngestResult;
        getById: (namespace: string, id: string) => import("./types.ts").MemoryRecord | null;
        getEvidence: (namespace: string, memoryID: string) => import("./types.ts").EvidenceRef[];
        searchFts: (namespace: string, query: string, opts?: {
            limit?: number;
            kind?: import("./types.ts").MemoryKind;
            sessionID?: string;
            includeHistorical?: boolean;
            allowAllNamespaces?: boolean;
            now?: number;
        }) => import("./schema.ts").TameFtsMatch[];
        listRecent: (namespace: string, opts?: {
            limit?: number;
            kind?: import("./types.ts").MemoryKind;
            sessionID?: string;
            includeHistorical?: boolean;
            allowAllNamespaces?: boolean;
            now?: number;
        }) => import("./types.ts").MemoryRecord[];
        recordAccess: (namespace: string, id: string, now?: number) => void;
        getCursor: (namespace: string, sessionID: string, streamKind?: string) => import("./schema.ts").TameCursorState | null;
        hardDeleteRecord(namespace: string, id: string, now?: number): boolean;
        onSessionDeleted(namespace: string, sessionID: string): void;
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
    markDegraded: () => void;
    hasCapture: () => boolean;
    subscribedEvents: () => readonly string[];
    registerHooks(): Promise<void>;
    handleEvent(e: any): Promise<void>;
    forgetSession(sid: string): void;
    getStats(): TameStatsSnapshot;
    dispose(): Promise<void>;
    closeStore(): void;
};

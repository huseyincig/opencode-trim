export interface PrunedDiagnosticsResult {
    metadata: any;
    removedFiles: number;
    changed: boolean;
}
export declare const EDIT_TOOLS: Set<string>;
export declare function safeJsonLen(v: unknown): number;
/** Keep LSP diagnostics only for files touched by edit/write/apply_patch; preserve non-file keys and metadata. */
export declare function pruneEditDiagnostics(tool: string, input: any, metadata: any, directory?: string): PrunedDiagnosticsResult;

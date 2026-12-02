import { SessionWorkingState, ToolDedupeRing, type ActiveFileEntry, type OpenErrorEntry, type WorkingStateSnapshot } from './tool-state.ts';
import { pruneEditDiagnostics, type PrunedDiagnosticsResult } from './edit-diagnostics.ts';
import { compactReadEnvelope, effectiveToolOptions, processToolEvent } from './tool-processor.ts';
export { ToolDedupeRing, SessionWorkingState, pruneEditDiagnostics, effectiveToolOptions, compactReadEnvelope, processToolEvent, };
export type { ActiveFileEntry, OpenErrorEntry, WorkingStateSnapshot, PrunedDiagnosticsResult, };
/**
 * This plugin never calls a model, writes a database, spawns a process,
 * creates a tool, adds a prompt, or edits the user's OpenCode configuration.
 */
export declare function setupTrim(ctx: any): Promise<() => Promise<void>>;

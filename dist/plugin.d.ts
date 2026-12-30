import { SessionWorkingState, ToolDedupeRing, type ActiveFileEntry, type OpenErrorEntry, type WorkingStateSnapshot } from './tool-state.ts';
import { pruneEditDiagnostics, type PrunedDiagnosticsResult } from './edit-diagnostics.ts';
import { compactReadEnvelope, effectiveToolOptions, processToolEvent } from './tool-processor.ts';
export { ToolDedupeRing, SessionWorkingState, pruneEditDiagnostics, effectiveToolOptions, compactReadEnvelope, processToolEvent, };
export type { ActiveFileEntry, OpenErrorEntry, WorkingStateSnapshot, PrunedDiagnosticsResult, };
/**
 * The engine never calls a model, adds a prompt, or edits the user's OpenCode configuration.
 * The only process it starts is the OpenCode CLI, for a plugin update the user confirmed.
 */
export declare function setupTrim(ctx: any): Promise<() => Promise<void>>;

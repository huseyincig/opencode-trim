import { EXPAND_TOOL_NAME, TOOL_NAME, defaultDbPath, memoryDbBytes } from './memory-helpers.ts';
export { TOOL_NAME, EXPAND_TOOL_NAME, defaultDbPath, memoryDbBytes };
/**
 * Compaction-summary memory + optional TAME selective memory runtime.
 * Only called when memory.enabled; owns its DB, event subscription, tools and hooks, and returns an idempotent cleanup.
 */
export declare function setupMemory(ctx: any, opts: any, hooks?: any): Promise<() => Promise<void>>;

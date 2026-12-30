import type { SubagentPruneMode, TrimOptions } from './config.ts';
export type TameSettingMode = 'off' | 'observe' | 'active';
export interface RuntimeSettingsOverrides {
    shell?: boolean;
    toolFiltering?: boolean;
    pruning?: boolean;
    autoCompact?: boolean;
    pruneSubagents?: SubagentPruneMode;
    contextWindowCap?: number;
    contextWindowRatioCap?: number | null;
    memoryEnabled?: boolean;
    tameMode?: TameSettingMode;
}
type SettingsListener = (overrides: RuntimeSettingsOverrides) => void;
export declare function subscribeRuntimeSettings(filePath: string, listener: SettingsListener): () => void;
export declare function notifyRuntimeSettings(filePath: string, overrides: RuntimeSettingsOverrides): void;
export declare function resolveSettingsPath(explicit?: unknown): string;
export declare function parseRuntimeSettingsPatch(raw: unknown): RuntimeSettingsOverrides;
/** A fixed-token cap without a percentage in the same patch leaves percentage mode. */
export declare function applyRuntimeSettingsPatch(current: RuntimeSettingsOverrides, patch: RuntimeSettingsOverrides): RuntimeSettingsOverrides;
export declare function effectiveTameMode(opts: TrimOptions): TameSettingMode;
export declare function mergeRuntimeOptions(base: TrimOptions, overrides: RuntimeSettingsOverrides): TrimOptions;
export declare function loadRuntimeSettings(filePath: string): RuntimeSettingsOverrides;
export declare function saveRuntimeSettings(filePath: string, overrides: RuntimeSettingsOverrides): void;
export declare function clearRuntimeSettings(filePath: string): void;
export {};

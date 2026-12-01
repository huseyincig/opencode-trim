export interface ModelCostTier {
    tierSize?: number;
    input: number;
    cacheRead?: number;
    cacheWrite?: number;
}
export interface ModelLimitEntry {
    context?: number;
    input?: number;
    output?: number;
    cost?: ModelCostTier[];
}
export interface ModelCacheEconomics {
    writeOverheadRatio: number;
    cacheReadRatio: number;
    source: 'event-model' | 'model-catalog' | 'default';
}
export interface ResolvedModelLimit {
    context: number | undefined;
    output: number | undefined;
    source: 'event-model' | 'model-catalog' | 'config' | 'unavailable';
    capped?: boolean;
    uncappedContext?: number;
}
export interface ContextBreakdown {
    systemChars: number;
    chatChars: number;
    toolChars: number;
}
export interface ToolBloatEntry {
    name: string;
    chars: number;
}
export interface ContextDiagnostics {
    toolSchemaChars: number;
    toolCount: number;
    topTools: ToolBloatEntry[];
}
export interface PressureEstimate {
    estimatedTokens: number;
    estimatedChars: number;
    modelContext: number | undefined;
    uncappedModelContext?: number;
    modelSource: ResolvedModelLimit['source'];
    usableTokens: number | undefined;
    ratio: number | undefined;
    estimated: boolean;
    mediaPresent: boolean;
    reportedTokens?: number;
    /** Token count the ratio is based on: real provider tokens when available, else the byte estimate. */
    effectiveTokens: number;
    overheadTokens?: number;
    cacheWriteOverheadRatio?: number;
    breakdown?: ContextBreakdown;
    diagnostics?: ContextDiagnostics;
}
export declare function recordPrunedMsgChars(msg: unknown, deltaChars: number): void;
export declare function getPrunedMsgChars(msg: unknown): number;
/**
 * Derive warm-cache break-even writeOverheadRatio dynamically from OpenCode V2 Model.Info.cost tiers.
 * Zero hardcoded provider/brand names: anchored so standard 1.25x-write / 0.10x-read models yield 0.25,
 * zero-discount models yield 0, and 2.0x extended-write tiers yield ~0.41.
 */
export declare function resolveModelCacheEconomics(event: any, modelLimits?: Map<string, ModelLimitEntry>, effectiveTokens?: number): ModelCacheEconomics;
export declare function resolveModelLimit(event: any, modelLimits?: Map<string, ModelLimitEntry>, options?: any): ResolvedModelLimit;
/** Bytes are treated conservatively for mostly UTF-8 text, without expensive tokenizer dependencies. */
export declare function estimateTokens(text: unknown, charsPerToken?: number): number;
/** Only estimates model-visible text; media tokens are not predictable from these hooks. */
/** Real provider token counts keyed by assistant message id (e.g. from session.step.ended), plus drops, overhead baseline, and session-calibrated density. */
export interface NativeTokenInfo {
    tokens?: Map<string, number>;
    baselineChars?: number;
    baselineOverheadTokens?: number;
    charsPerToken?: number;
}
export declare function sumPrunedMsgChars(messages: unknown): number;
export declare function estimateRequest(event: any, modelLimits: Map<string, ModelLimitEntry>, options: any, native?: NativeTokenInfo): PressureEstimate;
/** Prewarm host-provided limits once. Not a provider generation request. */
export declare function discoverModelLimits(ctx: any): Promise<Map<string, ModelLimitEntry>>;
export declare function resetModelLookupAttempts(attempted: Set<string>): void;
export declare function ensureModelLimit(ctx: any, modelLimits: Map<string, ModelLimitEntry>, model: any, attempted: Set<string>): Promise<void>;

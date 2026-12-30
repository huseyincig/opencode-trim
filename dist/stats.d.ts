export declare function createTrimStats({ options, hasOverrides, now, emit, setTimeout: setT, clearTimeout: clearT, maxSessions, emitIntervalMs, reloadRequired, bootMemoryEnabled, }?: {
    options?: any;
    hasOverrides?: boolean;
    now?: () => number;
    emit?: (sessionID: string, revision: number) => any;
    setTimeout?: any;
    clearTimeout?: any;
    maxSessions?: number;
    emitIntervalMs?: number;
    reloadRequired?: boolean;
    bootMemoryEnabled?: boolean;
}): Record<string, any>;

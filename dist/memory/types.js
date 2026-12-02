/**
 * Provider- and host-SDK-independent contracts for TAME (Trim Adaptive Memory Engine).
 */
export const TAME_POLICY_VERSION = 'tame-v1';
export const TAME_SCHEMA_VERSION = 1;
export const TAME_DEFAULTS = Object.freeze({
    enabled: false,
    mode: 'observe',
    includeSubagents: false,
    includeAutomations: false,
    allowCrossProjectSearch: false,
    activeBudgetBytes: 4_194_304,
    candidateBudgetBytes: 262_144,
    recordTargetBytes: 2048,
    candidateTtlHours: 72,
    observationRetentionDays: 7,
    lessonRetentionDays: 90,
    acceptThreshold: 75,
    holdThreshold: 50,
    recallLimit: 5,
    recallEstimatedTokenBudget: 1200,
    autoInject: false,
});
export const MEMORY_KINDS = Object.freeze([
    'CONSTRAINT',
    'DECISION',
    'PREFERENCE',
    'ARCHITECTURE',
    'LESSON',
    'FAILURE',
    'VERIFICATION',
    'WORKING_STATE',
    'REFERENCE',
    'OBSERVATION',
]);

/**
 * Provider- and host-SDK-independent contracts for TAME (Trim Adaptive Memory Engine).
 */

export const TAME_POLICY_VERSION = 'tame-v1';
export const TAME_SCHEMA_VERSION = 3;

export type MemoryKind =
  | 'CONSTRAINT'
  | 'DECISION'
  | 'PREFERENCE'
  | 'ARCHITECTURE'
  | 'LESSON'
  | 'FAILURE'
  | 'VERIFICATION'
  | 'WORKING_STATE'
  | 'REFERENCE'
  | 'OBSERVATION';

export type MemoryScope = 'session' | 'task' | 'project' | 'worktree';

export type SourceRole = 'user' | 'assistant' | 'tool';

export type Authority =
  | 'USER_EXPLICIT'
  | 'HOST_POLICY'
  | 'VERIFIED_ARTIFACT'
  | 'AGENT_PROPOSAL'
  | 'AGENT_OBSERVATION'
  | 'UNTRUSTED_EXTERNAL';

export type EvidenceLevel = 'DIRECT' | 'CORROBORATED' | 'REPORTED' | 'UNKNOWN';

export type MemoryStatus = 'ACTIVE' | 'SUPERSEDED' | 'QUARANTINED' | 'EXPIRED';

export type DecisionAction =
  | 'ACCEPT_ACTIVE'
  | 'HOLD_CANDIDATE'
  | 'LINK_DUPLICATE'
  | 'SUPERSEDE_TYPED'
  | 'MARK_CONFLICT'
  | 'REJECT'
  | 'DEFER_BUDGET';

export type Polarity = 'positive' | 'negative' | 'conditional' | 'neutral';

export type IntentClass =
  | 'DIRECTIVE'
  | 'CHANGE'
  | 'REVOCATION'
  | 'PREFERENCE'
  | 'QUESTION'
  | 'QUOTE_EXAMPLE'
  | 'HYPOTHETICAL'
  | 'REPORT'
  | 'AMBIGUOUS';

export interface CallerScope {
  readonly namespace: string;
  readonly projectID?: string;
  readonly callerSessionID?: string;
  readonly callerWorktreeID?: string;
  readonly callerTaskID?: string;
  readonly includeHistorical?: boolean;
  readonly allowAllNamespaces?: boolean;
}

export type CaptureKind =
  | 'user-delivered'
  | 'assistant-text'
  | 'tool-evidence'
  | 'execution-final';

export type TameMode = 'observe' | 'active';

export interface TameOptions {
  readonly enabled: boolean;
  readonly mode: TameMode;
  readonly includeSubagents: boolean;
  readonly includeAutomations: boolean;
  readonly allowCrossProjectSearch: boolean;
  readonly activeBudgetBytes: number;
  readonly candidateBudgetBytes: number;
  readonly recordTargetBytes: number;
  readonly candidateTtlHours: number;
  readonly observationRetentionDays: number;
  readonly lessonRetentionDays: number;
  readonly acceptThreshold: number;
  readonly holdThreshold: number;
  readonly recallLimit: number;
  readonly recallEstimatedTokenBudget: number;
  readonly autoInject: false;
}

export const TAME_DEFAULTS: TameOptions = Object.freeze({
  enabled: false,
  mode: 'observe' as TameMode,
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
  autoInject: false as const,
});

export interface EvidenceRef {
  readonly namespace: string;
  readonly sessionID: string;
  readonly messageID?: string;
  readonly partOrdinal?: number;
  readonly eventID?: string;
  readonly callID?: string;
  readonly path?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
  readonly sourceRevision?: string;
  readonly spanStart?: number;
  readonly spanEnd?: number;
  readonly safeExcerpt?: string;
}

export interface CaptureEnvelope {
  readonly namespace: string;
  readonly projectID: string;
  readonly sessionID: string;
  readonly eventID?: string;
  readonly sequence?: string;
  readonly messageID?: string;
  readonly ordinal?: number;
  readonly callID?: string;
  readonly kind: CaptureKind;
  readonly role: SourceRole;
  readonly observedAt: number;
  readonly sourceTime?: number;
  readonly content?: string;
  readonly toolName?: string;
  readonly toolStatus?: 'completed' | 'error';
  readonly command?: string;
  readonly exitCode?: number;
  readonly executed?: boolean;
  readonly outputTruncated?: boolean;
  readonly truncated?: boolean;
  readonly rawSecretFlag?: boolean;
  readonly sourceRevision?: string;
  readonly isSynthetic?: boolean;
  readonly isChildSession?: boolean;
  readonly executionOutcome?: 'succeeded' | 'failed' | 'interrupted';
  readonly evidenceRefs: readonly EvidenceRef[];
}

export interface ExtractedCandidate {
  readonly namespace: string;
  readonly projectID: string;
  readonly sessionID: string;
  readonly scope: MemoryScope;
  readonly scopeID: string;
  readonly kind: MemoryKind;
  readonly intent?: IntentClass;
  readonly key?: string;
  readonly value?: string;
  readonly text: string;
  readonly rawQuote?: string;
  readonly polarity: Polarity;
  readonly conditions: readonly string[];
  readonly entities: readonly string[];
  readonly sourceRole: SourceRole;
  readonly authority: Authority;
  readonly evidenceLevel: EvidenceLevel;
  readonly observedAt: number;
  readonly sourceTime?: number;
  readonly sourceRevision?: string;
  readonly validUntil?: number;
  readonly isShortApproval?: boolean;
  readonly isProposal?: boolean;
  readonly refOnly?: boolean;
  readonly sourceIdentity: string;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly parserReasons: readonly string[];
}

export interface ScoreBreakdown {
  readonly type: number;
  readonly evidence: number;
  readonly utility: number;
  readonly novelty: number;
  readonly durability: number;
  readonly specificity: number;
  readonly penalty: number;
  readonly total: number;
}

export interface AdmissionDecision {
  readonly action: DecisionAction;
  readonly score: number;
  readonly breakdown?: ScoreBreakdown;
  readonly targetRecordID?: string;
  readonly reasonCodes: readonly string[];
  readonly policyVersion: string;
  readonly protectedConstraint?: boolean;
}

export interface MemoryRecord {
  readonly id: string;
  readonly namespace: string;
  readonly projectID: string;
  readonly sessionID?: string;
  readonly scope: MemoryScope;
  readonly scopeID: string;
  readonly kind: MemoryKind;
  readonly key?: string;
  readonly value?: string;
  readonly text: string;
  readonly polarity: Polarity;
  readonly conditions: readonly string[];
  readonly sourceMessageIDs: readonly string[];
  readonly sourceRole: SourceRole;
  readonly authority: Authority;
  readonly evidenceLevel: EvidenceLevel;
  readonly score: number;
  readonly status: MemoryStatus;
  readonly pinned: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly observedAt: number;
  readonly validFrom?: number;
  readonly validUntil?: number;
  readonly sourceRevision?: string;
  readonly supersedesID?: string;
  readonly contentHash: string;
  readonly policyVersion: string;
  readonly reasonCodes: readonly string[];
  readonly accessCount: number;
  readonly lastAccessedAt?: number;
  readonly sourceUnavailable?: boolean;
  readonly hasConflict?: boolean;
}

export interface TameCapabilities {
  readonly eventStream: boolean;
  readonly promptHook: boolean;
  readonly contextFallback: boolean;
  readonly fullHistoryApi: false;
}

export interface TameStatsSnapshot {
  readonly enabled: boolean;
  readonly mode: TameMode | 'off';
  readonly health: 'healthy' | 'degraded' | 'off';
  readonly active: number;
  readonly candidates: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly linked: number;
  readonly deferred?: number;
  readonly retryPending?: number;
  readonly retryDropped?: number;
  readonly conflicts: number;
  readonly sourceUnavailable: number;
  readonly queueDropped: number;
  readonly gaps: number;
  readonly logicalBytes: number;
  readonly promptHookRegistered?: boolean;
  readonly streamConnected?: boolean;
  readonly historyCapability?: 'capture-only' | 'message-reader' | 'durable-log';
  readonly gapUnknown?: boolean;
  readonly budgetBlocked?: boolean;
  readonly lastErrorCode?: string | null;
}

export interface TameRecallItem {
  readonly id: string;
  readonly source: 'memory';
  readonly kind: MemoryKind;
  readonly status: MemoryStatus;
  readonly scope: MemoryScope;
  readonly authority: Authority;
  readonly evidenceLevel: EvidenceLevel;
  readonly score: number;
  readonly rank: number;
  readonly text: string;
  readonly key?: string;
  readonly value?: string;
  readonly pinned: boolean;
  readonly createdAt: number;
  readonly date: string;
  readonly sourceRevision?: string;
  readonly validUntil?: number;
  readonly sourceUnavailable?: boolean;
  readonly hasConflict?: boolean;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly reasonCodes: readonly string[];
}

export interface TameRecallResult {
  readonly results: readonly TameRecallItem[];
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly asOf?: number;
  readonly untrustedDataNotice: string;
}

export const MEMORY_KINDS: readonly MemoryKind[] = Object.freeze([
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

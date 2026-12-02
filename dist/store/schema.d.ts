import type { DatabaseSync } from 'node:sqlite';
export declare const SCHEMA_VERSION = 1;
export declare const BUSY_TIMEOUT_MS = 5000;
/** Add additive vault.completeness column on pre-0.13 databases idempotently inside the active write transaction. */
export declare function ensureVaultCompletenessColumn(db: DatabaseSync): void;
/** Add additive session_stats columns on pre-0.13.8 databases and seed vault_baseline_chars once inside the active write transaction. */
export declare function ensureSessionStatsColumns(db: DatabaseSync): void;
/**
 * Create the schema or migrate a legacy one (global UNIQUE(event_id)) to UNIQUE(project, event_id).
 * Migration is one BEGIN IMMEDIATE transaction that copies every row with its id, rebuilds the FTS
 * index and bumps user_version; any error rolls back and leaves the old data untouched. The legacy
 * check is repeated after the write lock is taken so concurrent openers migrate at most once.
 */
export declare function initSchema(db: DatabaseSync): void;

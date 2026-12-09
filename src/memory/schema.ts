/**
 * SQLite + FTS5 schema definition, FTS query compiler, and row mapping for TAME.
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  TAME_SCHEMA_VERSION,
  type AdmissionDecision,
  type Authority,
  type EvidenceLevel,
  type MemoryKind,
  type MemoryRecord,
  type MemoryScope,
  type MemoryStatus,
  type Polarity,
  type SourceRole,
  type TameOptions,
} from './types.ts';
import { foldLocaleSafe } from './normalize.ts';
import { conditionFingerprint } from './dedupe.ts';

const MIGRATION_AUTH_RANK: Record<string, number> = {
  HOST_POLICY: 6,
  USER_EXPLICIT: 5,
  VERIFIED_ARTIFACT: 4,
  AGENT_PROPOSAL: 2,
  AGENT_OBSERVATION: 1,
  UNTRUSTED_EXTERNAL: 0,
};
const MIGRATION_EVID_RANK: Record<string, number> = {
  DIRECT: 4,
  CORROBORATED: 3,
  REPORTED: 2,
  UNKNOWN: 1,
};

export const DAY_MS = 86_400_000;

export interface TameIngestOptions {
  readonly sequence?: string;
  readonly streamKind?: string;
  readonly now?: number;
  readonly disableNearDedup?: boolean;
  readonly dryRun?: boolean;
}

export interface TameIngestResult {
  readonly decision: AdmissionDecision;
  readonly recordID?: string;
  readonly duplicateReceipt: boolean;
  readonly evictedCount: number;
}

export interface TameFtsMatch {
  readonly record: MemoryRecord;
  readonly bm25: number;
}

export interface TameCursorState {
  readonly lastSequence: string | null;
  readonly lastEventID: string | null;
  readonly updatedAt: number;
}

export function makeRecordId(): string {
  return `mem_${randomBytes(12).toString('hex')}`;
}

export function compileSafeFtsQuery(raw: string): string {
  const cleaned = foldLocaleSafe(raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/["'*^():{}\[\]\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned
    .split(' ')
    .map((t) => t.replace(/^[^a-z0-9_çğıöşü]+|[^a-z0-9_çğıöşü./-]+$/gi, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function defaultValidUntil(kind: MemoryKind, now: number, options: TameOptions): number | null {
  if (kind === 'OBSERVATION' || kind === 'WORKING_STATE') {
    return now + options.observationRetentionDays * DAY_MS;
  }
  return null;
}

export function rowToRecord(row: any): MemoryRecord {
  return {
    id: String(row.id),
    namespace: String(row.namespace),
    projectID: String(row.project_id),
    ...(typeof row.session_id === 'string' && row.session_id ? { sessionID: row.session_id } : {}),
    scope: row.scope_kind as MemoryScope,
    scopeID: String(row.scope_id),
    kind: row.kind as MemoryKind,
    ...(typeof row.typed_key === 'string' && row.typed_key ? { key: row.typed_key } : {}),
    ...(typeof row.safe_value === 'string' && row.safe_value ? { value: row.safe_value } : {}),
    text: String(row.text),
    polarity: (row.polarity ?? 'neutral') as Polarity,
    conditions: parseJsonArray<string>(row.conditions_json),
    sourceMessageIDs: parseJsonArray<string>(row.source_message_ids_json),
    sourceRole: row.source_role as SourceRole,
    authority: row.authority as Authority,
    evidenceLevel: row.evidence_level as EvidenceLevel,
    score: Number(row.score),
    status: row.status as MemoryStatus,
    pinned: Number(row.pinned) === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    observedAt: Number(row.observed_at),
    ...(row.valid_from !== null && row.valid_from !== undefined ? { validFrom: Number(row.valid_from) } : {}),
    ...(row.valid_until !== null && row.valid_until !== undefined ? { validUntil: Number(row.valid_until) } : {}),
    ...(typeof row.source_revision === 'string' && row.source_revision ? { sourceRevision: row.source_revision } : {}),
    ...(typeof row.supersedes_id === 'string' && row.supersedes_id ? { supersedesID: row.supersedes_id } : {}),
    contentHash: String(row.content_hash),
    policyVersion: String(row.policy_version),
    reasonCodes: parseJsonArray<string>(row.reason_codes_json),
    accessCount: Number(row.access_count ?? 0),
    ...(row.last_accessed_at !== null && row.last_accessed_at !== undefined ? { lastAccessedAt: Number(row.last_accessed_at) } : {}),
    ...(Number(row.source_unavailable ?? 0) === 1 ? { sourceUnavailable: true } : {}),
    ...(Number(row.has_conflict ?? 0) === 1 ? { hasConflict: true } : {}),
  };
}

function ensureTameTables(db: DatabaseSync): void {
  db.exec(`
      CREATE TABLE IF NOT EXISTS tame_schema (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tame_memory (
        rowid INTEGER PRIMARY KEY,
        namespace TEXT NOT NULL,
        id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        session_id TEXT,
        scope_kind TEXT NOT NULL CHECK(scope_kind IN ('session','task','project','worktree')),
        scope_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        typed_key TEXT,
        cond_fp TEXT NOT NULL DEFAULT '',
        safe_value TEXT,
        text TEXT NOT NULL,
        polarity TEXT NOT NULL DEFAULT 'neutral',
        conditions_json TEXT NOT NULL DEFAULT '[]',
        source_message_ids_json TEXT NOT NULL DEFAULT '[]',
        source_role TEXT NOT NULL,
        authority TEXT NOT NULL,
        evidence_level TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('ACTIVE','SUPERSEDED','QUARANTINED','EXPIRED')),
        pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
        score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 100),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        observed_at INTEGER NOT NULL,
        valid_from INTEGER,
        valid_until INTEGER,
        source_revision TEXT,
        supersedes_id TEXT,
        content_hash TEXT NOT NULL,
        policy_version TEXT NOT NULL,
        reason_codes_json TEXT NOT NULL DEFAULT '[]',
        access_count INTEGER NOT NULL DEFAULT 0,
        last_accessed_at INTEGER,
        source_unavailable INTEGER NOT NULL DEFAULT 0 CHECK(source_unavailable IN (0,1)),
        has_conflict INTEGER NOT NULL DEFAULT 0 CHECK(has_conflict IN (0,1)),
        logical_bytes INTEGER NOT NULL DEFAULT 0,
        UNIQUE(namespace, id)
      );

      CREATE INDEX IF NOT EXISTS tame_visible_idx
        ON tame_memory(namespace, scope_kind, scope_id, status, valid_until);

      CREATE INDEX IF NOT EXISTS tame_hash_idx
        ON tame_memory(namespace, scope_kind, scope_id, kind, content_hash);

      CREATE TABLE IF NOT EXISTS tame_evidence (
        namespace TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        source_identity TEXT NOT NULL,
        session_id TEXT NOT NULL,
        message_id TEXT,
        part_ordinal INTEGER,
        event_id TEXT,
        call_id TEXT,
        path TEXT,
        line_start INTEGER,
        line_end INTEGER,
        source_revision TEXT,
        safe_excerpt TEXT,
        unavailable INTEGER NOT NULL DEFAULT 0 CHECK(unavailable IN (0,1)),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, memory_id, source_identity),
        FOREIGN KEY (namespace, memory_id) REFERENCES tame_memory(namespace, id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS tame_relations (
        namespace TEXT NOT NULL,
        from_id TEXT NOT NULL,
        to_id TEXT NOT NULL,
        relation_kind TEXT NOT NULL CHECK(relation_kind IN ('SUPERSEDES','CONFLICTS','RESOLVES','DERIVED_FROM')),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, from_id, to_id, relation_kind),
        FOREIGN KEY (namespace, from_id) REFERENCES tame_memory(namespace, id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS tame_candidate (
        namespace TEXT NOT NULL,
        source_identity TEXT NOT NULL,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        score INTEGER NOT NULL,
        text TEXT NOT NULL,
        reason_codes_json TEXT NOT NULL DEFAULT '[]',
        expires_at INTEGER NOT NULL,
        logical_bytes INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, source_identity)
      );

      CREATE TABLE IF NOT EXISTS tame_receipts (
        namespace TEXT NOT NULL,
        source_identity TEXT NOT NULL,
        policy_epoch TEXT NOT NULL,
        action TEXT NOT NULL,
        record_id TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, source_identity, policy_epoch)
      );

      CREATE TABLE IF NOT EXISTS tame_cursor (
        namespace TEXT NOT NULL,
        session_id TEXT NOT NULL,
        stream_kind TEXT NOT NULL,
        last_sequence TEXT,
        last_event_id TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, session_id, stream_kind)
      );

      CREATE TABLE IF NOT EXISTS tame_tombstone (
        namespace TEXT NOT NULL,
        source_identity TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, source_identity)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS tame_fts USING fts5(
        text,
        typed_key,
        content='tame_memory',
        content_rowid='rowid',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS tame_fts_ai AFTER INSERT ON tame_memory BEGIN
        INSERT INTO tame_fts(rowid, text, typed_key) VALUES (new.rowid, new.text, COALESCE(new.typed_key, ''));
      END;

      CREATE TRIGGER IF NOT EXISTS tame_fts_ad AFTER DELETE ON tame_memory BEGIN
        INSERT INTO tame_fts(tame_fts, rowid, text, typed_key) VALUES ('delete', old.rowid, old.text, COALESCE(old.typed_key, ''));
      END;

      CREATE TRIGGER IF NOT EXISTS tame_fts_au AFTER UPDATE OF text, typed_key ON tame_memory BEGIN
        INSERT INTO tame_fts(tame_fts, rowid, text, typed_key) VALUES ('delete', old.rowid, old.text, COALESCE(old.typed_key, ''));
        INSERT INTO tame_fts(rowid, text, typed_key) VALUES (new.rowid, new.text, COALESCE(new.typed_key, ''));
      END;
    `);
}

function backfillConditionFingerprints(
  allRows: any[],
  updateFpStmt: any,
  quarantineBadCondStmt: any,
): Map<string, any[]> {
  const activeBySlot = new Map<string, any[]>();
  for (const row of allRows) {
    let parsed: unknown;
    let validConds = false;
    try {
      parsed = JSON.parse(String(row.conditions_json ?? '[]'));
      if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) {
        validConds = true;
      }
    } catch {
      validConds = false;
    }
    if (!validConds) {
      quarantineBadCondStmt.run(row.namespace, row.id);
      continue;
    }
    const computedFp = conditionFingerprint(parsed as string[], String(row.kind));
    if (String(row.cond_fp ?? '') !== computedFp) {
      updateFpStmt.run(computedFp, row.namespace, row.id);
    }
    if (row.status === 'ACTIVE' && row.typed_key !== null && row.typed_key !== undefined) {
      const slotKey = `${row.namespace}\0${row.scope_kind}\0${row.scope_id}\0${row.kind}\0${row.typed_key}\0${computedFp}`;
      const list = activeBySlot.get(slotKey) ?? [];
      list.push(row);
      activeBySlot.set(slotKey, list);
    }
  }
  return activeBySlot;
}

function resolveDuplicateActiveSlots(
  activeBySlot: Map<string, any[]>,
  retireDupStmt: any,
  conflictDupStmt: any,
  markWinnerConflictStmt: any,
): void {
  // Resolve any duplicate active rows in the same (namespace, scope, kind, typed_key, cond_fp) slot deterministically.
  for (const group of activeBySlot.values()) {
    if (group.length <= 1) continue;
    group.sort((a, b) => {
      const aa = MIGRATION_AUTH_RANK[String(a.authority)] ?? 0;
      const ba = MIGRATION_AUTH_RANK[String(b.authority)] ?? 0;
      if (ba !== aa) return ba - aa;
      const ae = MIGRATION_EVID_RANK[String(a.evidence_level)] ?? 0;
      const be = MIGRATION_EVID_RANK[String(b.evidence_level)] ?? 0;
      if (be !== ae) return be - ae;
      const ut = Number(b.updated_at ?? 0) - Number(a.updated_at ?? 0);
      if (ut !== 0) return ut;
      return String(b.id).localeCompare(String(a.id));
    });
    const winner = group[0];
    const winnerRank = MIGRATION_AUTH_RANK[String(winner.authority)] ?? 0;
    for (let i = 1; i < group.length; i++) {
      const loser = group[i];
      const loserRank = MIGRATION_AUTH_RANK[String(loser.authority)] ?? 0;
      if (loserRank === winnerRank && String(loser.safe_value ?? '') !== String(winner.safe_value ?? '')) {
        conflictDupStmt.run(loser.namespace, loser.id);
        markWinnerConflictStmt.run(winner.namespace, winner.id);
      } else {
        retireDupStmt.run(loser.namespace, loser.id);
      }
    }
  }
}

function migrateTameSchemaV3(db: DatabaseSync): void {
  db.exec(`DROP INDEX IF EXISTS tame_active_typed_idx`);
  const allRows = db.prepare(
    `SELECT namespace, id, kind, conditions_json, cond_fp, status, scope_kind, scope_id, typed_key, safe_value, authority, evidence_level, updated_at FROM tame_memory`,
  ).all() as any[];
  const updateFpStmt = db.prepare(`UPDATE tame_memory SET cond_fp = ? WHERE namespace = ? AND id = ?`);
  const quarantineBadCondStmt = db.prepare(
    `UPDATE tame_memory SET status = 'QUARANTINED', cond_fp = '__malformed__' WHERE namespace = ? AND id = ?`,
  );
  const activeBySlot = backfillConditionFingerprints(allRows, updateFpStmt, quarantineBadCondStmt);
  const retireDupStmt = db.prepare(`UPDATE tame_memory SET status = 'SUPERSEDED' WHERE namespace = ? AND id = ?`);
  const conflictDupStmt = db.prepare(`UPDATE tame_memory SET status = 'QUARANTINED', has_conflict = 1 WHERE namespace = ? AND id = ?`);
  const markWinnerConflictStmt = db.prepare(`UPDATE tame_memory SET has_conflict = 1 WHERE namespace = ? AND id = ?`);
  resolveDuplicateActiveSlots(activeBySlot, retireDupStmt, conflictDupStmt, markWinnerConflictStmt);
}

function ensureTameIndexes(db: DatabaseSync): void {
  db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS tame_active_typed_idx
        ON tame_memory(namespace, scope_kind, scope_id, kind, typed_key, cond_fp)
        WHERE status = 'ACTIVE' AND typed_key IS NOT NULL;
    `);
}

export function initTameSchema(db: DatabaseSync): void {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('BEGIN IMMEDIATE');
  try {
    ensureTameTables(db);
    // Ordered additive schema version check + migration:
    //   v1 -> v2: cond_fp + unavailable columns & conditional typed index
    //   v1/v2 -> v3: backfill cond_fp from conditions_json via canonical conditionFingerprint(),
    //                quarantine malformed conditions_json, resolve duplicate active typed slots deterministically.
    const existingVerRow = db.prepare(`SELECT version FROM tame_schema WHERE id = 1`).get() as any;
    const existingVer = existingVerRow ? Number(existingVerRow.version) : 0;
    if (existingVer > TAME_SCHEMA_VERSION) {
      throw new Error(`opencode-trim TAME: unsupported future schema version ${existingVer} > ${TAME_SCHEMA_VERSION}`);
    }
    const memCols = db.prepare(`PRAGMA table_info(tame_memory)`).all() as Array<{ name?: string }>;
    if (!memCols.some((c) => c.name === 'cond_fp')) {
      db.exec(`ALTER TABLE tame_memory ADD COLUMN cond_fp TEXT NOT NULL DEFAULT ''`);
    }
    const evCols = db.prepare(`PRAGMA table_info(tame_evidence)`).all() as Array<{ name?: string }>;
    if (!evCols.some((c) => c.name === 'unavailable')) {
      db.exec(`ALTER TABLE tame_evidence ADD COLUMN unavailable INTEGER NOT NULL DEFAULT 0`);
    }
    if (existingVer < 3) {
      migrateTameSchemaV3(db);
    }
    ensureTameIndexes(db);
    db.prepare(`
      INSERT INTO tame_schema(id, version, updated_at) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at
    `).run(TAME_SCHEMA_VERSION, Date.now());
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

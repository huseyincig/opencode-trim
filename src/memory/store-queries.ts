/**
 * Read-only query helpers (FTS5 search, recent listing, evidence lookup, stats) for TAME.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { CallerScope, EvidenceRef, MemoryKind, MemoryRecord } from './types.ts';
import { compileSafeFtsQuery, rowToRecord, type TameCursorState, type TameFtsMatch } from './schema.ts';

/**
 * Canonical caller-scope authorization check shared across searchFts, listRecent,
 * getById (when caller supplied), and expandMemoryRecord.
 */
export function authorizeRecordRead(
  caller: CallerScope,
  record: MemoryRecord,
  now: number = Date.now(),
): boolean {
  if (!caller.namespace) return false;
  const sameNamespace = record.namespace === caller.namespace;
  if (!sameNamespace) {
    // Cross-project search NEVER exposes session, task, or worktree records.
    if (caller.allowAllNamespaces !== true || record.scope !== 'project') return false;
  }
  if (record.scope === 'session') {
    if (!caller.callerSessionID || record.scopeID !== caller.callerSessionID) return false;
  } else if (record.scope === 'task') {
    const taskMatch = Boolean(caller.callerTaskID && record.scopeID === caller.callerTaskID);
    const sessTaskMatch = Boolean(caller.callerSessionID && record.scopeID === `task:${caller.callerSessionID}`);
    if (!taskMatch && !sessTaskMatch) return false;
  } else if (record.scope === 'worktree') {
    if (!caller.callerWorktreeID || record.scopeID !== caller.callerWorktreeID) return false;
  } else if (record.scope !== 'project') {
    return false;
  }

  if (caller.includeHistorical !== true) {
    if (record.status !== 'ACTIVE') return false;
    if (record.validFrom !== undefined && record.validFrom > now) return false;
    if (record.validUntil !== undefined && record.validUntil <= now) return false;
    if (record.hasConflict === true) return false;
    if (record.sourceUnavailable === true) return false;
  }
  return true;
}

function appendScopeVisibilitySql(
  alias: string,
  namespace: string,
  opts: {
    callerSessionID?: string;
    callerWorktreeID?: string;
    callerTaskID?: string;
    allowAllNamespaces?: boolean;
  } | undefined,
  where: string[],
  params: any[],
): void {
  const pfx = alias ? `${alias}.` : '';
  const branches: string[] = [];
  if (opts?.allowAllNamespaces === true) {
    branches.push(`${pfx}scope_kind = 'project'`);
  } else {
    where.push(`${pfx}namespace = ?`);
    params.push(namespace);
    branches.push(`${pfx}scope_kind = 'project'`);
  }
  if (opts?.callerSessionID) {
    branches.push(`(${pfx}namespace = ? AND ${pfx}scope_kind = 'session' AND ${pfx}scope_id = ?)`);
    params.push(namespace, opts.callerSessionID);
    branches.push(`(${pfx}namespace = ? AND ${pfx}scope_kind = 'task' AND ${pfx}scope_id = ?)`);
    params.push(namespace, `task:${opts.callerSessionID}`);
  }
  if (opts?.callerTaskID) {
    branches.push(`(${pfx}namespace = ? AND ${pfx}scope_kind = 'task' AND ${pfx}scope_id = ?)`);
    params.push(namespace, opts.callerTaskID);
  }
  if (opts?.callerWorktreeID) {
    branches.push(`(${pfx}namespace = ? AND ${pfx}scope_kind = 'worktree' AND ${pfx}scope_id = ?)`);
    params.push(namespace, opts.callerWorktreeID);
  }
  where.push(`(${branches.join(' OR ')})`);
}

export function createTameQueries(db: DatabaseSync, isClosed: () => boolean) {
  const getByIdStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND id = ?`);
  const getEvidenceStmt = db.prepare(`SELECT * FROM tame_evidence WHERE namespace = ? AND memory_id = ? ORDER BY created_at ASC`);
  const ACCESS_COOLDOWN_MS = 60_000;
  const recordAccessStmt = db.prepare(
    `UPDATE tame_memory
     SET access_count = MIN(access_count + 1, 1000), last_accessed_at = ?
     WHERE namespace = ? AND id = ? AND (last_accessed_at IS NULL OR (? - last_accessed_at) >= ?)`,
  );
  const getCursorStmt = db.prepare(
    `SELECT last_sequence, last_event_id, updated_at FROM tame_cursor WHERE namespace = ? AND session_id = ? AND stream_kind = ?`,
  );
  const statsMemStmt = db.prepare(
    `SELECT
      SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN status = 'ACTIVE' AND has_conflict = 1 THEN 1 ELSE 0 END) AS conflicts,
      SUM(CASE WHEN status = 'ACTIVE' AND source_unavailable = 1 THEN 1 ELSE 0 END) AS unavailable,
      COALESCE(SUM(CASE WHEN status = 'ACTIVE' THEN logical_bytes ELSE 0 END), 0) AS bytes
    FROM tame_memory WHERE namespace = ?`,
  );
  const statsCandStmt = db.prepare(`SELECT COUNT(*) AS c FROM tame_candidate WHERE namespace = ?`);

  return {
    getById(namespace: string, id: string, caller?: CallerScope, now?: number): MemoryRecord | null {
      if (isClosed()) return null;
      const row = getByIdStmt.get(namespace, id) as any;
      if (!row) return null;
      const rec = rowToRecord(row);
      if (caller && !authorizeRecordRead(caller, rec, now)) return null;
      return rec;
    },

    getEvidence(namespace: string, memoryID: string): EvidenceRef[] {
      if (isClosed()) return [];
      const rows = getEvidenceStmt.all(namespace, memoryID) as any[];
      return rows
        .filter((r) => String(r.namespace) === namespace)
        .map((r) => ({
          namespace: String(r.namespace),
          sessionID: String(r.session_id),
          ...(r.message_id ? { messageID: String(r.message_id) } : {}),
          ...(r.part_ordinal !== null && r.part_ordinal !== undefined ? { partOrdinal: Number(r.part_ordinal) } : {}),
          ...(r.event_id ? { eventID: String(r.event_id) } : {}),
          ...(r.call_id ? { callID: String(r.call_id) } : {}),
          ...(r.path ? { path: String(r.path) } : {}),
          ...(r.line_start !== null && r.line_start !== undefined ? { lineStart: Number(r.line_start) } : {}),
          ...(r.line_end !== null && r.line_end !== undefined ? { lineEnd: Number(r.line_end) } : {}),
          ...(r.source_revision ? { sourceRevision: String(r.source_revision) } : {}),
          ...(r.safe_excerpt ? { safeExcerpt: String(r.safe_excerpt) } : {}),
        }));
    },

    searchFts(
      namespace: string,
      query: string,
      opts?: {
        limit?: number;
        kind?: MemoryKind;
        sessionID?: string;
        callerSessionID?: string;
        callerWorktreeID?: string;
        callerTaskID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        days?: number;
        now?: number;
      },
    ): TameFtsMatch[] {
      if (isClosed()) return [];
      const ftsQuery = compileSafeFtsQuery(query);
      if (!ftsQuery) return [];
      const limit = Math.max(1, Math.min(50, opts?.limit ?? 20));
      const now = opts?.now ?? Date.now();
      const where: string[] = ['tame_fts MATCH ?'];
      const params: any[] = [ftsQuery];

      appendScopeVisibilitySql('m', namespace, opts, where, params);

      if (opts?.includeHistorical !== true) {
        where.push(`m.status = 'ACTIVE'`);
        where.push(`(m.valid_from IS NULL OR m.valid_from <= ?)`);
        where.push(`(m.valid_until IS NULL OR m.valid_until > ?)`);
        where.push(`m.has_conflict = 0`);
        where.push(`m.source_unavailable = 0`);
        params.push(now, now);
      }
      if (opts?.kind) {
        where.push('m.kind = ?');
        params.push(opts.kind);
      }
      if (opts?.sessionID) {
        where.push('m.session_id = ?');
        params.push(opts.sessionID);
      }
      if (typeof opts?.days === 'number' && Number.isFinite(opts.days) && opts.days >= 1) {
        where.push('m.created_at >= ?');
        params.push(now - opts.days * 86_400_000);
      }
      params.push(limit);

      const sql = `
        SELECT m.*, bm25(tame_fts) AS rank
        FROM tame_fts
        JOIN tame_memory m ON m.rowid = tame_fts.rowid
        WHERE ${where.join(' AND ')}
        ORDER BY rank ASC, m.updated_at DESC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params) as any[];
      return rows.map((r) => ({ record: rowToRecord(r), bm25: Number(r.rank ?? 0) }));
    },

    listRecent(
      namespace: string,
      opts?: {
        limit?: number;
        kind?: MemoryKind;
        sessionID?: string;
        callerSessionID?: string;
        callerWorktreeID?: string;
        callerTaskID?: string;
        includeHistorical?: boolean;
        allowAllNamespaces?: boolean;
        days?: number;
        now?: number;
      },
    ): MemoryRecord[] {
      if (isClosed()) return [];
      const limit = Math.max(1, Math.min(50, opts?.limit ?? 10));
      const now = opts?.now ?? Date.now();
      const where: string[] = [];
      const params: any[] = [];

      appendScopeVisibilitySql('', namespace, opts, where, params);

      if (opts?.includeHistorical !== true) {
        where.push(`status = 'ACTIVE'`);
        where.push(`(valid_from IS NULL OR valid_from <= ?)`);
        where.push(`(valid_until IS NULL OR valid_until > ?)`);
        where.push(`has_conflict = 0`);
        where.push(`source_unavailable = 0`);
        params.push(now, now);
      }
      if (opts?.kind) {
        where.push('kind = ?');
        params.push(opts.kind);
      }
      if (opts?.sessionID) {
        where.push('session_id = ?');
        params.push(opts.sessionID);
      }
      if (typeof opts?.days === 'number' && Number.isFinite(opts.days) && opts.days >= 1) {
        where.push('created_at >= ?');
        params.push(now - opts.days * 86_400_000);
      }
      params.push(limit);
      const sql = `SELECT * FROM tame_memory ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, id ASC LIMIT ?`;
      return (db.prepare(sql).all(...params) as any[]).map(rowToRecord);
    },

    recordAccess(namespace: string, id: string, now: number = Date.now()): void {
      if (isClosed()) return;
      recordAccessStmt.run(now, namespace, id, now, ACCESS_COOLDOWN_MS);
    },

    recordAccessBatch(
      namespace: string,
      ids: readonly string[],
      now: number = Date.now(),
      onError?: (err: unknown) => void,
    ): boolean {
      if (isClosed() || ids.length === 0) return false;
      try {
        db.exec('BEGIN IMMEDIATE');
      } catch (err) {
        if (onError) {
          try { onError(err); } catch {}
        }
        return false;
      }
      try {
        for (const id of ids) {
          recordAccessStmt.run(now, namespace, id, now, ACCESS_COOLDOWN_MS);
        }
        db.exec('COMMIT');
        return true;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        if (onError) {
          try { onError(err); } catch {}
        }
        return false;
      }
    },

    getCursor(namespace: string, sessionID: string, streamKind: string = 'events'): TameCursorState | null {
      if (isClosed()) return null;
      const row = getCursorStmt.get(namespace, sessionID, streamKind) as any;
      if (!row) return null;
      return {
        lastSequence: row.last_sequence !== null ? String(row.last_sequence) : null,
        lastEventID: row.last_event_id !== null ? String(row.last_event_id) : null,
        updatedAt: Number(row.updated_at),
      };
    },

    stats(namespace: string): {
      active: number;
      candidates: number;
      conflicts: number;
      sourceUnavailable: number;
      logicalBytes: number;
    } {
      if (isClosed()) return { active: 0, candidates: 0, conflicts: 0, sourceUnavailable: 0, logicalBytes: 0 };
      const mRow = statsMemStmt.get(namespace) as any;
      const cRow = statsCandStmt.get(namespace) as any;
      return {
        active: Number(mRow?.active ?? 0),
        candidates: Number(cRow?.c ?? 0),
        conflicts: Number(mRow?.conflicts ?? 0),
        sourceUnavailable: Number(mRow?.unavailable ?? 0),
        logicalBytes: Number(mRow?.bytes ?? 0),
      };
    },
  };
}

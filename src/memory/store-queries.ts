/**
 * Read-only query helpers (FTS5 search, recent listing, evidence lookup, stats) for TAME.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { EvidenceRef, MemoryKind, MemoryRecord } from './types.ts';
import { compileSafeFtsQuery, rowToRecord, type TameCursorState, type TameFtsMatch } from './schema.ts';

export function createTameQueries(db: DatabaseSync, isClosed: () => boolean) {
  const getByIdStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND id = ?`);
  const getEvidenceStmt = db.prepare(`SELECT * FROM tame_evidence WHERE namespace = ? AND memory_id = ? ORDER BY created_at ASC`);
  const recordAccessStmt = db.prepare(
    `UPDATE tame_memory SET access_count = access_count + 1, last_accessed_at = ? WHERE namespace = ? AND id = ?`,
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
    getById(namespace: string, id: string): MemoryRecord | null {
      if (isClosed()) return null;
      const row = getByIdStmt.get(namespace, id) as any;
      return row ? rowToRecord(row) : null;
    },

    getEvidence(namespace: string, memoryID: string): EvidenceRef[] {
      if (isClosed()) return [];
      const rows = getEvidenceStmt.all(namespace, memoryID) as any[];
      return rows.map((r) => ({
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
      opts?: { limit?: number; kind?: MemoryKind; sessionID?: string; includeHistorical?: boolean; allowAllNamespaces?: boolean; now?: number },
    ): TameFtsMatch[] {
      if (isClosed()) return [];
      const ftsQuery = compileSafeFtsQuery(query);
      if (!ftsQuery) return [];
      const limit = Math.max(1, Math.min(50, opts?.limit ?? 20));
      const now = opts?.now ?? Date.now();
      const where: string[] = ['tame_fts MATCH ?'];
      const params: any[] = [ftsQuery];

      if (opts?.allowAllNamespaces !== true) {
        where.push('m.namespace = ?');
        params.push(namespace);
      }
      if (opts?.includeHistorical !== true) {
        where.push(`m.status = 'ACTIVE'`);
        where.push(`(m.valid_until IS NULL OR m.valid_until > ?)`);
        params.push(now);
      }
      if (opts?.kind) {
        where.push('m.kind = ?');
        params.push(opts.kind);
      }
      if (opts?.sessionID) {
        where.push('m.session_id = ?');
        params.push(opts.sessionID);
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
      opts?: { limit?: number; kind?: MemoryKind; sessionID?: string; includeHistorical?: boolean; allowAllNamespaces?: boolean; now?: number },
    ): MemoryRecord[] {
      if (isClosed()) return [];
      const limit = Math.max(1, Math.min(50, opts?.limit ?? 10));
      const now = opts?.now ?? Date.now();
      const where: string[] = [];
      const params: any[] = [];
      if (opts?.allowAllNamespaces !== true) {
        where.push('namespace = ?');
        params.push(namespace);
      }
      if (opts?.includeHistorical !== true) {
        where.push(`status = 'ACTIVE'`);
        where.push(`(valid_until IS NULL OR valid_until > ?)`);
        params.push(now);
      }
      if (opts?.kind) {
        where.push('kind = ?');
        params.push(opts.kind);
      }
      if (opts?.sessionID) {
        where.push('session_id = ?');
        params.push(opts.sessionID);
      }
      params.push(limit);
      const sql = `SELECT * FROM tame_memory ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, id ASC LIMIT ?`;
      return (db.prepare(sql).all(...params) as any[]).map(rowToRecord);
    },

    recordAccess(namespace: string, id: string, now: number = Date.now()): void {
      if (isClosed()) return;
      recordAccessStmt.run(now, namespace, id);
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

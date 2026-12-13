/**
 * Additive, transactional SQLite + FTS5 store for TAME.
 * Shares the single DatabaseSync handle owned by src/memory-store.ts without touching
 * existing compaction history, Vault, prune_decisions, or session_stats tables.
 */
import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '../redact.ts';
import {
  TAME_POLICY_VERSION,
  type EvidenceRef,
  type ExtractedCandidate,
  type MemoryRecord,
  type TameOptions,
} from './types.ts';
import { decideAdmission } from './admission.ts';
import { classifyCandidateRelation, computeContentHash, conditionFingerprint, normalizeTypedKey } from './dedupe.ts';
import { estimateRecordLogicalBytes, isRecordExpired, selectEvictionVictims, type IncomingRetentionHint } from './lifecycle.ts';
import {
  DAY_MS,
  compileSafeFtsQuery,
  defaultValidUntil,
  initTameSchema,
  makeRecordId,
  rowToRecord,
  type TameCursorState,
  type TameFtsMatch,
  type TameIngestOptions,
  type TameIngestResult,
} from './schema.ts';
import { createTameQueries } from './store-queries.ts';

export { compileSafeFtsQuery };
export type { TameIngestOptions, TameIngestResult, TameFtsMatch, TameCursorState };

const RECEIPT_RETENTION_DAYS = 30;
const NO_CANDIDATE_RECEIPT_RETENTION_DAYS = 7;
const MAINTENANCE_INTERVAL_INGESTS = 50;
const MAX_EVIDENCE_PER_MEMORY = 12;
const MAX_RELATIONS_PER_MEMORY = 16;
const MAX_RECEIPTS_PER_NS = 10_000;
const MAINTENANCE_SLICE = 64;

export function openTameStore(db: DatabaseSync, options: TameOptions, trustedNamespace?: string) {
  initTameSchema(db);
  let closed = false;
  let ingestCounter = 0;
  const queries = createTameQueries(db, () => closed);

  const checkReceiptStmt = db.prepare(
    `SELECT action, record_id FROM tame_receipts WHERE namespace = ? AND source_identity = ? AND policy_epoch = ?`,
  );
  const checkTombstoneStmt = db.prepare(
    `SELECT 1 AS hit FROM tame_tombstone WHERE namespace = ? AND source_identity = ?`,
  );
  const insertReceiptStmt = db.prepare(
    `INSERT OR IGNORE INTO tame_receipts(namespace, source_identity, policy_epoch, action, record_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const deleteReceiptStmt = db.prepare(
    `DELETE FROM tame_receipts WHERE namespace = ? AND source_identity = ?`,
  );
  const pruneOldReceiptsStmt = db.prepare(`
    DELETE FROM tame_receipts
    WHERE rowid IN (
      SELECT rowid FROM tame_receipts WHERE created_at < ? LIMIT ?
    )
  `);
  const pruneOldNoCandidateReceiptsStmt = db.prepare(`
    DELETE FROM tame_receipts
    WHERE rowid IN (
      SELECT rowid FROM tame_receipts WHERE action = 'NO_CANDIDATE' AND created_at < ? LIMIT ?
    )
  `);
  const upsertCursorStmt = db.prepare(`
    INSERT INTO tame_cursor(namespace, session_id, stream_kind, last_sequence, last_event_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(namespace, session_id, stream_kind) DO UPDATE SET
      last_sequence = COALESCE(excluded.last_sequence, tame_cursor.last_sequence),
      last_event_id = COALESCE(excluded.last_event_id, tame_cursor.last_event_id),
      updated_at = excluded.updated_at
  `);
  // Direct indexed L1 & L2 lookups eliminate LIMIT-64 blind spots & UNIQUE collisions.
  const findActiveByHashStmt = db.prepare(
    `SELECT * FROM tame_memory WHERE namespace = ? AND scope_kind = ? AND scope_id = ? AND kind = ? AND content_hash = ? AND status = 'ACTIVE' LIMIT 4`,
  );
  const findActiveByTypedKeyStmt = db.prepare(
    `SELECT * FROM tame_memory WHERE namespace = ? AND scope_kind = ? AND scope_id = ? AND kind = ? AND typed_key = ? AND status = 'ACTIVE' LIMIT 16`,
  );
  const findActiveFailuresByKeyStmt = db.prepare(
    `SELECT id FROM tame_memory WHERE namespace = ? AND scope_kind = ? AND scope_id = ? AND kind = 'FAILURE' AND typed_key = ? AND status = 'ACTIVE' LIMIT 8`,
  );
  const listScopedActiveStmt = db.prepare(
    `SELECT * FROM tame_memory WHERE namespace = ? AND scope_kind = ? AND scope_id = ? AND kind = ? AND status = 'ACTIVE' ORDER BY updated_at DESC LIMIT 64`,
  );
  const listNamespaceActiveStmt = db.prepare(
    `SELECT * FROM tame_memory WHERE namespace = ? AND status = 'ACTIVE' ORDER BY updated_at ASC`,
  );
  const sumActiveBytesStmt = db.prepare(
    `SELECT COALESCE(SUM(logical_bytes), 0) AS total FROM tame_memory WHERE namespace = ? AND status = 'ACTIVE'`,
  );
  const insertMemoryStmt = db.prepare(`
    INSERT INTO tame_memory(
      namespace, id, project_id, session_id, scope_kind, scope_id, kind, typed_key, cond_fp, safe_value,
      text, polarity, conditions_json, source_message_ids_json, source_role, authority, evidence_level,
      status, pinned, score, created_at, updated_at, observed_at, valid_from, valid_until,
      source_revision, supersedes_id, content_hash, policy_version, reason_codes_json,
      access_count, last_accessed_at, source_unavailable, has_conflict, logical_bytes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, 0, ?)
  `);
  const supersedeStmt = db.prepare(
    `UPDATE tame_memory SET status = 'SUPERSEDED', updated_at = ? WHERE namespace = ? AND id = ?`,
  );
  // Do NOT bump updated_at when flagging conflict or source_unavailable (preserves original retention clock).
  const markConflictStmt = db.prepare(
    `UPDATE tame_memory SET has_conflict = 1 WHERE namespace = ? AND id = ?`,
  );
  const insertEvidenceStmt = db.prepare(`
    INSERT OR IGNORE INTO tame_evidence(
      namespace, memory_id, source_identity, session_id, message_id, part_ordinal, event_id,
      call_id, path, line_start, line_end, source_revision, safe_excerpt, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRelationStmt = db.prepare(`
    INSERT OR IGNORE INTO tame_relations(namespace, from_id, to_id, relation_kind, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const upsertCandidateStmt = db.prepare(`
    INSERT OR REPLACE INTO tame_candidate(
      namespace, source_identity, session_id, kind, score, text, reason_codes_json, expires_at, logical_bytes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const candidateBytesStmt = db.prepare(
    `SELECT COALESCE(SUM(logical_bytes), 0) AS total FROM tame_candidate WHERE namespace = ?`,
  );
  const evictOldestCandidateStmt = db.prepare(`
    DELETE FROM tame_candidate WHERE rowid IN (
      SELECT rowid FROM tame_candidate WHERE namespace = ? ORDER BY expires_at ASC, created_at ASC LIMIT 8
    )
  `);
  const deleteMemoryStmt = db.prepare(`DELETE FROM tame_memory WHERE namespace = ? AND id = ?`);
  const getByIdStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND id = ?`);
  const getSourceIdsForMemoryStmt = db.prepare(
    `SELECT source_identity FROM tame_evidence WHERE namespace = ? AND memory_id = ?`,
  );
  const insertTombstoneStmt = db.prepare(
    `INSERT OR IGNORE INTO tame_tombstone(namespace, source_identity, reason, created_at) VALUES (?, ?, ?, ?)`,
  );
  const deleteSessionAndTaskScopedStmt = db.prepare(
    `DELETE FROM tame_memory WHERE namespace = ? AND ((scope_kind = 'session' AND scope_id = ?) OR (scope_kind = 'task' AND scope_id = ?))`,
  );
  const markSessionEvidenceUnavailableStmt = db.prepare(
    `UPDATE tame_evidence SET unavailable = 1 WHERE namespace = ? AND session_id = ?`,
  );
  // Mark project/worktree records source_unavailable ONLY when zero surviving available evidence rows remain!
  const markOrphanedSourceUnavailableStmt = db.prepare(`
    UPDATE tame_memory
    SET source_unavailable = 1
    WHERE namespace = ?
      AND status = 'ACTIVE'
      AND (
        session_id = ?
        OR id IN (SELECT memory_id FROM tame_evidence WHERE namespace = ? AND session_id = ?)
      )
      AND NOT EXISTS (
        SELECT 1 FROM tame_evidence e
        WHERE e.namespace = tame_memory.namespace
          AND e.memory_id = tame_memory.id
          AND e.unavailable = 0
      )
  `);
  const findRevertAnchorTimeStmt = db.prepare(
    `SELECT MAX(created_at) AS anchor_at FROM tame_evidence WHERE namespace = ? AND session_id = ? AND message_id = ?`,
  );
  const quarantineAfterRevertStmt = db.prepare(`
    UPDATE tame_memory
    SET status = 'QUARANTINED'
    WHERE namespace = ?
      AND status = 'ACTIVE'
      AND id IN (
        SELECT memory_id FROM tame_evidence
        WHERE namespace = ? AND session_id = ? AND created_at > ?
      )
      AND NOT EXISTS (
        SELECT 1 FROM tame_evidence e
        WHERE e.namespace = tame_memory.namespace
          AND e.memory_id = tame_memory.id
          AND (e.session_id != ? OR e.created_at <= ?)
      )
  `);
  const deleteEvidenceAfterRevertStmt = db.prepare(
    `DELETE FROM tame_evidence WHERE namespace = ? AND session_id = ? AND created_at > ?`,
  );
  const quarantineSessionScopedStmt = db.prepare(
    `UPDATE tame_memory SET status = 'QUARANTINED' WHERE namespace = ? AND status = 'ACTIVE' AND ((scope_kind = 'session' AND scope_id = ?) OR (scope_kind = 'task' AND scope_id = ?))`,
  );
  const deleteSessionCandidatesStmt = db.prepare(
    `DELETE FROM tame_candidate WHERE namespace = ? AND session_id = ?`,
  );
  const deleteSessionCursorStmt = db.prepare(
    `DELETE FROM tame_cursor WHERE namespace = ? AND session_id = ?`,
  );
  const expireOldCandidatesStmt = db.prepare(
    `DELETE FROM tame_candidate WHERE namespace = ? AND expires_at <= ?`,
  );
  const expireMemoryStmt = db.prepare(
    `UPDATE tame_memory SET status = 'EXPIRED' WHERE namespace = ? AND id = ?`,
  );
  const countEvidenceForMemStmt = db.prepare(
    `SELECT COUNT(*) AS c FROM tame_evidence WHERE namespace = ? AND memory_id = ?`,
  );
  const countRelationsForMemStmt = db.prepare(
    `SELECT COUNT(*) AS c FROM tame_relations WHERE namespace = ? AND from_id = ?`,
  );
  const sumHistoricalBytesStmt = db.prepare(
    `SELECT COALESCE(SUM(logical_bytes), 0) AS total FROM tame_memory WHERE namespace = ? AND status != 'ACTIVE'`,
  );
  const listOldestHistoricalSliceStmt = db.prepare(
    `SELECT id, logical_bytes FROM tame_memory WHERE namespace = ? AND status != 'ACTIVE' AND pinned = 0 ORDER BY updated_at ASC, id ASC LIMIT ?`,
  );
  const listExpiredByValidUntilSliceStmt = db.prepare(
    `SELECT id FROM tame_memory WHERE namespace = ? AND status = 'ACTIVE' AND valid_until IS NOT NULL AND valid_until <= ? LIMIT ?`,
  );
  const listOldestActiveSliceStmt = db.prepare(
    `SELECT * FROM tame_memory WHERE namespace = ? AND status = 'ACTIVE' ORDER BY updated_at ASC, id ASC LIMIT ?`,
  );
  const countReceiptsStmt = db.prepare(
    `SELECT COUNT(*) AS c FROM tame_receipts WHERE namespace = ?`,
  );
  const pruneExcessReceiptsStmt = db.prepare(`
    DELETE FROM tame_receipts
    WHERE rowid IN (
      SELECT rowid FROM tame_receipts WHERE namespace = ? ORDER BY created_at ASC LIMIT ?
    )
  `);
  const historicalBudgetBytes = Math.min(2_097_152, Math.max(4096, Math.floor(options.activeBudgetBytes / 2)));

  const attachEvidence = (namespace: string, memoryID: string, sourceIdentity: string, refs: readonly EvidenceRef[], now: number): void => {
    const existingCount = Number((countEvidenceForMemStmt.get(namespace, memoryID) as any)?.c ?? 0);
    const remainingSlots = Math.max(0, MAX_EVIDENCE_PER_MEMORY - existingCount);
    if (remainingSlots <= 0) return;
    const list = (refs.length > 0 ? refs : [{ namespace, sessionID: 'unknown' }]).slice(0, Math.min(8, remainingSlots));
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      const safeExcerpt = r.safeExcerpt ? redactSecrets(r.safeExcerpt).slice(0, 240) : null;
      insertEvidenceStmt.run(
        namespace,
        memoryID,
        `${sourceIdentity}#${i}`,
        r.sessionID,
        r.messageID ?? null,
        r.partOrdinal ?? null,
        r.eventID ?? null,
        r.callID ?? null,
        r.path ?? null,
        r.lineStart ?? null,
        r.lineEnd ?? null,
        r.sourceRevision ?? null,
        safeExcerpt,
        now,
      );
    }
  };

  const insertRelationBounded = (namespace: string, fromID: string, toID: string, kind: string, now: number): void => {
    const cur = Number((countRelationsForMemStmt.get(namespace, fromID) as any)?.c ?? 0);
    if (cur >= MAX_RELATIONS_PER_MEMORY) return;
    insertRelationStmt.run(namespace, fromID, toID, kind, now);
  };

  const enforceCandidateBudget = (ns: string, addingBytes: number): boolean => {
    // Hard pre-check: reject single candidate larger than total candidate budget without evicting smaller rows.
    if (addingBytes > options.candidateBudgetBytes) return false;
    let guard = 0;
    while (guard++ < 32) {
      const cur = Number((candidateBytesStmt.get(ns) as any)?.total ?? 0);
      if (cur + addingBytes <= options.candidateBudgetBytes) return true;
      const res = evictOldestCandidateStmt.run(ns);
      if (!res.changes) break;
    }
    const finalCur = Number((candidateBytesStmt.get(ns) as any)?.total ?? 0);
    return finalCur + addingBytes <= options.candidateBudgetBytes;
  };

  const loadComparisonSet = (candidate: ExtractedCandidate, normalizedKey: string | undefined): MemoryRecord[] => {
    const ns = candidate.namespace;
    const byId = new Map<string, MemoryRecord>();
    const candHash = computeContentHash({ ...candidate, key: normalizedKey });
    for (const row of findActiveByHashStmt.all(ns, candidate.scope, candidate.scopeID, candidate.kind, candHash) as any[]) {
      const rec = rowToRecord(row);
      byId.set(rec.id, rec);
    }
    if (normalizedKey) {
      for (const row of findActiveByTypedKeyStmt.all(ns, candidate.scope, candidate.scopeID, candidate.kind, normalizedKey) as any[]) {
        const rec = rowToRecord(row);
        byId.set(rec.id, rec);
      }
    }
    for (const row of listScopedActiveStmt.all(ns, candidate.scope, candidate.scopeID, candidate.kind) as any[]) {
      const rec = rowToRecord(row);
      if (!byId.has(rec.id)) byId.set(rec.id, rec);
    }
    return [...byId.values()];
  };

  const planBudgetForAdmission = (
    ns: string,
    neededBytes: number,
    replacedRecordID: string | undefined,
    now: number,
    incoming?: IncomingRetentionHint,
  ): { canReserve: boolean; victims: readonly string[] } => {
    const curActiveBytes = Number((sumActiveBytesStmt.get(ns) as any)?.total ?? 0);
    let replacedBytes = 0;
    if (replacedRecordID) {
      const repRow = getByIdStmt.get(ns, replacedRecordID) as any;
      if (repRow && repRow.status === 'ACTIVE') replacedBytes = Number(repRow.logical_bytes ?? 0);
    }
    const projected = Math.max(0, curActiveBytes - replacedBytes) + neededBytes;
    if (projected <= options.activeBudgetBytes) {
      return { canReserve: true, victims: [] };
    }
    const deficit = projected - options.activeBudgetBytes;
    // Evict ONLY other ACTIVE rows (excluding the target being superseded) so active bytes genuinely drop.
    const activeOthers = (listNamespaceActiveStmt.all(ns) as any[])
      .map(rowToRecord)
      .filter((r) => r.id !== replacedRecordID);
    const plan = selectEvictionVictims(activeOthers, deficit, now, options, incoming);
    return { canReserve: plan.sufficient, victims: plan.sufficient ? plan.victims : [] };
  };

  const runMaintenanceInternal = (namespace: string, now: number): { expiredRecords: number; expiredCandidates: number } => {
    const candRes = expireOldCandidatesStmt.run(namespace, now);
    pruneOldNoCandidateReceiptsStmt.run(now - NO_CANDIDATE_RECEIPT_RETENTION_DAYS * DAY_MS, MAINTENANCE_SLICE * 8);
    pruneOldReceiptsStmt.run(now - RECEIPT_RETENTION_DAYS * DAY_MS, MAINTENANCE_SLICE * 8);
    const receiptCount = Number((countReceiptsStmt.get(namespace) as any)?.c ?? 0);
    if (receiptCount > MAX_RECEIPTS_PER_NS) {
      pruneExcessReceiptsStmt.run(namespace, Math.min(MAINTENANCE_SLICE * 8, receiptCount - MAX_RECEIPTS_PER_NS));
    }
    let expiredRecords = 0;
    // Bounded slice 1: expire rows whose explicit valid_until has elapsed.
    for (const row of listExpiredByValidUntilSliceStmt.all(namespace, now, MAINTENANCE_SLICE) as Array<{ id?: string }>) {
      if (!row?.id) continue;
      expireMemoryStmt.run(namespace, String(row.id));
      expiredRecords += 1;
    }
    // Bounded slice 2: inspect oldest active rows for kind-based retention expiry.
    const oldestActive = (listOldestActiveSliceStmt.all(namespace, MAINTENANCE_SLICE) as any[]).map(rowToRecord);
    for (const r of oldestActive) {
      if (isRecordExpired(r, now, options)) {
        expireMemoryStmt.run(namespace, r.id);
        expiredRecords += 1;
      }
    }
    // Bounded slice 3: enforce historical (non-ACTIVE) logical byte quota so SUPERSEDED/EXPIRED rows stay bounded.
    let histBytes = Number((sumHistoricalBytesStmt.get(namespace) as any)?.total ?? 0);
    if (histBytes > historicalBudgetBytes) {
      const victims = listOldestHistoricalSliceStmt.all(namespace, MAINTENANCE_SLICE) as Array<{ id?: string; logical_bytes?: number }>;
      for (const v of victims) {
        if (histBytes <= historicalBudgetBytes) break;
        if (!v?.id) continue;
        deleteMemoryStmt.run(namespace, String(v.id));
        histBytes = Math.max(0, histBytes - Number(v.logical_bytes ?? 0));
      }
    }
    return { expiredRecords, expiredCandidates: Number(candRes.changes ?? 0) };
  };

  const getCursorSeqStmt = db.prepare(
    `SELECT last_sequence FROM tame_cursor WHERE namespace = ? AND session_id = ? AND stream_kind = ?`,
  );
  const isSequenceNewer = (nextSeq: string | undefined, prevSeq: string | null | undefined): boolean => {
    if (nextSeq === undefined || nextSeq === null || !nextSeq.trim()) return false;
    if (!prevSeq) return true;
    const isNum = (s: string) => /^\d+$/.test(s);
    if (isNum(nextSeq) && isNum(prevSeq)) {
      try { return BigInt(nextSeq) > BigInt(prevSeq); } catch { /* fallback */ }
    }
    return nextSeq > prevSeq;
  };
  const advanceCursorMonotonic = (
    ns: string,
    sessionID: string,
    streamKind: string,
    sequence: string | undefined,
    eventID: string | undefined,
    now: number,
  ): void => {
    if (sequence === undefined && !eventID) return;
    const existing = getCursorSeqStmt.get(ns, sessionID, streamKind) as any;
    const prevSeq = existing?.last_sequence !== null && existing?.last_sequence !== undefined ? String(existing.last_sequence) : null;
    if (sequence !== undefined) {
      if (!isSequenceNewer(sequence, prevSeq)) {
        // Out-of-order older sequence: never regress the stored cursor!
        return;
      }
      upsertCursorStmt.run(ns, sessionID, streamKind, sequence, eventID ?? null, now);
    } else if (prevSeq === null && eventID) {
      upsertCursorStmt.run(ns, sessionID, streamKind, null, eventID, now);
    }
  };

  const normalizeCandidateInput = (
    rawCandidate: ExtractedCandidate,
  ): { candidate: ExtractedCandidate; normalizedKey: string | undefined } => {
    const normalizedKey = normalizeTypedKey(rawCandidate.key);
    const candidate: ExtractedCandidate = normalizedKey !== rawCandidate.key
      ? { ...rawCandidate, ...(normalizedKey ? { key: normalizedKey } : { key: undefined }) }
      : rawCandidate;
    return { candidate, normalizedKey };
  };

  /** Tombstone/receipt short-circuit shared by transactional and observe-mode ingestion. */
  const candidateShortCircuit = (candidate: ExtractedCandidate, ns: string): TameIngestResult | null => {
    if (checkTombstoneStmt.get(ns, candidate.sourceIdentity)) {
      return {
        decision: { action: 'REJECT', score: 0, reasonCodes: ['TOMBSTONED_SOURCE_REJECTED'], policyVersion: TAME_POLICY_VERSION },
        duplicateReceipt: true,
        evictedCount: 0,
      };
    }
    const existingReceipt = checkReceiptStmt.get(ns, candidate.sourceIdentity, TAME_POLICY_VERSION) as any;
    if (existingReceipt) {
      return {
        decision: {
          action: existingReceipt.action,
          score: 0,
          ...(existingReceipt.record_id ? { targetRecordID: String(existingReceipt.record_id) } : {}),
          reasonCodes: ['DUPLICATE_RECEIPT_NOOP'],
          policyVersion: TAME_POLICY_VERSION,
        },
        ...(existingReceipt.record_id ? { recordID: String(existingReceipt.record_id) } : {}),
        duplicateReceipt: true,
        evictedCount: 0,
      };
    }
    return null;
  };

  /** Classify the candidate, then plan and apply active-budget eviction before the admission decision is final. */
  const resolveBudgetedDecision = (
    candidate: ExtractedCandidate,
    ns: string,
    normalizedKey: string | undefined,
    ingestOpts: TameIngestOptions,
    now: number,
  ): { decision: ReturnType<typeof decideAdmission>; evictedCount: number } => {
    const comp = loadComparisonSet(candidate, normalizedKey);
    const rel = classifyCandidateRelation(candidate, comp, { disableNearDedup: ingestOpts.disableNearDedup });
    let decision = decideAdmission(
      candidate,
      {
        expectedNamespace: ns,
        exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
        relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
        relationTargetID: rel.targetID,
        canReserveBudget: true,
        maxRecordBytes: options.recordTargetBytes,
      },
      options,
    );

    let evictedCount = 0;
    const neededBytes = estimateRecordLogicalBytes(candidate);
    if (decision.action === 'ACCEPT_ACTIVE' || decision.action === 'SUPERSEDE_TYPED') {
      const incomingHint: IncomingRetentionHint = {
        score: decision.score,
        evidenceLevel: candidate.evidenceLevel,
        protected:
          candidate.authority === 'HOST_POLICY' ||
          (candidate.kind === 'CONSTRAINT' && candidate.authority === 'USER_EXPLICIT'),
      };
      const budget = planBudgetForAdmission(
        ns,
        neededBytes,
        decision.action === 'SUPERSEDE_TYPED' ? decision.targetRecordID : undefined,
        now,
        incomingHint,
      );
      if (!budget.canReserve) {
        decision = decideAdmission(
          candidate,
          {
            expectedNamespace: ns,
            exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
            relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
            relationTargetID: rel.targetID,
            canReserveBudget: false,
            maxRecordBytes: options.recordTargetBytes,
          },
          options,
        );
      } else {
        for (const vid of budget.victims) {
          deleteMemoryStmt.run(ns, vid);
          evictedCount += 1;
        }
      }
    }
    return { decision, evictedCount };
  };

  const holdCandidate = (
    candidate: ExtractedCandidate,
    ns: string,
    decision: ReturnType<typeof decideAdmission>,
    now: number,
  ): void => {
    const candBytes = Buffer.byteLength(candidate.text, 'utf8') + 128;
    if (!enforceCandidateBudget(ns, candBytes)) return;
    upsertCandidateStmt.run(
      ns,
      candidate.sourceIdentity,
      candidate.sessionID,
      candidate.kind,
      decision.score,
      candidate.text.slice(0, 512),
      JSON.stringify(decision.reasonCodes),
      now + options.candidateTtlHours * 3_600_000,
      candBytes,
      now,
    );
  };

  /** Persist the decided action (insert/link/conflict/hold) and return the touched record id when any. */
  const applyDecisionSideEffects = (
    candidate: ExtractedCandidate,
    ns: string,
    normalizedKey: string | undefined,
    decision: ReturnType<typeof decideAdmission>,
    now: number,
  ): string | undefined => {
    let recordID: string | undefined;

    if (decision.action === 'ACCEPT_ACTIVE' || decision.action === 'SUPERSEDE_TYPED') {
      if (decision.action === 'SUPERSEDE_TYPED' && decision.targetRecordID) {
        supersedeStmt.run(now, ns, decision.targetRecordID);
      }
      recordID = makeRecordId();
      const hash = computeContentHash(candidate);
      const msgIds = [...new Set(candidate.evidenceRefs.map((r) => r.messageID).filter((x): x is string => Boolean(x)))];
      const validUntil = candidate.validUntil ?? defaultValidUntil(candidate.kind, now, options);
      const condFp = conditionFingerprint(candidate.conditions, candidate.kind);
      const neededBytes = estimateRecordLogicalBytes(candidate);
      insertMemoryStmt.run(
        ns,
        recordID,
        candidate.projectID,
        candidate.sessionID,
        candidate.scope,
        candidate.scopeID,
        candidate.kind,
        normalizedKey ?? null,
        condFp,
        candidate.value ?? null,
        candidate.text,
        candidate.polarity,
        JSON.stringify(candidate.conditions),
        JSON.stringify(msgIds),
        candidate.sourceRole,
        candidate.authority,
        candidate.evidenceLevel,
        'ACTIVE',
        0,
        decision.score,
        now,
        now,
        candidate.observedAt,
        Math.min(candidate.sourceTime ?? candidate.observedAt, now),
        validUntil,
        candidate.sourceRevision ?? null,
        decision.action === 'SUPERSEDE_TYPED' ? (decision.targetRecordID ?? null) : null,
        hash,
        decision.policyVersion,
        JSON.stringify(decision.reasonCodes),
        neededBytes,
      );
      attachEvidence(ns, recordID, candidate.sourceIdentity, candidate.evidenceRefs, now);
      if (decision.action === 'SUPERSEDE_TYPED' && decision.targetRecordID) {
        insertRelationBounded(ns, recordID, decision.targetRecordID, 'SUPERSEDES', now);
      }
      if (candidate.kind === 'VERIFICATION' && normalizedKey) {
        const matchingFailures = findActiveFailuresByKeyStmt.all(
          ns,
          candidate.scope,
          candidate.scopeID,
          normalizedKey,
        ) as Array<{ id?: string }>;
        for (const fRow of matchingFailures) {
          if (!fRow?.id) continue;
          supersedeStmt.run(now, ns, String(fRow.id));
          insertRelationBounded(ns, recordID, String(fRow.id), 'RESOLVES', now);
        }
      }
    } else if (decision.action === 'LINK_DUPLICATE' && decision.targetRecordID) {
      recordID = decision.targetRecordID;
      attachEvidence(ns, recordID, candidate.sourceIdentity, candidate.evidenceRefs, now);
    } else if (decision.action === 'MARK_CONFLICT' && decision.targetRecordID) {
      recordID = decision.targetRecordID;
      markConflictStmt.run(ns, recordID);
      holdCandidate(candidate, ns, decision, now);
    } else if (decision.action === 'HOLD_CANDIDATE') {
      holdCandidate(candidate, ns, decision, now);
    }

    return recordID;
  };

  const applyCandidateInTx = (
    rawCandidate: ExtractedCandidate,
    ns: string,
    ingestOpts: TameIngestOptions,
    now: number,
  ): TameIngestResult => {
    const { candidate, normalizedKey } = normalizeCandidateInput(rawCandidate);

    const shortCircuit = candidateShortCircuit(candidate, ns);
    if (shortCircuit) return shortCircuit;

    const { decision, evictedCount } = resolveBudgetedDecision(candidate, ns, normalizedKey, ingestOpts, now);
    const recordID = applyDecisionSideEffects(candidate, ns, normalizedKey, decision, now);

    if (decision.action !== 'DEFER_BUDGET') {
      insertReceiptStmt.run(ns, candidate.sourceIdentity, TAME_POLICY_VERSION, decision.action, recordID ?? null, now);
    }
    return { decision, ...(recordID ? { recordID } : {}), duplicateReceipt: false, evictedCount };
  };

  /** Observe-mode parity: tombstones, receipts, and simulated active-budget admission without any write. */
  const observeCandidateDryRun = (
    candidate: ExtractedCandidate,
    normalizedKey: string | undefined,
    ns: string,
    ingestOpts: TameIngestOptions,
    now: number,
  ): TameIngestResult => {
    const shortCircuit = candidateShortCircuit(candidate, ns);
    if (shortCircuit) return shortCircuit;
    const comp = loadComparisonSet(candidate, normalizedKey);
    const rel = classifyCandidateRelation(candidate, comp, { disableNearDedup: ingestOpts.disableNearDedup });
    const neededBytes = estimateRecordLogicalBytes(candidate);
    const prelim = decideAdmission(
      candidate,
      {
        expectedNamespace: ns,
        exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
        relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
        relationTargetID: rel.targetID,
        canReserveBudget: true,
        maxRecordBytes: options.recordTargetBytes,
      },
      options,
    );
    if (prelim.action === 'ACCEPT_ACTIVE' || prelim.action === 'SUPERSEDE_TYPED') {
      const budget = planBudgetForAdmission(
        ns,
        neededBytes,
        prelim.action === 'SUPERSEDE_TYPED' ? prelim.targetRecordID : undefined,
        now,
      );
      if (!budget.canReserve) {
        const deferred = decideAdmission(
          candidate,
          {
            expectedNamespace: ns,
            exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
            relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
            relationTargetID: rel.targetID,
            canReserveBudget: false,
            maxRecordBytes: options.recordTargetBytes,
          },
          options,
        );
        return { decision: deferred, duplicateReceipt: false, evictedCount: 0 };
      }
    }
    return { decision: prelim, duplicateReceipt: false, evictedCount: 0 };
  };

  return {
    /**
     * Atomic envelope-level ingestion (T08): all candidates, event-level receipt (including NO_CANDIDATE),
     * and monotonic BigInt cursor advance execute in ONE BEGIN IMMEDIATE transaction.
     * Any DB exception or DEFER_BUDGET rolls back the entire envelope without advancing the cursor.
     */
    ingestEnvelope(input: {
      namespace?: string;
      sessionID: string;
      eventKey: string;
      eventID?: string;
      sequence?: string;
      streamKind?: string;
      candidates: readonly ExtractedCandidate[];
      now?: number;
      dryRun?: boolean;
      disableNearDedup?: boolean;
    }): {
      status: 'committed' | 'deferred' | 'duplicate' | 'closed';
      committed: boolean;
      results: TameIngestResult[];
      duplicateReceipt: boolean;
      deferred: boolean;
      evictedCount: number;
    } {
      if (closed) {
        return { status: 'closed', committed: false, results: [], duplicateReceipt: false, deferred: false, evictedCount: 0 };
      }
      const ns = trustedNamespace ?? input.namespace ?? '';
      const now = input.now ?? Date.now();
      const streamKind = input.streamKind ?? 'events';
      const eventReceiptKey = `env:${input.eventKey}`;

      if (input.dryRun === true) {
        if (checkReceiptStmt.get(ns, eventReceiptKey, TAME_POLICY_VERSION)) {
          return { status: 'duplicate', committed: false, results: [], duplicateReceipt: true, deferred: false, evictedCount: 0 };
        }
        const results = input.candidates.map((c) =>
          this.ingestCandidate(c, { now, dryRun: true, disableNearDedup: input.disableNearDedup }),
        );
        const deferred = results.some((r) => r.decision.action === 'DEFER_BUDGET');
        return { status: deferred ? 'deferred' : 'committed', committed: false, results, duplicateReceipt: false, deferred, evictedCount: 0 };
      }

      db.exec('BEGIN IMMEDIATE');
      try {
        if (checkReceiptStmt.get(ns, eventReceiptKey, TAME_POLICY_VERSION)) {
          db.exec('COMMIT');
          return { status: 'duplicate', committed: false, results: [], duplicateReceipt: true, deferred: false, evictedCount: 0 };
        }
        const results: TameIngestResult[] = [];
        let totalEvicted = 0;
        for (const cand of input.candidates) {
          const r = applyCandidateInTx(cand, ns, { now, disableNearDedup: input.disableNearDedup }, now);
          if (r.decision.action === 'DEFER_BUDGET') {
            db.exec('ROLLBACK');
            return { status: 'deferred', committed: false, results: [...results, r], duplicateReceipt: false, deferred: true, evictedCount: 0 };
          }
          results.push(r);
          totalEvicted += r.evictedCount;
        }
        const envAction = input.candidates.length === 0 ? 'NO_CANDIDATE' : 'ENVELOPE_COMMITTED';
        insertReceiptStmt.run(ns, eventReceiptKey, TAME_POLICY_VERSION, envAction, null, now);
        advanceCursorMonotonic(ns, input.sessionID, streamKind, input.sequence, input.eventID, now);
        ingestCounter += Math.max(1, input.candidates.length);
        if (ingestCounter % MAINTENANCE_INTERVAL_INGESTS === 0) {
          runMaintenanceInternal(ns, now);
        }
        db.exec('COMMIT');
        return { status: 'committed', committed: true, results, duplicateReceipt: false, deferred: false, evictedCount: totalEvicted };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    ingestCandidate(rawCandidate: ExtractedCandidate, ingestOpts: TameIngestOptions = {}): TameIngestResult {
      if (closed) {
        return {
          decision: { action: 'REJECT', score: 0, reasonCodes: ['STORE_CLOSED'], policyVersion: TAME_POLICY_VERSION },
          duplicateReceipt: false,
          evictedCount: 0,
        };
      }
      const { candidate, normalizedKey } = normalizeCandidateInput(rawCandidate);
      const now = ingestOpts.now ?? candidate.observedAt ?? Date.now();
      const expectedNs = trustedNamespace ?? (ingestOpts as any).expectedNamespace ?? candidate.namespace;
      const ns = expectedNs;
      const streamKind = ingestOpts.streamKind ?? 'events';

      if (ingestOpts.dryRun === true) {
        return observeCandidateDryRun(candidate, normalizedKey, ns, ingestOpts, now);
      }

      db.exec('BEGIN IMMEDIATE');
      try {
        const res = applyCandidateInTx(candidate, ns, ingestOpts, now);
        if (
          !res.duplicateReceipt &&
          res.decision.action !== 'DEFER_BUDGET' &&
          (ingestOpts.sequence !== undefined || candidate.evidenceRefs[0]?.eventID)
        ) {
          advanceCursorMonotonic(
            ns,
            candidate.sessionID,
            streamKind,
            ingestOpts.sequence,
            candidate.evidenceRefs[0]?.eventID,
            now,
          );
        }
        ingestCounter += 1;
        if (ingestCounter % MAINTENANCE_INTERVAL_INGESTS === 0) {
          runMaintenanceInternal(ns, now);
        }
        db.exec('COMMIT');
        return res;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    getById: queries.getById,
    getEvidence: queries.getEvidence,
    searchFts: queries.searchFts,
    listRecent: queries.listRecent,
    recordAccess: queries.recordAccess,
    recordAccessBatch: queries.recordAccessBatch,
    getCursor: queries.getCursor,

    hardDeleteRecord(namespace: string, id: string, now: number = Date.now()): boolean {
      if (closed) return false;
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = getByIdStmt.get(namespace, id) as any;
        if (!existing) {
          db.exec('COMMIT');
          return false;
        }
        const evRows = getSourceIdsForMemoryStmt.all(namespace, id) as any[];
        for (const r of evRows) {
          const baseSrc = String(r.source_identity).replace(/#\d+$/, '');
          insertTombstoneStmt.run(namespace, baseSrc, 'hard-delete', now);
          deleteReceiptStmt.run(namespace, baseSrc);
        }
        deleteMemoryStmt.run(namespace, id);
        db.exec('COMMIT');
        return true;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    onSessionDeleted(namespace: string, sessionID: string): void {
      if (closed) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        deleteSessionAndTaskScopedStmt.run(namespace, sessionID, `task:${sessionID}`);
        // Mark session evidence unavailable (preserving source_identity for future hardDeleteRecord tombstones!).
        markSessionEvidenceUnavailableStmt.run(namespace, sessionID);
        markOrphanedSourceUnavailableStmt.run(namespace, sessionID, namespace, sessionID);
        deleteSessionCandidatesStmt.run(namespace, sessionID);
        deleteSessionCursorStmt.run(namespace, sessionID);
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    /**
     * K02: Atomic cross-namespace session move-out lifecycle.
     * Removes session/task-scoped records from the old namespace WITHOUT inserting privacy tombstones,
     * marks moved-session evidence unavailable, re-evaluates multi-evidence project records, and clears volatile cursor/candidates.
     */
    onSessionMovedOut(namespace: string, sessionID: string): void {
      if (closed) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        deleteSessionAndTaskScopedStmt.run(namespace, sessionID, `task:${sessionID}`);
        markSessionEvidenceUnavailableStmt.run(namespace, sessionID);
        markOrphanedSourceUnavailableStmt.run(namespace, sessionID, namespace, sessionID);
        deleteSessionCandidatesStmt.run(namespace, sessionID);
        deleteSessionCursorStmt.run(namespace, sessionID);
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    onSessionReverted(namespace: string, sessionID: string, revertToMessageID?: string, _now: number = Date.now()): void {
      if (closed) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        const anchorRow = revertToMessageID
          ? (findRevertAnchorTimeStmt.get(namespace, sessionID, revertToMessageID) as any)
          : null;
        const anchorAt = anchorRow && anchorRow.anchor_at !== null && anchorRow.anchor_at !== undefined
          ? Number(anchorRow.anchor_at)
          : null;
        if (anchorAt !== null && Number.isFinite(anchorAt)) {
          quarantineAfterRevertStmt.run(namespace, namespace, sessionID, anchorAt, sessionID, anchorAt);
          deleteEvidenceAfterRevertStmt.run(namespace, sessionID, anchorAt);
        } else {
          // Unknown revert boundary: fail-closed by quarantining session/task records and flagging session-only project records.
          quarantineSessionScopedStmt.run(namespace, sessionID, `task:${sessionID}`);
          markSessionEvidenceUnavailableStmt.run(namespace, sessionID);
          markOrphanedSourceUnavailableStmt.run(namespace, sessionID, namespace, sessionID);
        }
        deleteSessionCandidatesStmt.run(namespace, sessionID);
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    runMaintenance(namespace: string, now: number = Date.now()): { expiredRecords: number; expiredCandidates: number } {
      if (closed) return { expiredRecords: 0, expiredCandidates: 0 };
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = runMaintenanceInternal(namespace, now);
        db.exec('COMMIT');
        return res;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    close(): void {
      closed = true;
    },

    stats: queries.stats,
  };
}

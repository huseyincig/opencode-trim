import { redactSecrets } from "../redact.js";
import { TAME_POLICY_VERSION, } from "./types.js";
import { decideAdmission } from "./admission.js";
import { classifyCandidateRelation, computeContentHash, normalizeTypedKey } from "./dedupe.js";
import { estimateRecordLogicalBytes, isRecordExpired, selectEvictionVictims } from "./lifecycle.js";
import { DAY_MS, compileSafeFtsQuery, defaultValidUntil, initTameSchema, makeRecordId, rowToRecord, } from "./schema.js";
import { createTameQueries } from "./store-queries.js";
export { compileSafeFtsQuery };
const RECEIPT_RETENTION_DAYS = 90;
const MAINTENANCE_INTERVAL_INGESTS = 50;
export function openTameStore(db, options) {
    initTameSchema(db);
    let closed = false;
    let ingestCounter = 0;
    const queries = createTameQueries(db, () => closed);
    const checkReceiptStmt = db.prepare(`SELECT action, record_id FROM tame_receipts WHERE namespace = ? AND source_identity = ? AND policy_epoch = ?`);
    const checkTombstoneStmt = db.prepare(`SELECT 1 AS hit FROM tame_tombstone WHERE namespace = ? AND source_identity = ?`);
    const insertReceiptStmt = db.prepare(`INSERT OR IGNORE INTO tame_receipts(namespace, source_identity, policy_epoch, action, record_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
    const deleteReceiptStmt = db.prepare(`DELETE FROM tame_receipts WHERE namespace = ? AND source_identity = ?`);
    const pruneOldReceiptsStmt = db.prepare(`DELETE FROM tame_receipts WHERE namespace = ? AND created_at < ?`);
    const upsertCursorStmt = db.prepare(`
    INSERT INTO tame_cursor(namespace, session_id, stream_kind, last_sequence, last_event_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(namespace, session_id, stream_kind) DO UPDATE SET
      last_sequence = COALESCE(excluded.last_sequence, tame_cursor.last_sequence),
      last_event_id = COALESCE(excluded.last_event_id, tame_cursor.last_event_id),
      updated_at = excluded.updated_at
  `);
    // Direct indexed L1 & L2 lookups eliminate LIMIT-64 blind spots & UNIQUE collisions.
    const findActiveByHashStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND scope_kind = ? AND scope_id = ? AND kind = ? AND content_hash = ? AND status = 'ACTIVE' LIMIT 4`);
    const findActiveByTypedKeyStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND scope_kind = ? AND scope_id = ? AND kind = ? AND typed_key = ? AND status = 'ACTIVE' LIMIT 2`);
    const listScopedActiveStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND scope_kind = ? AND scope_id = ? AND kind = ? AND status = 'ACTIVE' ORDER BY updated_at DESC LIMIT 64`);
    const listNamespaceActiveStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND status = 'ACTIVE' ORDER BY updated_at ASC`);
    const sumActiveBytesStmt = db.prepare(`SELECT COALESCE(SUM(logical_bytes), 0) AS total FROM tame_memory WHERE namespace = ? AND status = 'ACTIVE'`);
    const insertMemoryStmt = db.prepare(`
    INSERT INTO tame_memory(
      namespace, id, project_id, session_id, scope_kind, scope_id, kind, typed_key, safe_value,
      text, polarity, conditions_json, source_message_ids_json, source_role, authority, evidence_level,
      status, pinned, score, created_at, updated_at, observed_at, valid_from, valid_until,
      source_revision, supersedes_id, content_hash, policy_version, reason_codes_json,
      access_count, last_accessed_at, source_unavailable, has_conflict, logical_bytes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, 0, ?)
  `);
    const supersedeStmt = db.prepare(`UPDATE tame_memory SET status = 'SUPERSEDED', updated_at = ? WHERE namespace = ? AND id = ?`);
    // Do NOT bump updated_at when flagging conflict or source_unavailable (preserves original retention clock).
    const markConflictStmt = db.prepare(`UPDATE tame_memory SET has_conflict = 1 WHERE namespace = ? AND id = ?`);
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
    const candidateBytesStmt = db.prepare(`SELECT COALESCE(SUM(logical_bytes), 0) AS total FROM tame_candidate WHERE namespace = ?`);
    const evictOldestCandidateStmt = db.prepare(`
    DELETE FROM tame_candidate WHERE rowid IN (
      SELECT rowid FROM tame_candidate WHERE namespace = ? ORDER BY expires_at ASC, created_at ASC LIMIT 8
    )
  `);
    const deleteMemoryStmt = db.prepare(`DELETE FROM tame_memory WHERE namespace = ? AND id = ?`);
    const getByIdStmt = db.prepare(`SELECT * FROM tame_memory WHERE namespace = ? AND id = ?`);
    const getSourceIdsForMemoryStmt = db.prepare(`SELECT source_identity FROM tame_evidence WHERE namespace = ? AND memory_id = ?`);
    const insertTombstoneStmt = db.prepare(`INSERT OR IGNORE INTO tame_tombstone(namespace, source_identity, reason, created_at) VALUES (?, ?, ?, ?)`);
    const deleteSessionAndTaskScopedStmt = db.prepare(`DELETE FROM tame_memory WHERE namespace = ? AND ((scope_kind = 'session' AND scope_id = ?) OR (scope_kind = 'task' AND scope_id = ?))`);
    const markSessionSourceUnavailableStmt = db.prepare(`UPDATE tame_memory SET source_unavailable = 1 WHERE namespace = ? AND session_id = ?`);
    const deleteSessionCandidatesStmt = db.prepare(`DELETE FROM tame_candidate WHERE namespace = ? AND session_id = ?`);
    const deleteSessionCursorStmt = db.prepare(`DELETE FROM tame_cursor WHERE namespace = ? AND session_id = ?`);
    const expireOldCandidatesStmt = db.prepare(`DELETE FROM tame_candidate WHERE namespace = ? AND expires_at <= ?`);
    const expireMemoryStmt = db.prepare(`UPDATE tame_memory SET status = 'EXPIRED' WHERE namespace = ? AND id = ?`);
    const attachEvidence = (namespace, memoryID, sourceIdentity, refs, now) => {
        const list = refs.length > 0 ? refs.slice(0, 8) : [{ namespace, sessionID: 'unknown' }];
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            const safeExcerpt = r.safeExcerpt ? redactSecrets(r.safeExcerpt).slice(0, 240) : null;
            insertEvidenceStmt.run(namespace, memoryID, `${sourceIdentity}#${i}`, r.sessionID, r.messageID ?? null, r.partOrdinal ?? null, r.eventID ?? null, r.callID ?? null, r.path ?? null, r.lineStart ?? null, r.lineEnd ?? null, r.sourceRevision ?? null, safeExcerpt, now);
        }
    };
    const enforceCandidateBudget = (ns, addingBytes) => {
        let guard = 0;
        while (guard++ < 32) {
            const cur = Number(candidateBytesStmt.get(ns)?.total ?? 0);
            if (cur + addingBytes <= options.candidateBudgetBytes)
                break;
            const res = evictOldestCandidateStmt.run(ns);
            if (!res.changes)
                break;
        }
    };
    const loadComparisonSet = (candidate, normalizedKey) => {
        const ns = candidate.namespace;
        const byId = new Map();
        const candHash = computeContentHash({ ...candidate, key: normalizedKey });
        for (const row of findActiveByHashStmt.all(ns, candidate.scope, candidate.scopeID, candidate.kind, candHash)) {
            const rec = rowToRecord(row);
            byId.set(rec.id, rec);
        }
        if (normalizedKey) {
            for (const row of findActiveByTypedKeyStmt.all(ns, candidate.scope, candidate.scopeID, candidate.kind, normalizedKey)) {
                const rec = rowToRecord(row);
                byId.set(rec.id, rec);
            }
        }
        for (const row of listScopedActiveStmt.all(ns, candidate.scope, candidate.scopeID, candidate.kind)) {
            const rec = rowToRecord(row);
            if (!byId.has(rec.id))
                byId.set(rec.id, rec);
        }
        return [...byId.values()];
    };
    const planBudgetForAdmission = (ns, neededBytes, replacedRecordID, now) => {
        const curActiveBytes = Number(sumActiveBytesStmt.get(ns)?.total ?? 0);
        let replacedBytes = 0;
        if (replacedRecordID) {
            const repRow = getByIdStmt.get(ns, replacedRecordID);
            if (repRow && repRow.status === 'ACTIVE')
                replacedBytes = Number(repRow.logical_bytes ?? 0);
        }
        const projected = Math.max(0, curActiveBytes - replacedBytes) + neededBytes;
        if (projected <= options.activeBudgetBytes) {
            return { canReserve: true, victims: [] };
        }
        const deficit = projected - options.activeBudgetBytes;
        // Evict ONLY other ACTIVE rows (excluding the target being superseded) so active bytes genuinely drop.
        const activeOthers = listNamespaceActiveStmt.all(ns)
            .map(rowToRecord)
            .filter((r) => r.id !== replacedRecordID);
        const plan = selectEvictionVictims(activeOthers, deficit, now, options);
        return { canReserve: plan.sufficient, victims: plan.sufficient ? plan.victims : [] };
    };
    const runMaintenanceInternal = (namespace, now) => {
        const candRes = expireOldCandidatesStmt.run(namespace, now);
        pruneOldReceiptsStmt.run(namespace, now - RECEIPT_RETENTION_DAYS * DAY_MS);
        const activeRecs = listNamespaceActiveStmt.all(namespace).map(rowToRecord);
        let expiredRecords = 0;
        for (const r of activeRecs) {
            if (isRecordExpired(r, now, options)) {
                expireMemoryStmt.run(namespace, r.id);
                expiredRecords += 1;
            }
        }
        return { expiredRecords, expiredCandidates: Number(candRes.changes ?? 0) };
    };
    return {
        ingestCandidate(rawCandidate, ingestOpts = {}) {
            if (closed) {
                return {
                    decision: { action: 'REJECT', score: 0, reasonCodes: ['STORE_CLOSED'], policyVersion: TAME_POLICY_VERSION },
                    duplicateReceipt: false,
                    evictedCount: 0,
                };
            }
            const normalizedKey = normalizeTypedKey(rawCandidate.key);
            const candidate = normalizedKey !== rawCandidate.key
                ? { ...rawCandidate, ...(normalizedKey ? { key: normalizedKey } : { key: undefined }) }
                : rawCandidate;
            const now = ingestOpts.now ?? candidate.observedAt ?? Date.now();
            const ns = candidate.namespace;
            const streamKind = ingestOpts.streamKind ?? 'events';
            if (ingestOpts.dryRun === true) {
                // Observe-mode parity: check tombstones, receipts, AND simulated active eviction!
                if (checkTombstoneStmt.get(ns, candidate.sourceIdentity)) {
                    return {
                        decision: { action: 'REJECT', score: 0, reasonCodes: ['TOMBSTONED_SOURCE_REJECTED'], policyVersion: TAME_POLICY_VERSION },
                        duplicateReceipt: true,
                        evictedCount: 0,
                    };
                }
                const existingReceipt = checkReceiptStmt.get(ns, candidate.sourceIdentity, TAME_POLICY_VERSION);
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
                const comp = loadComparisonSet(candidate, normalizedKey);
                const rel = classifyCandidateRelation(candidate, comp, { disableNearDedup: ingestOpts.disableNearDedup });
                const neededBytes = estimateRecordLogicalBytes(candidate);
                const prelim = decideAdmission(candidate, {
                    expectedNamespace: ns,
                    exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
                    relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
                    relationTargetID: rel.targetID,
                    canReserveBudget: true,
                    maxRecordBytes: options.recordTargetBytes,
                }, options);
                if (prelim.action === 'ACCEPT_ACTIVE' || prelim.action === 'SUPERSEDE_TYPED') {
                    const budget = planBudgetForAdmission(ns, neededBytes, prelim.action === 'SUPERSEDE_TYPED' ? prelim.targetRecordID : undefined, now);
                    if (!budget.canReserve) {
                        const deferred = decideAdmission(candidate, {
                            expectedNamespace: ns,
                            exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
                            relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
                            relationTargetID: rel.targetID,
                            canReserveBudget: false,
                            maxRecordBytes: options.recordTargetBytes,
                        }, options);
                        return { decision: deferred, duplicateReceipt: false, evictedCount: 0 };
                    }
                }
                return { decision: prelim, duplicateReceipt: false, evictedCount: 0 };
            }
            db.exec('BEGIN IMMEDIATE');
            try {
                // 1. Tombstone check runs BEFORE receipt check so hard-deleted sources are always rejected cleanly.
                if (checkTombstoneStmt.get(ns, candidate.sourceIdentity)) {
                    db.exec('COMMIT');
                    return {
                        decision: { action: 'REJECT', score: 0, reasonCodes: ['TOMBSTONED_SOURCE_REJECTED'], policyVersion: TAME_POLICY_VERSION },
                        duplicateReceipt: true,
                        evictedCount: 0,
                    };
                }
                const existingReceipt = checkReceiptStmt.get(ns, candidate.sourceIdentity, TAME_POLICY_VERSION);
                if (existingReceipt) {
                    db.exec('COMMIT');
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
                // 2. Classify against indexed L1/L2 + bounded L3 set and decide admission BEFORE any eviction!
                const comp = loadComparisonSet(candidate, normalizedKey);
                const rel = classifyCandidateRelation(candidate, comp, { disableNearDedup: ingestOpts.disableNearDedup });
                let decision = decideAdmission(candidate, {
                    expectedNamespace: ns,
                    exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
                    relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
                    relationTargetID: rel.targetID,
                    canReserveBudget: true,
                    maxRecordBytes: options.recordTargetBytes,
                }, options);
                // 3. Reserve active budget ONLY when the decision actually writes an ACTIVE record.
                let evictedCount = 0;
                const neededBytes = estimateRecordLogicalBytes(candidate);
                if (decision.action === 'ACCEPT_ACTIVE' || decision.action === 'SUPERSEDE_TYPED') {
                    const budget = planBudgetForAdmission(ns, neededBytes, decision.action === 'SUPERSEDE_TYPED' ? decision.targetRecordID : undefined, now);
                    if (!budget.canReserve) {
                        decision = decideAdmission(candidate, {
                            expectedNamespace: ns,
                            exactMatchID: rel.kind === 'exact-duplicate' ? rel.targetID : undefined,
                            relationKind: rel.kind === 'exact-duplicate' ? 'none' : rel.kind,
                            relationTargetID: rel.targetID,
                            canReserveBudget: false,
                            maxRecordBytes: options.recordTargetBytes,
                        }, options);
                    }
                    else {
                        for (const vid of budget.victims) {
                            deleteMemoryStmt.run(ns, vid);
                            evictedCount += 1;
                        }
                    }
                }
                let recordID;
                if (decision.action === 'ACCEPT_ACTIVE' || decision.action === 'SUPERSEDE_TYPED') {
                    if (decision.action === 'SUPERSEDE_TYPED' && decision.targetRecordID) {
                        supersedeStmt.run(now, ns, decision.targetRecordID);
                    }
                    recordID = makeRecordId();
                    const hash = computeContentHash(candidate);
                    const msgIds = [...new Set(candidate.evidenceRefs.map((r) => r.messageID).filter((x) => Boolean(x)))];
                    const validUntil = candidate.validUntil ?? defaultValidUntil(candidate.kind, now, options);
                    insertMemoryStmt.run(ns, recordID, candidate.projectID, candidate.sessionID, candidate.scope, candidate.scopeID, candidate.kind, normalizedKey ?? null, candidate.value ?? null, candidate.text, candidate.polarity, JSON.stringify(candidate.conditions), JSON.stringify(msgIds), candidate.sourceRole, candidate.authority, candidate.evidenceLevel, 'ACTIVE', 0, decision.score, now, now, candidate.observedAt, candidate.sourceTime ?? candidate.observedAt, validUntil, candidate.sourceRevision ?? null, decision.action === 'SUPERSEDE_TYPED' ? (decision.targetRecordID ?? null) : null, hash, decision.policyVersion, JSON.stringify(decision.reasonCodes), neededBytes);
                    attachEvidence(ns, recordID, candidate.sourceIdentity, candidate.evidenceRefs, now);
                    if (decision.action === 'SUPERSEDE_TYPED' && decision.targetRecordID) {
                        insertRelationStmt.run(ns, recordID, decision.targetRecordID, 'SUPERSEDES', now);
                    }
                }
                else if (decision.action === 'LINK_DUPLICATE' && decision.targetRecordID) {
                    recordID = decision.targetRecordID;
                    attachEvidence(ns, decision.targetRecordID, candidate.sourceIdentity, candidate.evidenceRefs, now);
                }
                else if (decision.action === 'MARK_CONFLICT') {
                    if (decision.targetRecordID) {
                        markConflictStmt.run(ns, decision.targetRecordID);
                    }
                    const candBytes = Buffer.byteLength(candidate.text, 'utf8') + 128;
                    enforceCandidateBudget(ns, candBytes);
                    const ttlMs = options.candidateTtlHours * 3_600_000;
                    upsertCandidateStmt.run(ns, candidate.sourceIdentity, candidate.sessionID, candidate.kind, decision.score, candidate.text.slice(0, options.recordTargetBytes), JSON.stringify(decision.reasonCodes), now + ttlMs, candBytes, now);
                }
                else if (decision.action === 'HOLD_CANDIDATE') {
                    const candBytes = Buffer.byteLength(candidate.text, 'utf8') + 128;
                    enforceCandidateBudget(ns, candBytes);
                    const ttlMs = options.candidateTtlHours * 3_600_000;
                    upsertCandidateStmt.run(ns, candidate.sourceIdentity, candidate.sessionID, candidate.kind, decision.score, candidate.text.slice(0, options.recordTargetBytes), JSON.stringify(decision.reasonCodes), now + ttlMs, candBytes, now);
                }
                // Do NOT seal a permanent receipt on DEFER_BUDGET so deferred protected constraints can retry later.
                if (decision.action !== 'DEFER_BUDGET') {
                    insertReceiptStmt.run(ns, candidate.sourceIdentity, TAME_POLICY_VERSION, decision.action, recordID ?? null, now);
                }
                if (ingestOpts.sequence !== undefined || candidate.evidenceRefs[0]?.eventID) {
                    upsertCursorStmt.run(ns, candidate.sessionID, streamKind, ingestOpts.sequence ?? null, candidate.evidenceRefs[0]?.eventID ?? null, now);
                }
                ingestCounter += 1;
                if (ingestCounter % MAINTENANCE_INTERVAL_INGESTS === 0) {
                    runMaintenanceInternal(ns, now);
                }
                db.exec('COMMIT');
                return { decision, ...(recordID ? { recordID } : {}), duplicateReceipt: false, evictedCount };
            }
            catch (err) {
                try {
                    db.exec('ROLLBACK');
                }
                catch { }
                throw err;
            }
        },
        getById: queries.getById,
        getEvidence: queries.getEvidence,
        searchFts: queries.searchFts,
        listRecent: queries.listRecent,
        recordAccess: queries.recordAccess,
        getCursor: queries.getCursor,
        hardDeleteRecord(namespace, id, now = Date.now()) {
            if (closed)
                return false;
            db.exec('BEGIN IMMEDIATE');
            try {
                const existing = getByIdStmt.get(namespace, id);
                if (!existing) {
                    db.exec('COMMIT');
                    return false;
                }
                const evRows = getSourceIdsForMemoryStmt.all(namespace, id);
                for (const r of evRows) {
                    const baseSrc = String(r.source_identity).replace(/#\d+$/, '');
                    insertTombstoneStmt.run(namespace, baseSrc, 'hard-delete', now);
                    deleteReceiptStmt.run(namespace, baseSrc);
                }
                deleteMemoryStmt.run(namespace, id);
                db.exec('COMMIT');
                return true;
            }
            catch (err) {
                try {
                    db.exec('ROLLBACK');
                }
                catch { }
                throw err;
            }
        },
        onSessionDeleted(namespace, sessionID) {
            if (closed)
                return;
            db.exec('BEGIN IMMEDIATE');
            try {
                deleteSessionAndTaskScopedStmt.run(namespace, sessionID, `task:${sessionID}`);
                markSessionSourceUnavailableStmt.run(namespace, sessionID);
                deleteSessionCandidatesStmt.run(namespace, sessionID);
                deleteSessionCursorStmt.run(namespace, sessionID);
                db.exec('COMMIT');
            }
            catch (err) {
                try {
                    db.exec('ROLLBACK');
                }
                catch { }
                throw err;
            }
        },
        runMaintenance(namespace, now = Date.now()) {
            if (closed)
                return { expiredRecords: 0, expiredCandidates: 0 };
            db.exec('BEGIN IMMEDIATE');
            try {
                const res = runMaintenanceInternal(namespace, now);
                db.exec('COMMIT');
                return res;
            }
            catch (err) {
                try {
                    db.exec('ROLLBACK');
                }
                catch { }
                throw err;
            }
        },
        close() {
            closed = true;
        },
        stats: queries.stats,
    };
}

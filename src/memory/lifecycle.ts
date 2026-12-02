/**
 * Bitemporal lifecycle transitions, retention expiry, victim retention scoring,
 * and protected-constraint-safe budget eviction.
 */
import type { EvidenceLevel, MemoryRecord, MemoryStatus, TameOptions } from './types.ts';

const DAY_MS = 86_400_000;

export type ExtendedStatus = MemoryStatus | 'CANDIDATE' | 'DELETED';

const ALLOWED_TRANSITIONS: Record<ExtendedStatus, ReadonlySet<ExtendedStatus>> = {
  CANDIDATE: new Set(['ACTIVE', 'QUARANTINED', 'EXPIRED', 'DELETED']),
  ACTIVE: new Set(['SUPERSEDED', 'QUARANTINED', 'EXPIRED', 'DELETED']),
  QUARANTINED: new Set(['ACTIVE', 'EXPIRED', 'DELETED']),
  SUPERSEDED: new Set(['EXPIRED', 'DELETED']),
  EXPIRED: new Set(['DELETED']),
  DELETED: new Set(),
};

export function canTransitionStatus(from: ExtendedStatus, to: ExtendedStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.has(to) === true;
}

export function estimateRecordLogicalBytes(record: Pick<MemoryRecord, 'text' | 'key' | 'value'>): number {
  return (
    Buffer.byteLength(record.text ?? '', 'utf8') +
    Buffer.byteLength(record.key ?? '', 'utf8') +
    Buffer.byteLength(record.value ?? '', 'utf8') +
    192
  );
}

export function isProtectedFromAutoEviction(record: MemoryRecord): boolean {
  if (record.pinned) return true;
  if (
    record.status === 'ACTIVE' &&
    record.kind === 'CONSTRAINT' &&
    record.authority === 'USER_EXPLICIT'
  ) {
    return true;
  }
  return false;
}

export function isRecordExpired(
  record: MemoryRecord,
  now: number,
  opts: Pick<TameOptions, 'observationRetentionDays' | 'lessonRetentionDays'>,
): boolean {
  if (record.status === 'EXPIRED') return true;
  if (typeof record.validUntil === 'number' && Number.isFinite(record.validUntil) && now >= record.validUntil) {
    return true;
  }
  const ageMs = Math.max(0, now - record.updatedAt);
  if (record.kind === 'OBSERVATION' || record.kind === 'WORKING_STATE') {
    return ageMs >= opts.observationRetentionDays * DAY_MS;
  }
  if (record.kind === 'LESSON' || record.kind === 'VERIFICATION' || record.kind === 'FAILURE' || record.kind === 'REFERENCE') {
    if (record.pinned) return false;
    return ageMs >= opts.lessonRetentionDays * DAY_MS;
  }
  // CONSTRAINT, DECISION, PREFERENCE, ARCHITECTURE remain valid while in scope unless validUntil passes.
  return false;
}

const EVIDENCE_NORM: Record<EvidenceLevel, number> = {
  DIRECT: 1.0,
  CORROBORATED: 0.85,
  REPORTED: 0.45,
  UNKNOWN: 0.1,
};

/**
 * Victim retention score (higher = keep longer):
 *   0.45 * admissionNorm + 0.20 * evidenceNorm + 0.15 * validityNorm + 0.10 * verifiedUseNorm + 0.10 * recencyNorm
 */
export function computeVictimRetentionScore(record: MemoryRecord, now: number): number {
  const admissionNorm = Math.max(0, Math.min(1, record.score / 100));
  const evidenceNorm = EVIDENCE_NORM[record.evidenceLevel] ?? 0.2;
  const validityNorm =
    record.status === 'ACTIVE'
      ? (record.validUntil !== undefined && record.validUntil <= now ? 0 : 1)
      : record.status === 'SUPERSEDED'
        ? 0.25
        : 0.1;
  // Saturating logarithmic access signal prevents artificial query-spam inflation.
  const verifiedUseNorm = Math.min(1, Math.log1p(Math.max(0, record.accessCount)) / Math.log1p(20));
  const ageDays = Math.max(0, (now - (record.lastAccessedAt ?? record.updatedAt)) / DAY_MS);
  const recencyNorm = 1 / (1 + ageDays / 30);

  return (
    0.45 * admissionNorm +
    0.20 * evidenceNorm +
    0.15 * validityNorm +
    0.10 * verifiedUseNorm +
    0.10 * recencyNorm
  );
}

export interface EvictionPlan {
  readonly victims: readonly string[];
  readonly reclaimedBytes: number;
  readonly sufficient: boolean;
}

export interface IncomingRetentionHint {
  readonly score: number;
  readonly evidenceLevel: EvidenceLevel;
  readonly protected?: boolean;
}

/**
 * Select records for budget reclamation in strict safety order:
 *   expired -> superseded -> low-value observations -> lowest retention score.
 * Never evicts pinned records or active USER_EXPLICIT constraints.
 * When `incoming` is supplied and unprotected, never evicts a non-expired active
 * incumbent whose retention score strictly exceeds the newcomer's retention score.
 */
export function selectEvictionVictims(
  records: readonly MemoryRecord[],
  neededBytes: number,
  now: number,
  opts: Pick<TameOptions, 'observationRetentionDays' | 'lessonRetentionDays'>,
  incoming?: IncomingRetentionHint,
): EvictionPlan {
  if (neededBytes <= 0) {
    return { victims: [], reclaimedBytes: 0, sufficient: true };
  }
  const incomingRetention = incoming
    ? 0.45 * Math.max(0, Math.min(1, incoming.score / 100)) +
      0.20 * (EVIDENCE_NORM[incoming.evidenceLevel] ?? 0.2) +
      0.15 * 1 +
      0.10 * 0.5 +
      0.10 * 1
    : null;
  const tierOf = (r: MemoryRecord): number => {
    if (isRecordExpired(r, now, opts)) return 0;
    if (r.status === 'SUPERSEDED' || r.status === 'QUARANTINED') return 1;
    if (r.kind === 'OBSERVATION' || r.kind === 'WORKING_STATE') return 2;
    return 3;
  };
  const eligible = records.filter((r) => {
    if (isProtectedFromAutoEviction(r)) return false;
    if (
      incoming &&
      incoming.protected !== true &&
      incomingRetention !== null &&
      tierOf(r) >= 3 &&
      computeVictimRetentionScore(r, now) > incomingRetention + 1e-6
    ) {
      return false;
    }
    return true;
  });
  const sorted = [...eligible].sort((a, b) => {
    const ta = tierOf(a);
    const tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    const sa = computeVictimRetentionScore(a, now);
    const sb = computeVictimRetentionScore(b, now);
    if (Math.abs(sa - sb) > 1e-9) return sa - sb;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
    return a.id.localeCompare(b.id);
  });

  const victims: string[] = [];
  let reclaimedBytes = 0;
  for (const r of sorted) {
    victims.push(r.id);
    reclaimedBytes += estimateRecordLogicalBytes(r);
    if (reclaimedBytes >= neededBytes) break;
  }

  return {
    victims,
    reclaimedBytes,
    sufficient: reclaimedBytes >= neededBytes,
  };
}

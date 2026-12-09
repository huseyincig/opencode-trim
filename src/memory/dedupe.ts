/**
 * 3-level deterministic deduplication and conflict classification:
 *   L1: Scope/kind/polarity/condition-bound canonical SHA-256 + canonical string equality.
 *   L2: Scoped typed key/value comparison with authority-aware supersession vs conflict.
 *   L3: Bounded 3-token shingle Jaccard similarity with explicit polarity & cross-key protection.
 */
import { createHash } from 'node:crypto';
import type { Authority, ExtractedCandidate, MemoryRecord, Polarity } from './types.ts';
import { foldCanonical, normalizeText } from './normalize.ts';

const AUTHORITY_RANK: Record<Authority, number> = {
  HOST_POLICY: 6,
  USER_EXPLICIT: 5,
  VERIFIED_ARTIFACT: 4,
  AGENT_PROPOSAL: 2,
  AGENT_OBSERVATION: 1,
  UNTRUSTED_EXTERNAL: 0,
};

/**
 * Stable condition-slot fingerprint so global rules (cond_fp = '') and
 * condition-scoped exceptions (e.g. 'except on release branch') occupy distinct active slots.
 * Revision tags (`rev:*`) are excluded for VERIFICATION/FAILURE so new revisions supersede prior ones.
 */
export function conditionFingerprint(conditions: readonly string[], kind: string): string {
  const ignoreRevision = kind === 'VERIFICATION' || kind === 'FAILURE';
  const norm = conditions
    .map((x) => foldCanonical(normalizeText(x)))
    .filter((x) => x.length > 0 && (!ignoreRevision || !x.startsWith('rev:')))
    .sort();
  return [...new Set(norm)].join('|');
}

export function normalizeTypedKey(key: unknown): string | undefined {
  if (typeof key !== 'string') return undefined;
  const trimmed = key.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function canonicalPayload(input: {
  namespace: string;
  scope: string;
  scopeID: string;
  kind: string;
  text: string;
  polarity: Polarity;
  conditions: readonly string[];
  key?: string;
  value?: string;
}): string {
  const norm = foldCanonical(normalizeText(input.text)).replace(/[.,!?;:]+$/g, '').trim();
  const conds = [...input.conditions].map((c) => foldCanonical(normalizeText(c))).sort();
  return JSON.stringify([
    input.namespace,
    input.scope,
    input.scopeID,
    input.kind,
    input.polarity,
    conds,
    normalizeTypedKey(input.key) ?? '',
    input.value ?? '',
    norm,
  ]);
}

export function computeContentHash(input: {
  namespace: string;
  scope: string;
  scopeID: string;
  kind: string;
  text: string;
  polarity: Polarity;
  conditions: readonly string[];
  key?: string;
  value?: string;
}): string {
  return createHash('sha256').update(canonicalPayload(input)).digest('hex');
}

export function tokenizeForSimilarity(text: string): string[] {
  return foldCanonical(normalizeText(text))
    .replace(/[^\p{L}\p{N}_./-]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((t) => t.length > 0)
    .slice(0, 128);
}

function tokenShingles(tokens: readonly string[], n: number = 3): Set<string> {
  const out = new Set<string>();
  if (tokens.length < n) {
    if (tokens.length > 0) out.add(tokens.join(' '));
    return out;
  }
  for (let i = 0; i <= tokens.length - n; i++) {
    out.add(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`);
  }
  return out;
}

function setOverlap(a: Set<string>, b: Set<string>): { inter: number; jaccard: number } {
  if (a.size === 0 && b.size === 0) return { inter: 0, jaccard: 1 };
  if (a.size === 0 || b.size === 0) return { inter: 0, jaccard: 0 };
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return { inter, jaccard: union > 0 ? inter / union : 0 };
}

export function jaccardSimilarity(a: string, b: string): number {
  const ta = tokenizeForSimilarity(a);
  const tb = tokenizeForSimilarity(b);
  if (ta.length < 3 || tb.length < 3) {
    return ta.join(' ') === tb.join(' ') ? 1 : 0;
  }
  return setOverlap(tokenShingles(ta, 3), tokenShingles(tb, 3)).jaccard;
}

function isConflictingPolarity(a: Polarity, b: Polarity): boolean {
  if (a === b) return false;
  if ((a === 'positive' && b === 'negative') || (a === 'negative' && b === 'positive')) return true;
  if ((a === 'neutral' && b === 'negative') || (a === 'negative' && b === 'neutral')) return true;
  if ((a === 'conditional' && (b === 'positive' || b === 'negative')) || (b === 'conditional' && (a === 'positive' || a === 'negative'))) return true;
  return false;
}

export interface RelationResult {
  readonly kind:
    | 'none'
    | 'exact-duplicate'
    | 'same-typed-value'
    | 'authorized-typed-replacement'
    | 'contradiction-unproven'
    | 'near-duplicate'
    | 'stale-older-event';
  readonly targetID?: string;
  readonly similarity?: number;
}

function findExactDuplicate(
  scoped: readonly MemoryRecord[],
  candHash: string,
  candCanon: string,
): RelationResult | undefined {
  for (const r of scoped) {
    if (r.contentHash === candHash && canonicalPayload(r) === candCanon) {
      return { kind: 'exact-duplicate', targetID: r.id, similarity: 1 };
    }
  }
  return undefined;
}

function isAuthorizedReplacement(candidate: ExtractedCandidate, existing: MemoryRecord): boolean {
  const candRank = AUTHORITY_RANK[candidate.authority] ?? 0;
  const existingRank = AUTHORITY_RANK[existing.authority] ?? 0;
  return (
    candRank >= existingRank &&
    candRank >= 4 &&
    (candidate.evidenceLevel === 'DIRECT' || candidate.evidenceLevel === 'CORROBORATED')
  );
}

function classifyTypedRelation(
  candidate: ExtractedCandidate,
  scoped: readonly MemoryRecord[],
  candKey: string,
  candCondFp: string,
  candTime: number,
): RelationResult | undefined {
  const isVerif = candidate.kind === 'VERIFICATION' || candidate.kind === 'FAILURE';
  for (const r of scoped) {
    if (normalizeTypedKey(r.key) !== candKey) continue;
    const recCondFp = conditionFingerprint(r.conditions, r.kind);
    // Distinct conditions on the same typed key occupy separate conditional slots (never clobber global rules).
    if (recCondFp !== candCondFp) continue;

    const recTime = Math.max(r.observedAt, r.validFrom ?? 0);
    // Chronology guard: older replay event MUST NEVER supersede a newer active decision.
    if (candTime < recTime) {
      return { kind: 'stale-older-event', targetID: r.id };
    }

    const sameVal = (r.value ?? '') === (candidate.value ?? '');
    const samePol = r.polarity === candidate.polarity;
    const newRevisionProof = Boolean(
      isVerif &&
      candidate.sourceRevision &&
      r.sourceRevision !== candidate.sourceRevision,
    );
    if (sameVal && samePol && !newRevisionProof) {
      return { kind: 'same-typed-value', targetID: r.id };
    }

    if (isAuthorizedReplacement(candidate, r)) {
      return { kind: 'authorized-typed-replacement', targetID: r.id };
    }
    return { kind: 'contradiction-unproven', targetID: r.id };
  }
  return undefined;
}

function findNearDuplicate(
  candidate: ExtractedCandidate,
  scoped: readonly MemoryRecord[],
  candKey: string | undefined,
  candCondFp: string,
  nearThreshold: number,
): RelationResult | undefined {
  // L3: Bounded approximate lexical match over active same-scope records.
  let bestNear: { id: string; sim: number } | null = null;
  const candToks = new Set(tokenizeForSimilarity(candidate.text));
  for (const r of scoped.slice(0, 64)) {
    const recKey = normalizeTypedKey(r.key);
    // Distinct typed keys OR distinct conditional slots on the same typed key are independent slots.
    if (candKey && recKey) {
      if (candKey !== recKey) continue;
      if (conditionFingerprint(r.conditions, r.kind) !== candCondFp) continue;
    }

    if (isConflictingPolarity(candidate.polarity, r.polarity)) {
      const recToks = new Set(tokenizeForSimilarity(r.text));
      const { inter, jaccard } = setOverlap(candToks, recToks);
      if (jaccard >= 0.65 || (inter >= 2 && jaccard >= 0.45)) {
        return { kind: 'contradiction-unproven', targetID: r.id, similarity: jaccard };
      }
      continue;
    }

    const sim = jaccardSimilarity(candidate.text, r.text);
    if (sim >= nearThreshold) {
      if (!bestNear || sim > bestNear.sim) bestNear = { id: r.id, sim };
    }
  }

  return bestNear
    ? { kind: 'near-duplicate', targetID: bestNear.id, similarity: bestNear.sim }
    : undefined;
}

export function classifyCandidateRelation(
  candidate: ExtractedCandidate,
  existingRecords: readonly MemoryRecord[],
  opts?: { nearThreshold?: number; disableNearDedup?: boolean },
): RelationResult {
  const nearThreshold = opts?.nearThreshold ?? 0.85;
  const candKey = normalizeTypedKey(candidate.key);
  const candCondFp = conditionFingerprint(candidate.conditions, candidate.kind);
  const candCanon = canonicalPayload(candidate);
  const candHash = createHash('sha256').update(candCanon).digest('hex');
  const candTime = candidate.sourceTime ?? candidate.observedAt;

  const scoped = existingRecords.filter(
    (r) =>
      r.status === 'ACTIVE' &&
      r.namespace === candidate.namespace &&
      r.scope === candidate.scope &&
      r.scopeID === candidate.scopeID &&
      r.kind === candidate.kind,
  );

  // L1: Exact duplicate (hash + canonical verification).
  const exact = findExactDuplicate(scoped, candHash, candCanon);
  if (exact) return exact;

  // L2: Condition-bound typed key/value relation with chronology guard & authority dominance.
  if (candKey) {
    const typed = classifyTypedRelation(candidate, scoped, candKey, candCondFp, candTime);
    if (typed) return typed;
  }

  if (opts?.disableNearDedup === true) {
    return { kind: 'none' };
  }

  const near = findNearDuplicate(candidate, scoped, candKey, candCondFp, nearThreshold);
  if (near) return near;

  return { kind: 'none' };
}

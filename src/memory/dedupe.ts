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
  USER_EXPLICIT: 5,
  HOST_POLICY: 5,
  VERIFIED_ARTIFACT: 4,
  AGENT_PROPOSAL: 2,
  AGENT_OBSERVATION: 1,
  UNTRUSTED_EXTERNAL: 0,
};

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

function nonRevisionConditions(list: readonly string[]): string[] {
  return list
    .map((x) => foldCanonical(normalizeText(x)))
    .filter((x) => x.length > 0 && !x.startsWith('rev:'))
    .sort();
}

function sameConditions(a: readonly string[], b: readonly string[], ignoreRevision: boolean = false): boolean {
  const sa = ignoreRevision ? nonRevisionConditions(a) : [...a].map((x) => foldCanonical(normalizeText(x))).sort();
  const sb = ignoreRevision ? nonRevisionConditions(b) : [...b].map((x) => foldCanonical(normalizeText(x))).sort();
  if (sa.length !== sb.length) return false;
  return sa.every((v, i) => v === sb[i]);
}

function isConflictingPolarity(a: Polarity, b: Polarity): boolean {
  if (a === b) return false;
  if ((a === 'positive' && b === 'negative') || (a === 'negative' && b === 'positive')) return true;
  if ((a === 'neutral' && b === 'negative') || (a === 'negative' && b === 'neutral')) return true;
  if ((a === 'conditional' && (b === 'positive' || b === 'negative')) || (b === 'conditional' && (a === 'positive' || a === 'negative'))) return true;
  return false;
}

export interface RelationResult {
  readonly kind: 'none' | 'exact-duplicate' | 'same-typed-value' | 'authorized-typed-replacement' | 'contradiction-unproven' | 'near-duplicate';
  readonly targetID?: string;
  readonly similarity?: number;
}

export function classifyCandidateRelation(
  candidate: ExtractedCandidate,
  existingRecords: readonly MemoryRecord[],
  opts?: { nearThreshold?: number; disableNearDedup?: boolean },
): RelationResult {
  const nearThreshold = opts?.nearThreshold ?? 0.85;
  const candKey = normalizeTypedKey(candidate.key);
  const candCanon = canonicalPayload(candidate);
  const candHash = createHash('sha256').update(candCanon).digest('hex');

  const scoped = existingRecords.filter(
    (r) =>
      r.status === 'ACTIVE' &&
      r.namespace === candidate.namespace &&
      r.scope === candidate.scope &&
      r.scopeID === candidate.scopeID &&
      r.kind === candidate.kind,
  );

  // L1: Exact duplicate (hash + canonical verification).
  for (const r of scoped) {
    if (r.contentHash === candHash && canonicalPayload(r) === candCanon) {
      return { kind: 'exact-duplicate', targetID: r.id, similarity: 1 };
    }
  }

  // L2: Typed key/value relation.
  if (candKey) {
    for (const r of scoped) {
      if (normalizeTypedKey(r.key) !== candKey) continue;
      const sameVal = (r.value ?? '') === (candidate.value ?? '');
      const samePol = r.polarity === candidate.polarity;
      const isVerif = candidate.kind === 'VERIFICATION' || candidate.kind === 'FAILURE';
      const sameCond = sameConditions(r.conditions, candidate.conditions, isVerif);
      if (sameVal && samePol && sameCond) {
        return { kind: 'same-typed-value', targetID: r.id };
      }
      const candRank = AUTHORITY_RANK[candidate.authority] ?? 0;
      const existingRank = AUTHORITY_RANK[r.authority] ?? 0;
      // Direct USER_EXPLICIT updates may also refine prior conditions on the same typed key;
      // VERIFICATION/FAILURE supersedes cleanly across new git revisions.
      const allowCondChange =
        isVerif ||
        (candidate.authority === 'USER_EXPLICIT' && candidate.evidenceLevel === 'DIRECT');
      const authorized =
        candRank >= existingRank &&
        candRank >= 4 &&
        (candidate.evidenceLevel === 'DIRECT' || candidate.evidenceLevel === 'CORROBORATED') &&
        (sameCond || allowCondChange);
      if (authorized) {
        return { kind: 'authorized-typed-replacement', targetID: r.id };
      }
      return { kind: 'contradiction-unproven', targetID: r.id };
    }
  }

  if (opts?.disableNearDedup === true) {
    return { kind: 'none' };
  }

  // L3: Bounded approximate lexical match over active same-scope records.
  let bestNear: { id: string; sim: number } | null = null;
  const candToks = new Set(tokenizeForSimilarity(candidate.text));
  for (const r of scoped.slice(0, 64)) {
    const recKey = normalizeTypedKey(r.key);
    // Distinct typed keys (e.g. policy.git.commit vs policy.git.push) are independent slots, never conflicts.
    if (candKey && recKey && candKey !== recKey) continue;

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

  if (bestNear) {
    return { kind: 'near-duplicate', targetID: bestNear.id, similarity: bestNear.sim };
  }

  return { kind: 'none' };
}

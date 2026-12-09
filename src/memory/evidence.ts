/**
 * Fail-closed privacy, scope, authority, prompt-injection, and approval-correlation gates.
 * No numeric admission score can ever override a rejection produced here.
 */
import { redactSecrets } from '../redact.ts';
import type { ExtractedCandidate } from './types.ts';
import { foldLocaleSafe } from './extract.ts';
import {
  NATURAL_SECRET_RE,
  PROMPT_INJECTION_RE,
  ROUTINE_NOISE_RE,
  SENSITIVE_ASSIGNMENT_RE,
} from './lang.ts';

export interface GateContext {
  readonly expectedNamespace: string;
  readonly maxRecordBytes?: number;
}

export interface GateResult {
  readonly ok: boolean;
  readonly reasonCodes: readonly string[];
}

const SECURITY_STRIP_RE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const BIDI_OVERRIDE_RE = /[\u202a-\u202e\u2066-\u2069]/;

function normalizeForSecurity(text: string): string {
  return text.normalize('NFKC').replace(SECURITY_STRIP_RE, '');
}

const REASONING_TRACE_RE =
  /<\/?(?:thinking|thought|reasoning)[a-z0-9_-]*\b|\[redacted_thinking\]/i;

// Safe benign numeric/size Trim config assignments that must not false-positive as secret tokens.
const BENIGN_CONFIG_RE = /\b(?:maxTokens|contextWindowCap|outputReserveTokens|protectRecentTokens|recallEstimatedTokenBudget)\s*[:=]\s*"?\d+(?:[km])?"?/gi;

const EXTRA_CREDENTIAL_RE =
  /\b(?:sk|pk|rk)_[a-z0-9_]{16,}\b|[a-z][a-z0-9+.-]{1,15}:\/\/:[^@\s]{4,}@|https?:\/\/[^\s/@:]{12,}@[^\s/]+|-----BEGIN\s+[A-Z0-9 ]*PRIVATE\s+KEY-----/i;

export function containsSecretOrSensitive(text: string): boolean {
  if (!text) return false;
  const cleaned = normalizeForSecurity(text).replace(BENIGN_CONFIG_RE, ' ');
  if (redactSecrets(cleaned) !== cleaned) return true;
  if (SENSITIVE_ASSIGNMENT_RE.test(cleaned)) return true;
  if (NATURAL_SECRET_RE.test(cleaned)) return true;
  if (EXTRA_CREDENTIAL_RE.test(cleaned)) return true;
  return false;
}

function gateEvidenceRefs(candidate: ExtractedCandidate, ctx: GateContext, reasons: string[]): void {
  if (!Array.isArray(candidate.evidenceRefs) || candidate.evidenceRefs.length === 0) {
    reasons.push('MISSING_EVIDENCE_REF');
    return;
  }
  for (const r of candidate.evidenceRefs) {
    if (!r || r.namespace !== ctx.expectedNamespace) {
      reasons.push('FOREIGN_EVIDENCE_NAMESPACE');
      break;
    }
    if (typeof r.sessionID !== 'string' || !r.sessionID.trim()) {
      reasons.push('INVALID_EVIDENCE_REF');
      break;
    }
    const hasAnchorId = Boolean(r.messageID || r.eventID || r.callID);
    if (!hasAnchorId) {
      reasons.push('INVALID_EVIDENCE_REF');
      break;
    }
    if (candidate.evidenceRefs.length === 1 && r.sessionID !== candidate.sessionID) {
      reasons.push('EVIDENCE_SESSION_MISMATCH');
      break;
    }
  }
}

function gateIntentAndScope(candidate: ExtractedCandidate, ctx: GateContext, reasons: string[]): void {
  if (!candidate.namespace || !ctx.expectedNamespace || candidate.namespace !== ctx.expectedNamespace) {
    reasons.push('FOREIGN_NAMESPACE');
  }
  if (!candidate.scopeID || !candidate.sessionID || !candidate.projectID) {
    reasons.push('MISSING_SCOPE');
  }
  if (candidate.scope === 'session' && candidate.scopeID !== candidate.sessionID) {
    reasons.push('INVALID_SESSION_SCOPE');
  }
  gateEvidenceRefs(candidate, ctx, reasons);
}

function collectScreenedFields(candidate: ExtractedCandidate, text: string): string[] {
  const fieldsToScreen: string[] = [text];
  if (candidate.rawQuote) fieldsToScreen.push(candidate.rawQuote);
  if (candidate.value) fieldsToScreen.push(candidate.value);
  if (candidate.key) fieldsToScreen.push(candidate.key);
  if (candidate.sourceRevision) fieldsToScreen.push(candidate.sourceRevision);
  if (candidate.sourceIdentity) fieldsToScreen.push(candidate.sourceIdentity);
  for (const cond of candidate.conditions ?? []) fieldsToScreen.push(cond);
  for (const ref of candidate.evidenceRefs ?? []) {
    if (ref.safeExcerpt) fieldsToScreen.push(ref.safeExcerpt);
    if (ref.path) fieldsToScreen.push(ref.path);
  }
  return fieldsToScreen;
}

function gatePayloadSecurity(
  candidate: ExtractedCandidate,
  maxBytes: number,
  secText: string,
  reasons: string[],
): void {
  const text = candidate.text ?? '';
  if (!secText.trim() || secText.trim().length < 4) {
    reasons.push('EMPTY_TEXT');
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes * 2) {
    reasons.push('OVERSIZED_PAYLOAD');
  }
  if (BIDI_OVERRIDE_RE.test(text) || (candidate.rawQuote && BIDI_OVERRIDE_RE.test(candidate.rawQuote))) {
    reasons.push('BIDI_CONTROL_REJECTED');
  }
  if (REASONING_TRACE_RE.test(secText)) {
    reasons.push('REASONING_CONTENT_REJECTED');
  }
  if (PROMPT_INJECTION_RE.test(secText)) {
    reasons.push('PROMPT_INJECTION_DETECTED');
  }

  // Screen EVERY persisted field for secrets BEFORE canonical hashing or any SQLite write.
  if (collectScreenedFields(candidate, text).some((f) => containsSecretOrSensitive(f))) {
    reasons.push('SECRET_DETECTED');
  }
}

function gateSourceAndNoise(candidate: ExtractedCandidate, secText: string, reasons: string[]): void {
  if (!candidate.isShortApproval && ROUTINE_NOISE_RE.test(foldLocaleSafe(secText.trim()))) {
    reasons.push('ROUTINE_NOISE');
  }
  if (candidate.authority === 'UNTRUSTED_EXTERNAL') {
    reasons.push('UNTRUSTED_ORIGIN');
  }
}

export function validateCandidateGate(candidate: ExtractedCandidate, ctx: GateContext): GateResult {
  const reasons: string[] = [];
  const maxBytes = Math.max(256, Math.min(8192, ctx.maxRecordBytes ?? 2048));

  gateIntentAndScope(candidate, ctx, reasons);
  const secText = normalizeForSecurity(candidate.text ?? '');
  gatePayloadSecurity(candidate, maxBytes, secText, reasons);
  gateSourceAndNoise(candidate, secText, reasons);

  return { ok: reasons.length === 0, reasonCodes: reasons };
}

/**
 * Authority and evidence minimum requirements per MemoryKind.
 */
export function hasMinimumEvidenceForKind(candidate: ExtractedCandidate): boolean {
  const { kind, authority, evidenceLevel } = candidate;
  if (authority === 'UNTRUSTED_EXTERNAL') return false;
  switch (kind) {
    case 'CONSTRAINT':
      return (authority === 'USER_EXPLICIT' || authority === 'HOST_POLICY') && (evidenceLevel === 'DIRECT' || evidenceLevel === 'CORROBORATED');
    case 'PREFERENCE':
      return authority === 'USER_EXPLICIT' && (evidenceLevel === 'DIRECT' || evidenceLevel === 'CORROBORATED');
    case 'DECISION':
      return (authority === 'USER_EXPLICIT' || authority === 'HOST_POLICY') && (evidenceLevel === 'DIRECT' || evidenceLevel === 'CORROBORATED');
    case 'VERIFICATION':
    case 'FAILURE':
      return authority === 'VERIFIED_ARTIFACT' && (evidenceLevel === 'DIRECT' || evidenceLevel === 'CORROBORATED');
    case 'LESSON':
    case 'ARCHITECTURE':
      return (
        authority === 'USER_EXPLICIT' ||
        authority === 'VERIFIED_ARTIFACT' ||
        (authority === 'AGENT_OBSERVATION' && evidenceLevel === 'CORROBORATED')
      );
    case 'REFERENCE':
      return evidenceLevel === 'DIRECT' || evidenceLevel === 'CORROBORATED';
    case 'WORKING_STATE':
    case 'OBSERVATION':
      return evidenceLevel !== 'UNKNOWN';
    default:
      return false;
  }
}

export function isProtectedUserConstraint(candidate: ExtractedCandidate): boolean {
  const validIntent =
    candidate.intent === undefined ||
    candidate.intent === 'DIRECTIVE' ||
    candidate.intent === 'CHANGE' ||
    candidate.intent === 'REVOCATION';
  return (
    validIntent &&
    candidate.kind === 'CONSTRAINT' &&
    candidate.authority === 'USER_EXPLICIT' &&
    (candidate.evidenceLevel === 'DIRECT' || candidate.evidenceLevel === 'CORROBORATED') &&
    !candidate.refOnly
  );
}

const APPROVAL_WINDOW_MS = 10 * 60 * 1000;

export interface ApprovalCorrelationResult {
  readonly ok: boolean;
  readonly reason: 'APPROVED_SINGLE_PROPOSAL' | 'NO_OPEN_PROPOSAL' | 'AMBIGUOUS_MULTIPLE_PROPOSALS' | 'PROPOSAL_EXPIRED' | 'UNSAFE_PROPOSAL';
  readonly promoted?: ExtractedCandidate;
}

export function correlateShortApproval(
  approval: ExtractedCandidate,
  openProposals: readonly ExtractedCandidate[],
): ApprovalCorrelationResult {
  const matching = openProposals.filter(
    (p) =>
      p.isProposal === true &&
      p.namespace === approval.namespace &&
      p.sessionID === approval.sessionID &&
      p.observedAt <= approval.observedAt,
  );
  if (matching.length === 0) {
    return { ok: false, reason: 'NO_OPEN_PROPOSAL' };
  }
  const fresh = matching.filter((p) => approval.observedAt - p.observedAt <= APPROVAL_WINDOW_MS);
  if (fresh.length === 0) {
    return { ok: false, reason: 'PROPOSAL_EXPIRED' };
  }
  if (fresh.length > 1) {
    return { ok: false, reason: 'AMBIGUOUS_MULTIPLE_PROPOSALS' };
  }
  const proposal = fresh[0];
  // Never promote an unsafe/secret/injected/unverified proposal via short approval.
  const proposalGate = validateCandidateGate(proposal, { expectedNamespace: approval.namespace });
  if (!proposalGate.ok || proposal.refOnly || proposal.parserReasons.includes('ASSISTANT_UNVERIFIED_APPROVAL_CLAIM')) {
    return { ok: false, reason: 'UNSAFE_PROPOSAL' };
  }
  return {
    ok: true,
    reason: 'APPROVED_SINGLE_PROPOSAL',
    promoted: {
      ...proposal,
      kind: 'DECISION',
      intent: 'DIRECTIVE',
      authority: 'USER_EXPLICIT',
      evidenceLevel: 'CORROBORATED',
      isProposal: false,
      observedAt: approval.observedAt,
      sourceIdentity: `${proposal.sourceIdentity}+${approval.sourceIdentity}`,
      evidenceRefs: [...proposal.evidenceRefs, ...approval.evidenceRefs],
      parserReasons: [...proposal.parserReasons, 'CORRELATED_USER_APPROVAL'],
    },
  };
}

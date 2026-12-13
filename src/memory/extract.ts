/**
 * Bounded O(n) 8-language (en, tr, es, ru, pt, fr, de, pl) candidate extractor.
 * Extracts typed memory candidates with exact source evidence while isolating
 * fenced code blocks (CommonMark fence-length safe), blockquotes, and noisy tool output logs.
 */
import { createHash } from 'node:crypto';
import { redactSecrets } from '../redact.ts';
import type {
  Authority,
  CaptureEnvelope,
  EvidenceLevel,
  ExtractedCandidate,
  IntentClass,
  MemoryKind,
  MemoryScope,
  Polarity,
} from './types.ts';
import {
  classifyIntent,
  detectPolarity,
  extractConditions,
  extractEntities,
  foldCanonical,
  foldLocaleSafe,
  maskInlineQuotesAndCode,
  normalizeText,
  stripFencedCodeAndQuotes,
  turkishLower,
} from './normalize.ts';
import {
  APPROVAL_EXCEPTION_RE,
  ASSISTANT_ARCH_RE,
  ASSISTANT_LESSON_RE,
  ASSISTANT_PROPOSAL_RE,
  ASSISTANT_WORKING_RE,
  DELEGATION_HANDOFF_OPENING_RE,
  FAKE_APPROVAL_RE,
  FINAL_REPORT_COMPLETION_RE,
  FINAL_REPORT_HEADING_RE,
  IN_PROGRESS_DIAGNOSTIC_RE,
  REPORT_IMPL_SIGNAL_RE,
  REPORT_LESSON_SIGNAL_RE,
  SESSION_SCOPE_RE,
  SHORT_APPROVAL_RE,
  TASK_SCOPE_RE,
  TRANSIENT_PROGRESS_RE,
  USER_CONSTRAINT_RE,
  USER_DECISION_RE,
  USER_PREFERENCE_RE,
  VERIFIED_CLOSURE_RE,
  inferInsteadOfPair,
  inferLanguagePreference,
} from './lang.ts';

export { normalizeText, turkishLower, foldLocaleSafe, foldCanonical, stripFencedCodeAndQuotes, detectPolarity, classifyIntent };

const MAX_EXTRACT_INPUT_CHARS = 65_536;
const MAX_CANDIDATES_PER_ENVELOPE = 12;
const DEFAULT_RECORD_TARGET_BYTES = 2048;

const SAFE_CONFIG_KEY_RE =
  /\b(maxTokens|pruneAt|contextWindowCap|cacheTtlMs|pruneSubagents|autoCompact|retentionDays|allowCrossProjectSearch|pruneDelegationBriefs)\s*[:=]\s*("?[A-Za-z0-9_./%-]{1,32}"?)(?=$|[\s,.;)!?])/u;

const ANY_MD_HEADING_RE = /^#{2,3}\s+(.+)$/;
const NUMBERED_BOLD_HEADING_RE = /^\*\*(\d+\s*[-–—:.)]\s*\S[^*]{0,95})\*\*:?$/u;
const TITLE_BOLD_HEADING_RE = /^\*\*([^*!?.\r\n]{4,64})\*\*:?$/u;
const MD_TABLE_SEPARATOR_RE = /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/;
const COLON_SUBLABEL_RE = /^(?:\*\*[^*]{2,80}:\*\*|[^`]{2,80}:)$/;

const SHELL_TOOL_NAMES = new Set(['shell', 'bash']);
const UNSAFE_RUNNER_SHELL_META_RE = /[|&;<>`]|(?:\$\()/;
const LEADING_SAFE_CD_RE =
  /^cd\s+(?:'[^'\r\n;|$`&<>]+?'|"[^"\r\n;|$`&<>]+?"|[A-Za-z0-9_./:@~-]+)\s*&&\s*/;
const HARMLESS_STDERR_MERGE_RE = /\s+2>&1(?=\s|$|\|)/g;
const SAFE_TRAILING_PIPE_FILTER_RE =
  /^(?:tail(?:\s+(?:-n\s*\d+|-\d+))?|grep(?:\s+(?:-[EFiwoq]+|--extended-regexp|--fixed-strings|--ignore-case))*\s+(?:'[^']{1,240}'|"[^"]{1,240}"|[^\s|&;<>`$()]{1,120})|rg(?:\s+(?:-[Fiwoq]+|--fixed-strings|--ignore-case))*\s+(?:'[^']{1,240}'|"[^"]{1,240}"|[^\s|&;<>`$()]{1,120}))$/;
const INVERTED_FILTER_FLAG_RE = /(?:^|\s)(?:-[A-Za-z]*v[A-Za-z]*|--invert-match)(?=\s|$)/;
const RECOGNIZED_VERIFICATION_RUNNER_RE =
  /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*)(?:(?:npx|pnpx|bunx|uv\s+run|poetry\s+run)\s+)?(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|typecheck|build|lint)\b|node\s+--test\b|(?:vitest|jest|pytest|mocha|ava|tap|tsc|eslint|biome|ruff|mypy|oxlint)\b|cargo\s+(?:test|check)\b|go\s+test\b|dotnet\s+test\b|mvn\s+test\b|gradle\s+test\b)/i;
const FAKE_RUNNER_OUTPUT_RE = /\b(?:Bail out!|bailing out|AssertionError|UNHANDLED|FATAL ERROR|aborted|timed out|timeout|SIGKILL|SIGTERM|interrupted)\b/i;
const SEARCH_NO_MATCH_ERROR_RE =
  /\b(?:No such file or directory|Permission denied|Is a directory|Not a directory|invalid option|unrecognized option|unknown option|command not found|syntax error|cannot open|regex parse error|AssertionError|FATAL ERROR|UNHANDLED|Bail out!)\b|(?:^|\n)\s*(?:error|fail|failed):/im;
const PURE_SEARCH_BINARIES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);
const READONLY_SEARCH_PIPELINE_BINARIES = new Set([
  ...PURE_SEARCH_BINARIES,
  'cd', 'ls', 'find', 'cat', 'head', 'tail', 'wc', 'sort', 'uniq', 'echo', 'pwd', 'cut', 'tr', 'sed', 'awk',
]);
const READONLY_GIT_SEARCH_SUBCMDS = new Set(['grep', 'log', 'status', 'diff', 'show', 'ls-files']);

function splitTopLevelShellSegments(cmd: string): string[] {
  const segs: string[] = [];
  let cur = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      cur += ch + cmd[++i];
      continue;
    }
    if ((ch === '&' && cmd[i + 1] === '&') || (ch === '|' && cmd[i + 1] === '|')) {
      if (cur.trim()) segs.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '|' || ch === ';') {
      if (cur.trim()) segs.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segs.push(cur.trim());
  return segs;
}

function isBenignSearchNoMatchExit(cmd: string, exitCode: number | undefined, rawOutput: string): boolean {
  if (exitCode !== 1 || !cmd.trim()) return false;
  if (SEARCH_NO_MATCH_ERROR_RE.test(rawOutput)) return false;
  if (/\$\(|`/.test(cmd)) return false;
  const segs = splitTopLevelShellSegments(cmd);
  if (segs.length === 0) return false;
  let hasSearchTool = false;
  for (const seg of segs) {
    const stripped = seg.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, '').trim();
    if (!stripped) continue;
    if (RECOGNIZED_VERIFICATION_RUNNER_RE.test(stripped)) return false;
    const tokens = stripped.split(/\s+/);
    const bin = (tokens[0] ?? '').replace(/^.*\//, '').toLowerCase();
    if (bin === 'sed' && /(?:^|\s)-i(?:\S*|\s)/.test(stripped)) return false;
    if (bin === 'git') {
      const sub = (tokens[1] ?? '').toLowerCase();
      if (!READONLY_GIT_SEARCH_SUBCMDS.has(sub)) return false;
      if (sub === 'grep') hasSearchTool = true;
      continue;
    }
    if (!READONLY_SEARCH_PIPELINE_BINARIES.has(bin)) return false;
    if (PURE_SEARCH_BINARIES.has(bin)) hasSearchTool = true;
  }
  return hasSearchTool;
}
const FULL_ZERO_FAIL_SUMMARY_RE =
  /(?:^=+\s+\d+\s+passed(?:,\s+\d+\s+(?:skipped|xfailed|warnings?|deselected))*\s+in\s+\d+(?:\.\d+)?s\s*=+$|^test result:\s*ok\.\s+\d+\s+passed;\s+0\s+failed\b|^Tests\s+\d+\s+passed\s+\(\d+\)$)/i;

function parseVerificationRunner(cmd: string): { safe: boolean; piped: boolean; baseCmd: string } {
  const cleaned = cmd
    .replace(HARMLESS_STDERR_MERGE_RE, '')
    .trim()
    .replace(LEADING_SAFE_CD_RE, '')
    .trim();
  if (!cleaned) return { safe: false, piped: false, baseCmd: '' };
  const pipeIdx = cleaned.indexOf('|');
  if (pipeIdx === -1) {
    if (UNSAFE_RUNNER_SHELL_META_RE.test(cleaned)) return { safe: false, piped: false, baseCmd: '' };
    return { safe: RECOGNIZED_VERIFICATION_RUNNER_RE.test(cleaned), piped: false, baseCmd: cleaned };
  }
  // Allow at most ONE trailing read-only filter pipe (tail or non-inverted grep/rg; never head or multi-pipe).
  const upstream = cleaned.slice(0, pipeIdx).trim();
  const filter = cleaned.slice(pipeIdx + 1).trim();
  if (!upstream || !filter) return { safe: false, piped: true, baseCmd: '' };
  if (UNSAFE_RUNNER_SHELL_META_RE.test(upstream)) return { safe: false, piped: true, baseCmd: '' };
  // Single-quoted literal regex args in grep/rg (e.g. grep -E 'pass|fail') cannot expand or chain in POSIX sh;
  // still reject any unquoted metacharacters or additional pipes outside single quotes.
  const filterUnquoted = filter.replace(/'[^']{0,240}'/g, "''");
  if (UNSAFE_RUNNER_SHELL_META_RE.test(filterUnquoted)) return { safe: false, piped: true, baseCmd: '' };
  if (INVERTED_FILTER_FLAG_RE.test(filterUnquoted)) return { safe: false, piped: true, baseCmd: '' };
  if (!SAFE_TRAILING_PIPE_FILTER_RE.test(filter)) return { safe: false, piped: true, baseCmd: '' };
  return { safe: RECOGNIZED_VERIFICATION_RUNNER_RE.test(upstream), piped: true, baseCmd: upstream };
}

/** Full canonical command digest avoids collisions between long commands differing past 64 chars. */
function verificationCommandKey(cmd: string): string | undefined {
  const clean = cmd.trim();
  if (!clean) return undefined;
  return `verification.cmd.${createHash('sha256').update(clean).digest('hex').slice(0, 16)}`;
}

function inferTypedKeyValue(
  unquoted: string,
  rawText: string,
  kind: MemoryKind,
  polarity: Polarity,
  intent?: import('./types.ts').IntentClass,
): { key?: string; value?: string } {
  const lower = foldCanonical(unquoted);
  const cfg = SAFE_CONFIG_KEY_RE.exec(unquoted);
  if (cfg) {
    const cleanVal = cfg[2].replace(/^"|"$/g, '');
    return {
      key: `project.config.${cfg[1]}`,
      value: polarity === 'negative' ? `deny:${cleanVal}` : cleanVal,
    };
  }
  if (kind === 'CONSTRAINT' && /(?:git\s+)?(?:commit|push)/.test(lower)) {
    const scopeKey = /(?:commit.*push|push.*commit)/.test(lower)
      ? 'policy.git.commitPush'
      : /\bpush\b/.test(lower)
        ? 'policy.git.push'
        : 'policy.git.commit';
    const val =
      intent === 'REVOCATION'
        ? 'revoked'
        : polarity === 'negative'
          ? (APPROVAL_EXCEPTION_RE.test(lower) ? 'deny_without_approval' : 'deny_always')
          : polarity === 'positive'
            ? 'allow'
            : 'allow_under_condition';
    return { key: scopeKey, value: val };
  }
  if (kind === 'PREFERENCE') {
    const lang = inferLanguagePreference(lower);
    if (lang) return { key: 'user.preference.language', value: lang };
  }
  const instead = inferInsteadOfPair(rawText);
  if (instead) {
    return { key: `schema.field.${instead.preferred}`, value: `use:${instead.preferred}_not:${instead.avoided}` };
  }
  return {};
}

function inferScope(text: string, sessionID: string, projectID: string): { scope: MemoryScope; scopeID: string } {
  const lower = foldCanonical(text);
  if (TASK_SCOPE_RE.test(lower)) {
    return { scope: 'task', scopeID: `task:${sessionID}` };
  }
  if (SESSION_SCOPE_RE.test(lower)) {
    return { scope: 'session', scopeID: sessionID };
  }
  return { scope: 'project', scopeID: projectID };
}

function clipClean(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, Math.max(16, maxChars - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const clean = lastSpace > Math.floor(maxChars * 0.6) ? cut.slice(0, lastSpace) : cut;
  return `${clean.replace(/[,;:(\-–—]+$/, '').trim()}…`;
}

/**
 * Extracts a compact, high-signal structured end-of-work report candidate from assistant prose.
 * Remains strictly REPORTED here; promotion to CORROBORATED occurs only in runtime.ts when
 * real completed session tool executions and session.execution.succeeded corroborate the turn.
 */
type ReportSection = {
  start: number;
  end: number;
  title: string;
  priority: boolean;
  isBold: boolean;
};

type BuiltReportSection = {
  start: number;
  priority: boolean;
  full: string;
  compact: string;
};

function scanReportSections(rawLines: readonly string[]): {
  sections: ReportSection[];
  priorityMdCount: number;
  boldHeadingCount: number;
  bulletCount: number;
} {
  const sections: ReportSection[] = [];
  let priorityMdCount = 0;
  let boldHeadingCount = 0;
  let bulletCount = 0;
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (/^(?:[-*•]|\d+[.)])\s+/.test(line)) bulletCount += 1;
    const mdMatch = ANY_MD_HEADING_RE.exec(line);
    if (mdMatch) {
      const priority = FINAL_REPORT_HEADING_RE.test(line);
      if (priority) priorityMdCount += 1;
      sections.push({ start: i, end: rawLines.length, title: clipClean(mdMatch[1].trim(), 90), priority, isBold: false });
      continue;
    }
    const numBold = NUMBERED_BOLD_HEADING_RE.exec(line);
    if (numBold) {
      boldHeadingCount += 1;
      sections.push({ start: i, end: rawLines.length, title: clipClean(numBold[1].trim(), 90), priority: false, isBold: true });
      continue;
    }
    if (i > 0) {
      const titleBold = TITLE_BOLD_HEADING_RE.exec(line);
      if (titleBold && FINAL_REPORT_HEADING_RE.test(`## ${titleBold[1].trim()}`)) {
        boldHeadingCount += 1;
        sections.push({ start: i, end: rawLines.length, title: clipClean(titleBold[1].trim(), 90), priority: true, isBold: true });
      }
    }
  }
  for (let i = 0; i < sections.length; i++) {
    sections[i].end = i + 1 < sections.length ? sections[i + 1].start : rawLines.length;
  }
  return { sections, priorityMdCount, boldHeadingCount, bulletCount };
}

function buildSectionSummaries(rawLines: readonly string[], usableSections: readonly ReportSection[]): BuiltReportSection[] {
  const denseSections = usableSections.length >= 4;
  const maxBulletsPerSec = denseSections ? 1 : 2;
  const bulletMaxChars = denseSections ? 150 : 175;
  const built: BuiltReportSection[] = [];
  for (const sec of usableSections) {
    const secBullets: string[] = [];
    for (let j = sec.start + 1; j < sec.end && secBullets.length < maxBulletsPerSec; j++) {
      const line = rawLines[j];
      if (/^#{1,6}\s+/.test(line)) break;
      if (MD_TABLE_SEPARATOR_RE.test(line)) continue;
      if (COLON_SUBLABEL_RE.test(line) && j + 1 < sec.end && !/^#{1,6}\s+/.test(rawLines[j + 1])) continue;
      const stripped = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
      if (stripped.length < 12) continue;
      secBullets.push(clipClean(stripped, bulletMaxChars));
    }
    if (secBullets.length === 0) continue;
    const full = normalizeText(`[${sec.title}] ${secBullets.join('; ')}`);
    const compact = normalizeText(`[${sec.title}] ${secBullets[0]}`);
    if (full) built.push({ start: sec.start, priority: sec.priority, full, compact });
  }
  return built;
}

function fitSectionBudget(
  built: readonly BuiltReportSection[],
  openingPresent: boolean,
  initialBytes: number,
  maxSummaryBytes: number,
): string[] {
  let usedBytes = initialBytes;
  const selected: Array<{ start: number; text: string }> = [];
  const selectedStarts = new Set<number>();
  const trySelect = (item: BuiltReportSection, maxCount: number): boolean => {
    if (selected.length >= maxCount || selectedStarts.has(item.start)) return false;
    const sepBytes = openingPresent || selected.length > 0 ? 3 : 0;
    for (const text of [item.full, item.compact]) {
      const need = sepBytes + Buffer.byteLength(text, 'utf8');
      if (usedBytes + need <= maxSummaryBytes) {
        selected.push({ start: item.start, text });
        selectedStarts.add(item.start);
        usedBytes += need;
        return true;
      }
    }
    const remaining = maxSummaryBytes - usedBytes - sepBytes;
    if (remaining < 96) return false;
    const clipped = normalizeText(clipClean(item.compact, Math.floor(remaining * 0.85)));
    const clippedNeed = sepBytes + Buffer.byteLength(clipped, 'utf8');
    if (clipped.length < 24 || usedBytes + clippedNeed > maxSummaryBytes) return false;
    selected.push({ start: item.start, text: clipped });
    selectedStarts.add(item.start);
    usedBytes += clippedNeed;
    return true;
  };
  for (const item of built) if (item.priority) trySelect(item, 4);
  for (const item of built) if (!item.priority) trySelect(item, 6);
  selected.sort((a, b) => a.start - b.start);
  return selected.map((item) => item.text);
}

function collectFallbackReportLines(
  rawLines: readonly string[],
  openingLine: string,
  summaryParts: string[],
  initialBytes: number,
  maxSummaryBytes: number,
): void {
  let usedBytes = initialBytes;
  let added = 0;
  for (const line of rawLines) {
    if (line === openingLine || /^#{1,6}\s+/.test(line) || MD_TABLE_SEPARATOR_RE.test(line)) continue;
    const stripped = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
    if (stripped.length < 16) continue;
    const clean = normalizeText(clipClean(stripped, 200));
    if (!clean) continue;
    const sep = summaryParts.length > 0 ? ' | ' : '';
    const need = Buffer.byteLength(sep + clean, 'utf8');
    if (usedBytes + need > maxSummaryBytes) break;
    summaryParts.push(clean);
    usedBytes += need;
    added += 1;
    if (added >= 4) break;
  }
}

function qualifiesAsFinalReport(
  priorityMdCount: number,
  boldHeadingCount: number,
  bulletCount: number,
  rawLineCount: number,
  openingFolded: string,
  entityCount: number,
): boolean {
  if (priorityMdCount > 0) return bulletCount >= 1 || rawLineCount >= 4;
  if (!FINAL_REPORT_COMPLETION_RE.test(openingFolded)) return false;
  if (TRANSIENT_PROGRESS_RE.test(openingFolded)) return false;
  if (DELEGATION_HANDOFF_OPENING_RE.test(openingFolded) && !VERIFIED_CLOSURE_RE.test(openingFolded)) return false;
  return bulletCount >= 2 || entityCount >= 2 || boldHeadingCount >= 2;
}

function extractFinalReportCandidate(
  prose: string,
  envelope: CaptureEnvelope,
  baseSrcId: string,
  targetBytes: number,
): ExtractedCandidate | null {
  if (envelope.kind !== 'assistant-text' || envelope.role !== 'assistant' || envelope.isSynthetic) return null;
  if (prose.length < 240) return null;
  const fullFolded = foldCanonical(prose);
  if (FAKE_APPROVAL_RE.test(fullFolded)) return null;

  const rawLines = prose.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (rawLines.length < 3) return null;

  const { sections, priorityMdCount, boldHeadingCount, bulletCount } = scanReportSections(rawLines);
  const openingLine = rawLines.find((l) => !/^#{1,6}\s+/.test(l)) ?? '';
  const openingFolded = foldCanonical(openingLine);
  const entities = extractEntities(prose.slice(0, 4096));
  if (!qualifiesAsFinalReport(priorityMdCount, boldHeadingCount, bulletCount, rawLines.length, openingFolded, entities.length)) {
    return null;
  }

  const maxSummaryBytes = Math.min(1100, Math.max(384, targetBytes));
  const openingPart = openingLine && !openingLine.endsWith('?') ? normalizeText(clipClean(openingLine, 220)) : '';
  const usedBytes = openingPart ? Buffer.byteLength(openingPart, 'utf8') : 0;
  const summaryParts: string[] = openingPart ? [openingPart] : [];
  const usableSections = sections.filter((s) => !s.isBold || boldHeadingCount >= 2 || priorityMdCount > 0);

  if (usableSections.length > 0) {
    const built = buildSectionSummaries(rawLines, usableSections);
    summaryParts.push(...fitSectionBudget(built, Boolean(openingPart), usedBytes, maxSummaryBytes));
  } else {
    collectFallbackReportLines(rawLines, openingLine, summaryParts, usedBytes, maxSummaryBytes);
  }

  const summary = normalizeText(summaryParts.join(' | '));
  if (summary.length < 48) return null;

  const isLessonReport = REPORT_LESSON_SIGNAL_RE.test(fullFolded) && !REPORT_IMPL_SIGNAL_RE.test(fullFolded);
  const kind: MemoryKind = isLessonReport ? 'LESSON' : 'ARCHITECTURE';
  const unquoted = normalizeText(maskInlineQuotesAndCode(summary));

  return {
    namespace: envelope.namespace,
    projectID: envelope.projectID,
    sessionID: envelope.sessionID,
    scope: 'project',
    scopeID: envelope.projectID,
    kind,
    intent: 'REPORT',
    text: summary,
    rawQuote: summary.slice(0, 240),
    polarity: detectPolarity(unquoted),
    conditions: extractConditions(unquoted),
    entities: extractEntities(summary),
    sourceRole: 'assistant',
    authority: 'AGENT_OBSERVATION',
    evidenceLevel: 'REPORTED',
    observedAt: envelope.observedAt,
    sourceTime: envelope.sourceTime,
    sourceRevision: envelope.sourceRevision,
    sourceIdentity: `${baseSrcId}:report`,
    evidenceRefs: envelope.evidenceRefs,
    parserReasons: ['ASSISTANT_FINAL_REPORT'],
  };
}

function splitUnits(prose: string, maxBytes: number): Array<{ text: string; refOnly: boolean }> {
  const blocks = prose
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter((line) => line.length > 0 && !/^#{1,6}\s+/.test(line));

  const units: Array<{ text: string; refOnly: boolean }> = [];
  for (const block of blocks) {
    if (Buffer.byteLength(block, 'utf8') <= maxBytes) {
      units.push({ text: block, refOnly: false });
      continue;
    }
    const sentences = block.split(/(?<=[.!?])\s+/).filter(Boolean);
    let current = '';
    for (const s of sentences) {
      if (Buffer.byteLength(s, 'utf8') > maxBytes) {
        if (current) {
          units.push({ text: current, refOnly: false });
          current = '';
        }
        units.push({ text: s.slice(0, Math.max(128, Math.floor(maxBytes / 2))), refOnly: true });
        continue;
      }
      const next = current ? `${current} ${s}` : s;
      if (Buffer.byteLength(next, 'utf8') <= maxBytes) {
        current = next;
      } else {
        if (current) units.push({ text: current, refOnly: false });
        current = s;
      }
    }
    if (current) units.push({ text: current, refOnly: false });
    if (units.length >= MAX_CANDIDATES_PER_ENVELOPE * 2) break;
  }
  return units;
}

interface ToolEvidenceScan {
  readonly scope: MemoryScope;
  readonly scopeID: string;
  readonly srcId: string;
  readonly cmd: string;
  readonly testsCount: string | undefined;
  readonly passCount: string | undefined;
  readonly failCount: string | undefined;
  readonly skippedCount: string | undefined;
  readonly todoCount: string | undefined;
  readonly cancelledCount: string | undefined;
  readonly firstErrorLine: string | undefined;
  readonly hasBailoutOrError: boolean;
  readonly hasFullZeroFailSummary: boolean;
}

function passesToolEvidenceGate(envelope: CaptureEnvelope): boolean {
  // Strictly allow VERIFIED_ARTIFACT extraction ONLY from verified, actually executed shell tools
  // correlated to a real callID in the same session.
  const toolName = typeof envelope.toolName === 'string' ? envelope.toolName.trim().toLowerCase() : '';
  if (!SHELL_TOOL_NAMES.has(toolName)) return false;
  if (envelope.executed !== true) return false;
  if (envelope.rawSecretFlag === true) return false;
  const hasCorrelatedCall =
    (typeof envelope.callID === 'string' && envelope.callID.trim().length > 0) ||
    envelope.evidenceRefs.some((r) => r.sessionID === envelope.sessionID && typeof r.callID === 'string' && r.callID.trim().length > 0);
  return hasCorrelatedCall;
}

function buildToolFailureCandidate(
  envelope: CaptureEnvelope,
  targetBytes: number,
  scan: ToolEvidenceScan,
  cmdKey: string | undefined,
): ExtractedCandidate[] {
  const summary = normalizeText(
    `Tool failure${scan.cmd ? ` (${scan.cmd})` : ''}${typeof envelope.exitCode === 'number' ? ` exit=${envelope.exitCode}` : ''}${scan.firstErrorLine ? `: ${scan.firstErrorLine}` : ''}`,
  ).slice(0, Math.min(512, targetBytes));
  if (summary.length < 16) return [];
  return [
    {
      namespace: envelope.namespace,
      projectID: envelope.projectID,
      sessionID: envelope.sessionID,
      scope: scan.scope,
      scopeID: scan.scopeID,
      kind: 'FAILURE',
      ...(cmdKey ? { key: cmdKey, value: `exit=${envelope.exitCode ?? 'err'}` } : {}),
      text: summary,
      polarity: 'negative',
      conditions: envelope.sourceRevision ? [`rev:${envelope.sourceRevision}`] : [],
      entities: extractEntities(summary),
      sourceRole: 'tool',
      authority: 'VERIFIED_ARTIFACT',
      evidenceLevel: 'DIRECT',
      observedAt: envelope.observedAt,
      sourceTime: envelope.sourceTime,
      sourceRevision: envelope.sourceRevision,
      sourceIdentity: `${scan.srcId}:failure`,
      evidenceRefs: envelope.evidenceRefs,
      parserReasons: ['TOOL_FAILURE_SUMMARY'],
    },
  ];
}

function buildToolVerificationCandidate(
  envelope: CaptureEnvelope,
  targetBytes: number,
  scan: ToolEvidenceScan,
  runner: { safe: boolean; piped: boolean; baseCmd: string },
  cmdKey: string | undefined,
): ExtractedCandidate | null {
  // Strict ExecutionProof for VERIFICATION:
  // requires executed===true, completed status, explicit exitCode===0, non-truncated output, safe recognized runner command,
  // explicit pass>0, explicit fail===0 (OR verified full zero-fail runner summary line), consistent totals, and zero cancel/bailout.
  const hasExplicitZeroExit = envelope.exitCode === 0;
  const passNum = scan.passCount !== undefined ? Number(scan.passCount) : 0;
  const testsNum = scan.testsCount !== undefined ? Number(scan.testsCount) : undefined;
  const skipNum = scan.skippedCount !== undefined ? Number(scan.skippedCount) : 0;
  const todoNum = scan.todoCount !== undefined ? Number(scan.todoCount) : 0;
  const hasExplicitZeroFail = runner.piped
    ? scan.failCount !== undefined && Number(scan.failCount) === 0 && !scan.firstErrorLine
    : (scan.failCount !== undefined && Number(scan.failCount) === 0) ||
      (scan.failCount === undefined && scan.hasFullZeroFailSummary && !scan.firstErrorLine);
  const totalsConsistent =
    testsNum === undefined ||
    (passNum > 0 && passNum <= testsNum && passNum + skipNum + todoNum === testsNum);
  const hasConsistentCounts =
    passNum > 0 &&
    hasExplicitZeroFail &&
    (scan.cancelledCount === undefined || Number(scan.cancelledCount) === 0) &&
    totalsConsistent &&
    !scan.hasBailoutOrError;

  if (
    envelope.toolStatus !== 'completed' ||
    !hasExplicitZeroExit ||
    envelope.outputTruncated === true ||
    !runner.safe ||
    !hasConsistentCounts
  ) {
    return null;
  }

  const summary = normalizeText(
    `Verification passed${scan.cmd ? ` (${scan.cmd})` : ''}: ${scan.testsCount ? `tests=${scan.testsCount} ` : ''}pass=${scan.passCount} fail=${scan.failCount ?? '0'}${envelope.sourceRevision ? ` @${envelope.sourceRevision}` : ''}`,
  ).slice(0, Math.min(512, targetBytes));
  return {
    namespace: envelope.namespace,
    projectID: envelope.projectID,
    sessionID: envelope.sessionID,
    scope: scan.scope,
    scopeID: scan.scopeID,
    kind: 'VERIFICATION',
    key: cmdKey,
    value: `pass=${scan.passCount},fail=${scan.failCount ?? '0'}`,
    text: summary,
    polarity: 'positive',
    conditions: envelope.sourceRevision ? [`rev:${envelope.sourceRevision}`] : [],
    entities: extractEntities(summary),
    sourceRole: 'tool',
    authority: 'VERIFIED_ARTIFACT',
    evidenceLevel: 'DIRECT',
    observedAt: envelope.observedAt,
    sourceTime: envelope.sourceTime,
    sourceRevision: envelope.sourceRevision,
    sourceIdentity: `${scan.srcId}:verification`,
    evidenceRefs: envelope.evidenceRefs,
    parserReasons: ['TOOL_VERIFICATION_SUMMARY'],
  };
}

function buildToolOutputCandidates(envelope: CaptureEnvelope, targetBytes: number, scan: ToolEvidenceScan, rawOutput: string): ExtractedCandidate[] {
  const isFailed = typeof envelope.exitCode === 'number' && Number.isFinite(envelope.exitCode) && envelope.exitCode !== 0;
  const runner = parseVerificationRunner(scan.cmd);
  const cmdKey = verificationCommandKey(runner.baseCmd || scan.cmd);
  if (isFailed) {
    if (isBenignSearchNoMatchExit(scan.cmd, envelope.exitCode, rawOutput)) return [];
    return buildToolFailureCandidate(envelope, targetBytes, scan, cmdKey);
  }
  const verified = buildToolVerificationCandidate(envelope, targetBytes, scan, runner, cmdKey);
  return verified ? [verified] : [];
}

function extractToolEvidence(envelope: CaptureEnvelope, targetBytes: number): ExtractedCandidate[] {
  if (!passesToolEvidenceGate(envelope)) return [];

  const raw = typeof envelope.content === 'string' ? envelope.content.slice(0, MAX_EXTRACT_INPUT_CHARS) : '';
  const cmd = typeof envelope.command === 'string' ? normalizeText(envelope.command).slice(0, 200) : '';
  const lines = raw.split(/\r?\n/);
  const scope: MemoryScope = 'project';
  const scopeID = envelope.projectID;
  const srcId = envelope.eventID ?? `${envelope.sessionID}:tool:${envelope.messageID ?? ''}:${envelope.callID ?? ''}`;

  let testsCount: string | undefined;
  let passCount: string | undefined;
  let failCount: string | undefined;
  let skippedCount: string | undefined;
  let todoCount: string | undefined;
  let cancelledCount: string | undefined;
  let firstErrorLine: string | undefined;
  let hasBailoutOrError = false;
  let hasFullZeroFailSummary = false;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 60); i--) {
    const l = lines[i].trim();
    if (!l) continue;
    if (FAKE_RUNNER_OUTPUT_RE.test(l)) hasBailoutOrError = true;
    if (FULL_ZERO_FAIL_SUMMARY_RE.test(l) && !/\b(?:fail|failed|error|errors)\b/i.test(l.replace(/\b0\s+failed\b/i, ''))) {
      hasFullZeroFailSummary = true;
    }
    const mTests = /(?:ℹ\s*)?tests\s+(\d+)/i.exec(l);
    if (mTests && !testsCount) testsCount = mTests[1];
    const mPass = /(?:ℹ\s*)?(?:pass|passed)\s+(\d+)|(\d+)\s+pass(?:ed|ing)?\b/i.exec(l);
    if (mPass && !passCount) passCount = mPass[1] ?? mPass[2];
    const mFail = /(?:ℹ\s*)?(?:fail|failed)\s+(\d+)|(\d+)\s+fail(?:ed|ing)?\b/i.exec(l);
    if (mFail && !failCount) failCount = mFail[1] ?? mFail[2];
    const mSkip = /(?:ℹ\s*)?(?:skipped|skip)\s+(\d+)|(\d+)\s+skipped\b/i.exec(l);
    if (mSkip && !skippedCount) skippedCount = mSkip[1] ?? mSkip[2];
    const mTodo = /(?:ℹ\s*)?todo\s+(\d+)/i.exec(l);
    if (mTodo && !todoCount) todoCount = mTodo[1];
    const mCancel = /(?:ℹ\s*)?cancelled\s+(\d+)/i.exec(l);
    if (mCancel && !cancelledCount) cancelledCount = mCancel[1];
    const isZeroFailCountLine = /^(?:ℹ\s*)?(?:fail(?:ed)?\s+0|0\s+fail(?:ed)?)\b/i.test(l) || FULL_ZERO_FAIL_SUMMARY_RE.test(l);
    if (!firstErrorLine && !isZeroFailCountLine && /\b(?:error|TS\d{4}|ERR_[A-Z0-9_]+|FAIL|AssertionError|permission denied)\b/i.test(l)) {
      // Scrub secrets BEFORE truncating so truncation can never split a secret/JWT/URL credential.
      const scrubbed = redactSecrets(l);
      if (scrubbed !== l) return [];
      firstErrorLine = l.slice(0, 240);
    }
  }

  const scan: ToolEvidenceScan = {
    scope, scopeID, srcId, cmd, testsCount, passCount, failCount, skippedCount,
    todoCount, cancelledCount, firstErrorLine, hasBailoutOrError, hasFullZeroFailSummary,
  };
  return buildToolOutputCandidates(envelope, targetBytes, scan, raw);
}

export function extractCandidates(
  envelope: CaptureEnvelope,
  opts?: { recordTargetBytes?: number },
): ExtractedCandidate[] {
  const targetBytes = Math.max(256, Math.min(4096, opts?.recordTargetBytes ?? DEFAULT_RECORD_TARGET_BYTES));
  if (envelope.rawSecretFlag === true) return [];
  if (envelope.kind === 'tool-evidence') {
    return extractToolEvidence(envelope, targetBytes);
  }
  if (typeof envelope.content !== 'string' || !envelope.content.trim()) return [];
  const envelopeTruncated = envelope.truncated === true || envelope.content.length > MAX_EXTRACT_INPUT_CHARS;
  const bounded = envelope.content.slice(0, MAX_EXTRACT_INPUT_CHARS);
  const { prose, quotedSegments, codeBlocks } = stripFencedCodeAndQuotes(bounded);
  if (!prose) return [];

  const baseSrcId =
    envelope.eventID ??
    `${envelope.sessionID}:${envelope.kind}:${envelope.messageID ?? ''}:${envelope.ordinal ?? 0}`;

  // Short approval check runs ONLY when the entire unstripped user message (no quotes/code) is a short approval without '?'.
  const normWhole = normalizeText(prose);
  if (isShortApprovalEnvelope(envelope, quotedSegments, codeBlocks, normWhole)) {
    return [buildShortApprovalCandidate(envelope, baseSrcId, normWhole)];
  }

  const reportCandidate = extractFinalReportCandidate(prose, envelope, baseSrcId, targetBytes);
  if (reportCandidate) {
    return [reportCandidate];
  }

  const units = splitUnits(prose, targetBytes);
  const candidates: ExtractedCandidate[] = [];
  let unitIdx = 0;

  for (const unit of units) {
    if (candidates.length >= MAX_CANDIDATES_PER_ENVELOPE) break;
    const candidate = buildUnitCandidate(envelope, unit, baseSrcId, unitIdx, envelopeTruncated);
    if (candidate === null || candidate === 'skip') continue;
    candidates.push(candidate);
    unitIdx += 1;
  }

  return candidates;
}

interface UnitClassification {
  readonly kind: MemoryKind;
  readonly authority: Authority;
  readonly evidenceLevel: EvidenceLevel;
  readonly isProposal: boolean;
  readonly parserReasons: string[];
}

const SKIP_UNIT = 'skip' as const;

function isShortApprovalEnvelope(
  envelope: CaptureEnvelope,
  quotedSegments: readonly string[],
  codeBlocks: readonly string[],
  normWhole: string,
): boolean {
  return envelope.kind === 'user-delivered' &&
    envelope.role === 'user' &&
    !envelope.isSynthetic &&
    quotedSegments.length === 0 &&
    codeBlocks.length === 0 &&
    normWhole.length <= 64 &&
    SHORT_APPROVAL_RE.test(foldCanonical(normWhole));
}

function buildShortApprovalCandidate(envelope: CaptureEnvelope, baseSrcId: string, text: string): ExtractedCandidate {
  return {
    namespace: envelope.namespace,
    projectID: envelope.projectID,
    sessionID: envelope.sessionID,
    scope: 'session',
    scopeID: envelope.sessionID,
    kind: 'DECISION',
    text,
    rawQuote: text,
    polarity: 'positive',
    conditions: [],
    entities: [],
    sourceRole: 'user',
    authority: 'USER_EXPLICIT',
    evidenceLevel: 'DIRECT',
    observedAt: envelope.observedAt,
    sourceTime: envelope.sourceTime,
    sourceRevision: envelope.sourceRevision,
    isShortApproval: true,
    sourceIdentity: `${baseSrcId}:0`,
    evidenceRefs: envelope.evidenceRefs,
    parserReasons: ['USER_SHORT_APPROVAL'],
  };
}

function classifyUserUnit(
  unquoted: string,
  lower: string,
  intent: IntentClass,
): UnitClassification | typeof SKIP_UNIT | null {
  // Questions, inline quotes, examples, and hypotheticals NEVER become USER_EXPLICIT directives.
  if (intent === 'QUESTION' || intent === 'QUOTE_EXAMPLE' || intent === 'HYPOTHETICAL' || intent === 'AMBIGUOUS') {
    return SKIP_UNIT;
  }
  const parserReasons: string[] = [];
  let kind: MemoryKind | null = null;
  if (intent === 'REVOCATION') {
    kind = 'CONSTRAINT';
    parserReasons.push('USER_REVOCATION_SIGNAL');
  } else if (USER_CONSTRAINT_RE.test(lower)) {
    kind = 'CONSTRAINT';
    parserReasons.push('USER_CONSTRAINT_SIGNAL');
  } else if (USER_PREFERENCE_RE.test(lower)) {
    kind = 'PREFERENCE';
    parserReasons.push('USER_PREFERENCE_SIGNAL');
  } else if (USER_DECISION_RE.test(lower)) {
    kind = 'DECISION';
    parserReasons.push('USER_DECISION_SIGNAL');
  } else if (SAFE_CONFIG_KEY_RE.test(unquoted)) {
    kind = 'DECISION';
    parserReasons.push('USER_CONFIG_SIGNAL');
  }
  if (!kind) return null;
  return { kind, authority: 'USER_EXPLICIT', evidenceLevel: 'DIRECT', isProposal: false, parserReasons };
}

function classifyAssistantUnit(text: string, entities: readonly string[]): UnitClassification | null {
  const lowerFull = foldCanonical(text);
  // Assistant text NEVER gets USER_EXPLICIT authority, even if it claims "user approved" or "per user approval".
  // String anchors (file:line / TS1234) are NOT proof: assistant claims stay REPORTED until corroborated by real artifact join.
  if (FAKE_APPROVAL_RE.test(lowerFull)) {
    return { kind: 'OBSERVATION', authority: 'AGENT_OBSERVATION', evidenceLevel: 'REPORTED', isProposal: false, parserReasons: ['ASSISTANT_UNVERIFIED_APPROVAL_CLAIM'] };
  }
  if (ASSISTANT_LESSON_RE.test(lowerFull) && !IN_PROGRESS_DIAGNOSTIC_RE.test(lowerFull)) {
    return { kind: 'LESSON', authority: 'AGENT_OBSERVATION', evidenceLevel: 'REPORTED', isProposal: false, parserReasons: ['ASSISTANT_LESSON_SIGNAL'] };
  }
  if (ASSISTANT_ARCH_RE.test(lowerFull) && !IN_PROGRESS_DIAGNOSTIC_RE.test(lowerFull)) {
    return { kind: 'ARCHITECTURE', authority: 'AGENT_OBSERVATION', evidenceLevel: 'REPORTED', isProposal: false, parserReasons: ['ASSISTANT_ARCH_SIGNAL'] };
  }
  if (ASSISTANT_PROPOSAL_RE.test(lowerFull)) {
    return { kind: 'DECISION', authority: 'AGENT_PROPOSAL', evidenceLevel: 'REPORTED', isProposal: true, parserReasons: ['ASSISTANT_PROPOSAL_SIGNAL'] };
  }
  if (ASSISTANT_WORKING_RE.test(lowerFull)) {
    return { kind: 'WORKING_STATE', authority: 'AGENT_OBSERVATION', evidenceLevel: 'REPORTED', isProposal: false, parserReasons: ['ASSISTANT_WORKING_STATE'] };
  }
  if (entities.length >= 2) {
    return { kind: 'REFERENCE', authority: 'AGENT_OBSERVATION', evidenceLevel: 'REPORTED', isProposal: false, parserReasons: ['ASSISTANT_ENTITY_REFERENCE'] };
  }
  return null;
}

function classifySyntheticUnit(): UnitClassification {
  return { kind: 'OBSERVATION', authority: 'UNTRUSTED_EXTERNAL', evidenceLevel: 'UNKNOWN', isProposal: false, parserReasons: ['SYNTHETIC_MESSAGE'] };
}

function classifyUnit(
  envelope: CaptureEnvelope,
  text: string,
  unquoted: string,
  lower: string,
  intent: IntentClass,
  entities: readonly string[],
): UnitClassification | typeof SKIP_UNIT | null {
  if (envelope.kind === 'user-delivered' && envelope.role === 'user' && !envelope.isSynthetic) {
    return classifyUserUnit(unquoted, lower, intent);
  }
  if (envelope.kind === 'assistant-text' && envelope.role === 'assistant') {
    return classifyAssistantUnit(text, entities);
  }
  if (envelope.isSynthetic) return classifySyntheticUnit();
  return null;
}

function buildUnitCandidate(
  envelope: CaptureEnvelope,
  unit: { text: string; refOnly: boolean },
  baseSrcId: string,
  unitIdx: number,
  envelopeTruncated: boolean,
): ExtractedCandidate | typeof SKIP_UNIT | null {
  const text = normalizeText(unit.text);
  if (text.length < 8) return SKIP_UNIT;
  const unquoted = normalizeText(maskInlineQuotesAndCode(text));
  const lower = foldCanonical(unquoted);
  const intent = classifyIntent(text, unquoted);
  const polarity = detectPolarity(unquoted);
  const conditions = extractConditions(unquoted);
  const entities = extractEntities(text);
  const { scope, scopeID } = inferScope(unquoted, envelope.sessionID, envelope.projectID);
  const classification = classifyUnit(envelope, text, unquoted, lower, intent, entities);
  if (classification === SKIP_UNIT || classification === null) return classification;

  const { kind, authority, evidenceLevel, isProposal, parserReasons } = classification;
  const { key, value } = inferTypedKeyValue(unquoted, text, kind, polarity, intent);
  const isRefOnly = unit.refOnly || envelopeTruncated;
  if (isRefOnly) parserReasons.push('OVERSIZED_UNIT_REF_ONLY');

  return {
    namespace: envelope.namespace,
    projectID: envelope.projectID,
    sessionID: envelope.sessionID,
    scope,
    scopeID,
    kind,
    intent,
    ...(key ? { key } : {}),
    ...(value ? { value } : {}),
    text,
    rawQuote: text.slice(0, 240),
    polarity,
    conditions,
    entities,
    sourceRole: envelope.role,
    authority,
    evidenceLevel,
    observedAt: envelope.observedAt,
    sourceTime: envelope.sourceTime,
    sourceRevision: envelope.sourceRevision,
    ...(isProposal ? { isProposal: true } : {}),
    ...(isRefOnly ? { refOnly: true } : {}),
    sourceIdentity: `${baseSrcId}:${unitIdx}`,
    evidenceRefs: envelope.evidenceRefs,
    parserReasons,
  };
}

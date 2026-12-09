// Shared, dependency-free diagnostic predicates and semantic manifest. All regexes are linear/bounded.
export const MAX_LINE: number = 2000;

export const SECURITY = /\b(?:CVE-\d{4}-\d{4,7}|GHSA(?:-[a-z0-9]{4}){3}|(?:critical|high)\s+severity|vulnerab\w{0,12})\b/i;

export const DENIED = /\b(?:permission denied|access denied|EACCES|EPERM)\b/i;

export const FAILURE = /\b(?:error|failed|failure|fatal|panic|exception|assertionerror|traceback|segmentation fault|unhandled rejection|timed out|timeout|interrupted|killed|cancelled|canceled|terminated|permission denied|access denied|security|vulnerab\w{0,12}|critical|CVE-\d{4}-\d{4,7}|GHSA(?:-[a-z0-9]{4}){3}|EACCES|EPERM)\b|\berror TS\d{4,5}\b|\bE\d{3,4}\b|\bFAIL\b|(?:^|\s)[✗✘✖✕❌]|^\s*×(?=\s)/i;

export const WARNING = /\b(?:warn(?:ing)?s?|deprecated|deprecation)\b/i;

export const CODE = /\b(?:TS\d{4,5}|[EFW]\d{3,4})\b/;

export const ANCHOR = /[\w.@~-]{1,100}(?:[\\/][\w.@~+-]{1,100}){1,30}:\d{1,7}(?::\d{1,5})?/;

export const STACK = /^\s{0,20}(?:at [^\n]{1,300}:\d{1,7}(?::\d{1,5})?\)?\s*$|File "[^"\n]{1,300}", line \d{1,7}|Caused by:|The above exception was the direct cause|During handling of the above exception)/;

export const SUMMARY = /^\s{0,20}(?:Tests?:\s{1,12}\d|Test Suites?:\s{1,12}\d|Test Files\s{1,12}\d|Ran \d{1,7} tests?\b|\d{1,7} (?:passing|failing|passed|failed|tests? (?:passed|failed))\b|=+ .{0,200}\b(?:passed|failed|error|errors)\b.{0,200}=+\s*$|test result:|# (?:pass|fail|tests) \d|Found \d{1,7} errors?\b|Build (?:succeeded|failed)\b|BUILD (?:SUCCESSFUL|FAILED)\b|Checked \d{1,7} files?\b|added \d{1,7} packages?\b|up to date,? audited|\d{1,7} (?:vulnerabilit(?:y|ies)|packages? (?:are )?looking for funding))/i;

export const SUCCESS_ROW = /^\s{0,20}(?:[✓✔√]|ok\b|PASS\b)/;

// Broader progress-style summary matcher shared by terminal/filter/family heuristics.
// Canonical SUMMARY above stays strict for manifest classification; this one also
// accepts reducer-style rows ("finished", "done", "N passed") used by CLI tools.
export const SUMMARY_LOOSE = /(?:^\s*(?:Test Files|Test Suites:|Tests|Ran|BUILD\s+(?:SUCCESSFUL|FAILED)|Found\s+\d+\s+errors?|Checked\s+\d+\s+files?|Code style|Successfully installed|Installed\s+\d+\s+packages?|=+\s*\d+\s+(?:passed|failed)|exit\s*(?:code|status)|finished|completed|success|done)\b|\b\d+\s+(?:passed|failed|skipped|errors?|warnings?)\b)/im;

const EXIT = /^\s{0,20}(?:\[?Process exited with code (-?\d{1,5})\]?|exit code:?\s{0,3}(-?\d{1,5})|exited with (?:code|status) (-?\d{1,5}))\b/im;
const EXIT_LINE = /^\s{0,20}\[?(?:Process exited with code|exit code:?|exited with (?:code|status))\s{0,3}(-?\d{1,5})\b/i;

export type DiagnosticKind =
  | 'security'
  | 'denied'
  | 'exit'
  | 'error'
  | 'stack'
  | 'warning'
  | 'summary'
  | 'code'
  | 'anchor'
  | 'none';

export interface DiagnosticManifest {
  totalLines: number;
  errorCount: number;
  warningCount: number;
  stackCount: number;
  summaryCount: number;
  securityCount: number;
  deniedCount: number;
  exitCodes: number[];
  importantLines: string[];
  truncatedScan: boolean;
  hasFailure: boolean;
}

const cut = (s: unknown): string => (typeof s === 'string' && s.length > MAX_LINE ? s.slice(0, MAX_LINE) : String(s ?? ''));

export function isSuccessRow(line: unknown): boolean {
  return SUCCESS_ROW.test(cut(line));
}

export function classifyDiagnosticLine(line: unknown): DiagnosticKind {
  const l = cut(line);
  if (!l || !l.trim()) return 'none';
  if (SECURITY.test(l)) return 'security';
  if (DENIED.test(l)) return 'denied';
  if (EXIT_LINE.test(l)) return 'exit';
  if (STACK.test(l)) return 'stack';
  if (SUMMARY.test(l)) return 'summary';
  if (FAILURE.test(l)) return 'error';
  if (WARNING.test(l)) return 'warning';
  if (CODE.test(l)) return 'code';
  if (ANCHOR.test(l)) return 'anchor';
  return 'none';
}

export function isDiagnosticLine(line: unknown): boolean {
  const l = cut(line);
  return FAILURE.test(l) || WARNING.test(l) || STACK.test(l) || ANCHOR.test(l) || CODE.test(l);
}

export function isImportantLine(line: unknown): boolean {
  const l = cut(line);
  return isDiagnosticLine(l) || SUMMARY.test(l) || EXIT_LINE.test(l);
}

export function extractDiagnosticManifest(
  text: unknown,
  opts: { maxLines?: number; maxImportant?: number; excludeSuccessAnchors?: boolean } = {},
): DiagnosticManifest {
  const s = String(text ?? '');
  const maxLines = typeof opts.maxLines === 'number' && opts.maxLines > 0 ? Math.min(50000, Math.floor(opts.maxLines)) : 20000;
  const maxImportant = typeof opts.maxImportant === 'number' && opts.maxImportant > 0 ? Math.min(10000, Math.floor(opts.maxImportant)) : 400;
  const excludeSuccessAnchors = opts.excludeSuccessAnchors === true;

  const manifest: DiagnosticManifest = {
    totalLines: 0,
    errorCount: 0,
    warningCount: 0,
    stackCount: 0,
    summaryCount: 0,
    securityCount: 0,
    deniedCount: 0,
    exitCodes: [],
    importantLines: [],
    truncatedScan: false,
    hasFailure: false,
  };
  const seenImportant = new Set<string>();
  let start = 0;
  while (start <= s.length) {
    if (manifest.totalLines >= maxLines) {
      manifest.truncatedScan = true;
      break;
    }
    let end = s.indexOf('\n', start);
    if (end < 0) end = s.length;
    manifest.totalLines++;
    const line = s.slice(start, Math.min(end, start + MAX_LINE));
    start = end + 1;
    const trimmed = line.trim();
    if (!trimmed) continue;

    const kind = classifyDiagnosticLine(line);
    if (kind === 'none') continue;
    if (kind === 'anchor' && excludeSuccessAnchors && SUCCESS_ROW.test(line)) continue;

    if (kind === 'security') { manifest.securityCount++; manifest.hasFailure = true; }
    else if (kind === 'denied') { manifest.deniedCount++; manifest.hasFailure = true; }
    else if (kind === 'exit') {
      const m = EXIT_LINE.exec(line);
      if (m) {
        const code = Number(m[1]);
        manifest.exitCodes.push(code);
        if (code !== 0) manifest.hasFailure = true;
      }
    } else if (kind === 'error' || kind === 'code') {
      manifest.errorCount++;
      if (kind === 'error' || /\b(?:TS\d{4,5}|E\d{3,4})\b/.test(line)) manifest.hasFailure = true;
    } else if (kind === 'warning') {
      manifest.warningCount++;
    } else if (kind === 'stack') {
      manifest.stackCount++;
    } else if (kind === 'summary') {
      manifest.summaryCount++;
      if (/\b[1-9]\d*\s+(?:failed|errors?|failing)\b|\bBUILD\s+FAILED\b|\bFound\s+[1-9]\d*\s+errors?\b/i.test(line)) {
        manifest.hasFailure = true;
      }
    }

    if (!seenImportant.has(trimmed)) {
      if (manifest.importantLines.length >= maxImportant) {
        manifest.truncatedScan = true;
      } else {
        seenImportant.add(trimmed);
        manifest.importantLines.push(trimmed);
      }
    }
  }
  return manifest;
}

export function manifestPreserved(
  before: DiagnosticManifest,
  afterText: string,
  opts: { failClosedOnOverflow?: boolean } = {},
): boolean {
  if (!before || typeof afterText !== 'string') return false;
  if (opts.failClosedOnOverflow && before.truncatedScan) return false;
  for (const line of before.importantLines) {
    if (!afterText.includes(line)) return false;
  }
  if (before.exitCodes.length > 0) {
    const afterManifest = extractDiagnosticManifest(afterText, { maxLines: 5000, maxImportant: 50 });
    for (const code of before.exitCodes) {
      if (!afterManifest.exitCodes.includes(code)) return false;
    }
  }
  return true;
}

function scan(text: unknown, re: RegExp, maxLines: number = 20000): boolean {
  const s = String(text ?? '');
  let start = 0, n = 0;
  while (start <= s.length && n++ < maxLines) {
    let end = s.indexOf('\n', start);
    if (end < 0) end = s.length;
    if (re.test(s.slice(start, Math.min(end, start + MAX_LINE)))) return true;
    start = end + 1;
  }
  return false;
}

export function hasFailureText(text: unknown): boolean {
  return scan(text, FAILURE);
}

export function hasSummaryText(text: unknown): boolean {
  return scan(text, SUMMARY);
}

export function isExitNotice(text: unknown): boolean {
  return scan(text, EXIT_LINE);
}

export function parseExitCode(text: unknown): number | null {
  const s = String(text ?? '');
  const tail = s.length > 20000 ? s.slice(-20000) : s;
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = EXIT.exec(cut(lines[i]));
    if (m) return Number(m[1] ?? m[2] ?? m[3]);
  }
  return null;
}

export function hasNonZeroExitCode(text: unknown): boolean {
  const s = String(text ?? '');
  const tail = s.length > 20000 ? s.slice(-20000) : s;
  for (const line of tail.split('\n')) {
    const m = EXIT.exec(cut(line));
    if (m && Number(m[1] ?? m[2] ?? m[3]) !== 0) return true;
  }
  return false;
}

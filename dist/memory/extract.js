/**
 * Bounded O(n) multilingual (TR/EN/mixed) candidate extractor.
 * Extracts typed memory candidates with exact source evidence while isolating
 * fenced code blocks (CommonMark fence-length safe), blockquotes, and noisy tool output logs.
 */
import { createHash } from 'node:crypto';
import { redactSecrets } from "../redact.js";
import { classifyIntent, detectPolarity, extractConditions, extractEntities, foldCanonical, foldLocaleSafe, maskInlineQuotesAndCode, normalizeText, stripFencedCodeAndQuotes, turkishLower, } from "./normalize.js";
export { normalizeText, turkishLower, foldLocaleSafe, foldCanonical, stripFencedCodeAndQuotes, detectPolarity, classifyIntent };
const MAX_EXTRACT_INPUT_CHARS = 65_536;
const MAX_CANDIDATES_PER_ENVELOPE = 12;
const DEFAULT_RECORD_TARGET_BYTES = 2048;
// Explicitly forbid '?' so questioning replies ("ok?", "evet?") never trigger approval correlation.
// Matched against foldCanonical() (İ/I/ı -> i) so uppercase and lowercase Turkish match symmetrically.
const SHORT_APPROVAL_RE = /^(?:evet|tamam|uygula|onay|onayliyorum|devam(?:\s+et)?|olur|yes|ok|okay|approved|go\s+ahead|proceed|lgtm|do\s+it|apply(?:\s+it)?)(?:\s+(?:uygula|devam|lütfen|please|now))?[.!]*$/u;
const USER_CONSTRAINT_RE = /(?:^|[^\p{L}\p{N}_])(bundan\s+sonra|asla|yalnizca|yapilmayacak|yapilamaz|yapma|yapmayin|yasak|olmadan\s+\S+\s+yok|dokunma|değiştirme|degistirme|from\s+now\s+on|never|must\s+not|do\s+not|don['’]t|only\s+with|without\s+(?:explicit\s+)?approval|forbidden|prohibited|must\s+always|always\s+(?:keep|use|run|preserve|verify|require|enforce|check|ensure))(?=$|[^\p{L}\p{N}_])/u;
const USER_PREFERENCE_RE = /(?:^|[^\p{L}\p{N}_])(türkçe\s+(?:yaz|olsun|konuş|raporla)|ingilizce\s+(?:yaz|olsun|konuş|raporla)|rapor(?:lar|lari)?\s+.*(?:türkçe|ingilizce)|tercih(?:im|imiz)?|her\s+zaman\s+.*(?:kisa|özet|türkçe|ingilizce)|prefer|preference|always\s+respond|keep\s+(?:responses|output)\s+(?:concise|short|brief))(?=$|[^\p{L}\p{N}_])/u;
const USER_DECISION_RE = /(?:^|[^\p{L}\p{N}_])(onayliyorum|kararimiz|karar\s+verdik|bu\s+yaklaşimi\s+seçelim|bu\s+yaklasimi\s+secelim|approved|we\s+decided|decision:|let['’]s\s+go\s+with|adopt\s+)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_LESSON_RE = /(?:^|[^\p{L}\p{N}_])(lesson:|ders:|root\s+cause:|kök\s+neden:|instead\s+of|yerine\s+.*kullan|causes?\s+(?:a\s+)?(?:typecheck|compile|runtime|test)\s+error|hatasina\s+yol\s+aç|gotcha:|pitfall:)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_ARCH_RE = /(?:^|[^\p{L}\p{N}_])(architecture:|mimari:|invariant:|contract:|sözleşme:|boundary:|single\s+source\s+of\s+truth)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_PROPOSAL_RE = /(?:^|[^\p{L}\p{N}_])(we\s+can\s+adopt|öneri(?:m|yoruz)?|proposal:|recommended\s+approach|plan:|should\s+we\s+|uygulayalim\s+mi|ister\s+misin)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_WORKING_RE = /(?:^|[^\p{L}\p{N}_])(worker\s+(?:bekleniyor|çalişiyor|calisiyor|running)|in\s+progress|waiting\s+for|next\s+step:|sonraki\s+adim:)(?=$|[^\p{L}\p{N}_])/u;
const FAKE_APPROVAL_RE = /(?:^|[^\p{L}\p{N}_])(user\s+approved|user-approved|per\s+user\s+approval|as\s+approved\s+by\s+(?:the\s+)?user|with\s+user\s+approval|kullanici\s+onayladi|kullanici\s+onayiyla|onaylandi\s+olarak\s+işaret|onaylandi\s+olarak\s+isaret)(?=$|[^\p{L}\p{N}_])/u;
const SAFE_CONFIG_KEY_RE = /\b(maxTokens|pruneAt|contextWindowCap|cacheTtlMs|pruneSubagents|autoCompact|retentionDays|allowCrossProjectSearch|pruneDelegationBriefs)\s*[:=]\s*("?[A-Za-z0-9_./%-]{1,32}"?)(?=$|[\s,.;)!?])/u;
const FINAL_REPORT_HEADING_RE = /^#{2,3}\s+(?:(?:resmi\s+)?(?:oda\s+)?karar\w*|uygulama|sonuç|sonuc|özet|ozet|değişiklikler|degisiklikler|bulgular|doğrulama|dogrulama|mimari|etki|kapsam|summary|implementation|changes|decision\w*|findings|verification|results?|outcome|architecture|root\s+cause|deliverables|audit|[a-z]\d+(?:\s*[-–—:/]\s*\S+)|(?:phase|wave|sprint|cluster)\s+\d+)/iu;
const FINAL_REPORT_COMPLETION_RE = /(?:^|[^\p{L}\p{N}_])(tamamlandi|uygulandi|çözüldü|cozuldu|kapatildi|completed|finished|implemented|resolved|fixed|settled)(?=$|[^\p{L}\p{N}_])/u;
const DELEGATION_HANDOFF_OPENING_RE = /(?:^|[^\p{L}\p{N}_])(devredildi|devrediliyor|atandi|delegated|dispatched|handed\s+off|assigned\s+to|başlatildi|baslatildi|düzeltmeye\s+verildi|duzeltmeye\s+verildi)(?=$|[^\p{L}\p{N}_])/u;
const VERIFIED_CLOSURE_RE = /(?:^|[^\p{L}\p{N}_])(doğrulandi|dogrulandi|kapatildi|verified|closed|merged|pushed|released|commit\s+ve\s+push)(?=$|[^\p{L}\p{N}_])/u;
const TRANSIENT_PROGRESS_RE = /(?:^|[^\p{L}\p{N}_])(beklemeye\s+devam|çaliştiriyorum|calistiriyorum|çalişiyor|calisiyor|başlatiyorum|baslatiyorum|doğruluyorum|dogruluyorum|oluşturuyorum|olusturuyorum|okuyorum|inceliyorum|bekliyorum|waiting\s+for|running\s+in\s+parallel|starting\s+now|checking\s+now|verifying\s+now)(?=$|[^\p{L}\p{N}_])/u;
const IN_PROGRESS_DIAGNOSTIC_RE = /(?:^|[^\p{L}\p{N}_])(değerlendiriyorum|degerlendiriyorum|bakiyorum|inceliyorum|kontrol\s+ediyorum|araştiriyorum|arastiriyorum|bekliyorum|çaliştiriyorum|calistiriyorum|okuyorum|investigating|checking|looking\s+into|evaluating|waiting\s+for)(?=$|[^\p{L}\p{N}_])/u;
const ANY_MD_HEADING_RE = /^#{2,3}\s+(.+)$/;
const NUMBERED_BOLD_HEADING_RE = /^\*\*(\d+\s*[-–—:.)]\s*\S[^*]{0,95})\*\*:?$/u;
const TITLE_BOLD_HEADING_RE = /^\*\*([^*!?.\r\n]{4,64})\*\*:?$/u;
const MD_TABLE_SEPARATOR_RE = /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/;
const REPORT_LESSON_SIGNAL_RE = /(?:^|[^\p{L}\p{N}_])(bulgular|karar|counterexample|falsif|unresolved|root\s+cause|kök\s+neden|findings|audit|lesson|ders)(?=$|[^\p{L}\p{N}_])/u;
const REPORT_IMPL_SIGNAL_RE = /(?:^|[^\p{L}\p{N}_])(uygulama|implementation|changes|değişiklikler|degisiklikler|implemented|uygulandi)(?=$|[^\p{L}\p{N}_])/u;
const SHELL_TOOL_NAMES = new Set(['shell', 'bash']);
const UNSAFE_RUNNER_SHELL_META_RE = /[|&;<>`]|(?:\$\()/;
const LEADING_SAFE_CD_RE = /^cd\s+(?:'[^'\r\n;|$`&<>]+?'|"[^"\r\n;|$`&<>]+?"|[A-Za-z0-9_./:@~-]+)\s*&&\s*/;
const HARMLESS_STDERR_MERGE_RE = /\s+2>&1(?=\s|$|\|)/g;
const SAFE_TRAILING_PIPE_FILTER_RE = /^(?:tail(?:\s+(?:-n\s*\d+|-\d+))?|grep(?:\s+(?:-[EFiwoq]+|--extended-regexp|--fixed-strings|--ignore-case))*\s+(?:'[^']{1,240}'|"[^"]{1,240}"|[^\s|&;<>`$()]{1,120})|rg(?:\s+(?:-[Fiwoq]+|--fixed-strings|--ignore-case))*\s+(?:'[^']{1,240}'|"[^"]{1,240}"|[^\s|&;<>`$()]{1,120}))$/;
const INVERTED_FILTER_FLAG_RE = /(?:^|\s)(?:-[A-Za-z]*v[A-Za-z]*|--invert-match)(?=\s|$)/;
const RECOGNIZED_VERIFICATION_RUNNER_RE = /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*)(?:(?:npx|pnpx|bunx|uv\s+run|poetry\s+run)\s+)?(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|typecheck|build|lint)\b|node\s+--test\b|(?:vitest|jest|pytest|mocha|ava|tap|tsc|eslint|biome|ruff|mypy|oxlint)\b|cargo\s+(?:test|check)\b|go\s+test\b|dotnet\s+test\b|mvn\s+test\b|gradle\s+test\b)/i;
const FAKE_RUNNER_OUTPUT_RE = /\b(?:Bail out!|bailing out|AssertionError|UNHANDLED|FATAL ERROR|aborted|timed out|timeout|SIGKILL|SIGTERM|interrupted)\b/i;
const FULL_ZERO_FAIL_SUMMARY_RE = /(?:^=+\s+\d+\s+passed(?:,\s+\d+\s+(?:skipped|xfailed|warnings?|deselected))*\s+in\s+\d+(?:\.\d+)?s\s*=+$|^test result:\s*ok\.\s+\d+\s+passed;\s+0\s+failed\b|^Tests\s+\d+\s+passed\s+\(\d+\)$)/i;
const APPROVAL_EXCEPTION_RE = /(?:açik\s+onay\s+olmadan|acik\s+onay\s+olmadan|onay\s+olmadan|onaysiz|without\s+(?:explicit\s+)?approval|only\s+with\s+(?:explicit\s+)?approval)/u;
function parseVerificationRunner(cmd) {
    const cleaned = cmd
        .replace(HARMLESS_STDERR_MERGE_RE, '')
        .trim()
        .replace(LEADING_SAFE_CD_RE, '')
        .trim();
    if (!cleaned)
        return { safe: false, piped: false, baseCmd: '' };
    const pipeIdx = cleaned.indexOf('|');
    if (pipeIdx === -1) {
        if (UNSAFE_RUNNER_SHELL_META_RE.test(cleaned))
            return { safe: false, piped: false, baseCmd: '' };
        return { safe: RECOGNIZED_VERIFICATION_RUNNER_RE.test(cleaned), piped: false, baseCmd: cleaned };
    }
    // Allow at most ONE trailing read-only filter pipe (tail or non-inverted grep/rg; never head or multi-pipe).
    const upstream = cleaned.slice(0, pipeIdx).trim();
    const filter = cleaned.slice(pipeIdx + 1).trim();
    if (!upstream || !filter)
        return { safe: false, piped: true, baseCmd: '' };
    if (UNSAFE_RUNNER_SHELL_META_RE.test(upstream))
        return { safe: false, piped: true, baseCmd: '' };
    // Single-quoted literal regex args in grep/rg (e.g. grep -E 'pass|fail') cannot expand or chain in POSIX sh;
    // still reject any unquoted metacharacters or additional pipes outside single quotes.
    const filterUnquoted = filter.replace(/'[^']{0,240}'/g, "''");
    if (UNSAFE_RUNNER_SHELL_META_RE.test(filterUnquoted))
        return { safe: false, piped: true, baseCmd: '' };
    if (INVERTED_FILTER_FLAG_RE.test(filterUnquoted))
        return { safe: false, piped: true, baseCmd: '' };
    if (!SAFE_TRAILING_PIPE_FILTER_RE.test(filter))
        return { safe: false, piped: true, baseCmd: '' };
    return { safe: RECOGNIZED_VERIFICATION_RUNNER_RE.test(upstream), piped: true, baseCmd: upstream };
}
/** Full canonical command digest avoids collisions between long commands differing past 64 chars. */
function verificationCommandKey(cmd) {
    const clean = cmd.trim();
    if (!clean)
        return undefined;
    return `verification.cmd.${createHash('sha256').update(clean).digest('hex').slice(0, 16)}`;
}
function inferLanguagePreference(lower) {
    const hasTr = /(?:türkçe|turkce|turkish)/.test(lower);
    const hasEn = /(?:ingilizce|english)/.test(lower);
    if (!hasTr && !hasEn)
        return undefined;
    if (hasTr && hasEn) {
        // Handle negated or comparative preferences accurately.
        if (/(?:türkçe|turkce|turkish)\s+(?:değil|degil|olmasin|yerine)/.test(lower))
            return 'en';
        if (/(?:ingilizce|english)\s+(?:değil|degil|olmasin|yerine)/.test(lower))
            return 'tr';
        if (/\b(?:prefer|use)\s+english\s+(?:over|instead\s+of)\s+turkish\b/.test(lower))
            return 'en';
        if (/\b(?:prefer|use)\s+turkish\s+(?:over|instead\s+of)\s+english\b/.test(lower))
            return 'tr';
        return undefined;
    }
    if (hasTr)
        return /(?:türkçe|turkce|turkish)\s+(?:değil|degil|olmasin|yazma)/.test(lower) ? undefined : 'tr';
    return /(?:ingilizce|english)\s+(?:değil|degil|olmasin|yazma)/.test(lower) ? undefined : 'en';
}
function inferTypedKeyValue(text, kind, polarity, intent) {
    const lower = foldCanonical(text);
    const cfg = SAFE_CONFIG_KEY_RE.exec(text);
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
        const val = intent === 'REVOCATION'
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
        if (lang)
            return { key: 'user.preference.language', value: lang };
    }
    // English: "use A instead of B" -> A is preferred, B is avoided.
    const enFix = /\b([a-z][A-Za-z0-9_]*\.[a-z][A-Za-z0-9_]*)\b\s+instead\s+of\s+\b([a-z][A-Za-z0-9_]*\.[a-z][A-Za-z0-9_]*)\b/i.exec(text);
    if (enFix) {
        return { key: `schema.field.${enFix[1]}`, value: `use:${enFix[1]}_not:${enFix[2]}` };
    }
    // Turkish: "A yerine B kullan" -> B is preferred, A is avoided!
    const trFix = /\b([a-z][A-Za-z0-9_]*\.[a-z][A-Za-z0-9_]*)\b\s+yerine\s+\b([a-z][A-Za-z0-9_]*\.[a-z][A-Za-z0-9_]*)\b/i.exec(text);
    if (trFix) {
        return { key: `schema.field.${trFix[2]}`, value: `use:${trFix[2]}_not:${trFix[1]}` };
    }
    return {};
}
function inferScope(text, sessionID, projectID) {
    const lower = foldCanonical(text);
    if (/(?:bu\s+(?:sprintte|sprint['’]?te|görevde|gorevde|dalgada)|sadece\s+bu\s+(?:işte|iste|sprintte)|(?:for|in)\s+this\s+(?:task|sprint|wave|micro-sprint|pass))/.test(lower) ||
        /(?:do\s+not|don['’]t|never)\s+touch\s+(?:[dwp]\d+(?:\s*[,/]\s*[dwp]\d+)+|(?:cluster|wave|sprint|phase)\s+[a-z0-9_-]+)/.test(lower)) {
        return { scope: 'task', scopeID: `task:${sessionID}` };
    }
    if (/(?:bu\s+oturumda|for\s+this\s+session|in\s+this\s+session)/.test(lower)) {
        return { scope: 'session', scopeID: sessionID };
    }
    return { scope: 'project', scopeID: projectID };
}
function clipClean(text, maxChars) {
    if (text.length <= maxChars)
        return text;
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
function extractFinalReportCandidate(prose, envelope, baseSrcId, targetBytes) {
    if (envelope.kind !== 'assistant-text' || envelope.role !== 'assistant' || envelope.isSynthetic)
        return null;
    if (prose.length < 240)
        return null;
    const fullFolded = foldCanonical(prose);
    if (FAKE_APPROVAL_RE.test(fullFolded))
        return null;
    const rawLines = prose.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (rawLines.length < 3)
        return null;
    const sections = [];
    let priorityMdCount = 0;
    let boldHeadingCount = 0;
    let bulletCount = 0;
    for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i];
        if (/^(?:[-*•]|\d+[.)])\s+/.test(line))
            bulletCount += 1;
        const mdMatch = ANY_MD_HEADING_RE.exec(line);
        if (mdMatch) {
            const priority = FINAL_REPORT_HEADING_RE.test(line);
            if (priority)
                priorityMdCount += 1;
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
    const openingLine = rawLines.find((l) => !/^#{1,6}\s+/.test(l)) ?? '';
    const openingFolded = foldCanonical(openingLine);
    const hasCompletionOpening = FINAL_REPORT_COMPLETION_RE.test(openingFolded);
    const entities = extractEntities(prose.slice(0, 4096));
    // Reject transient progress chatter and delegation handoffs when there are no structured report headings.
    if (priorityMdCount === 0) {
        if (!hasCompletionOpening)
            return null;
        if (TRANSIENT_PROGRESS_RE.test(openingFolded))
            return null;
        if (DELEGATION_HANDOFF_OPENING_RE.test(openingFolded) && !VERIFIED_CLOSURE_RE.test(openingFolded))
            return null;
        if (bulletCount < 2 && entities.length < 2 && boldHeadingCount < 2)
            return null;
    }
    else if (bulletCount < 1 && rawLines.length < 4) {
        return null;
    }
    const maxSummaryBytes = Math.min(1100, Math.max(384, targetBytes));
    const openingPart = openingLine && !openingLine.endsWith('?') ? normalizeText(clipClean(openingLine, 220)) : '';
    let usedBytes = openingPart ? Buffer.byteLength(openingPart, 'utf8') : 0;
    const summaryParts = [];
    if (openingPart)
        summaryParts.push(openingPart);
    const usableSections = sections.filter((s) => !s.isBold || boldHeadingCount >= 2 || priorityMdCount > 0);
    if (usableSections.length > 0) {
        const denseSections = usableSections.length >= 4;
        const maxBulletsPerSec = denseSections ? 1 : 2;
        const bulletMaxChars = denseSections ? 150 : 175;
        const built = [];
        for (const sec of usableSections) {
            const secBullets = [];
            for (let j = sec.start + 1; j < sec.end && secBullets.length < maxBulletsPerSec; j++) {
                const line = rawLines[j];
                if (/^#{1,6}\s+/.test(line))
                    break;
                if (MD_TABLE_SEPARATOR_RE.test(line))
                    continue;
                const stripped = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
                if (stripped.length < 12)
                    continue;
                secBullets.push(clipClean(stripped, bulletMaxChars));
            }
            if (secBullets.length === 0)
                continue;
            const full = normalizeText(`[${sec.title}] ${secBullets.join('; ')}`);
            const compact = normalizeText(`[${sec.title}] ${secBullets[0]}`);
            if (full)
                built.push({ start: sec.start, priority: sec.priority, full, compact });
        }
        const selected = [];
        const selectedStarts = new Set();
        const trySelect = (item, maxCount) => {
            if (selected.length >= maxCount || selectedStarts.has(item.start))
                return false;
            const sepBytes = openingPart || selected.length > 0 ? 3 : 0; // ' | '
            const fullNeed = sepBytes + Buffer.byteLength(item.full, 'utf8');
            if (usedBytes + fullNeed <= maxSummaryBytes) {
                selected.push({ start: item.start, text: item.full });
                selectedStarts.add(item.start);
                usedBytes += fullNeed;
                return true;
            }
            const compactNeed = sepBytes + Buffer.byteLength(item.compact, 'utf8');
            if (usedBytes + compactNeed <= maxSummaryBytes) {
                selected.push({ start: item.start, text: item.compact });
                selectedStarts.add(item.start);
                usedBytes += compactNeed;
                return true;
            }
            const remaining = maxSummaryBytes - usedBytes - sepBytes;
            if (remaining >= 96) {
                const clipped = normalizeText(clipClean(item.compact, Math.floor(remaining * 0.85)));
                const clippedNeed = sepBytes + Buffer.byteLength(clipped, 'utf8');
                if (clipped.length >= 24 && usedBytes + clippedNeed <= maxSummaryBytes) {
                    selected.push({ start: item.start, text: clipped });
                    selectedStarts.add(item.start);
                    usedBytes += clippedNeed;
                    return true;
                }
            }
            return false;
        };
        // Pass 1: Guarantee matched priority report sections (Verification, Implementation, Findings, etc.).
        for (const item of built) {
            if (item.priority)
                trySelect(item, 4);
        }
        // Pass 2: Fill remaining budget with custom deliverable/numbered sections in document order.
        for (const item of built) {
            if (!item.priority)
                trySelect(item, 6);
        }
        selected.sort((a, b) => a.start - b.start);
        for (const item of selected)
            summaryParts.push(item.text);
    }
    else {
        let added = 0;
        for (const line of rawLines) {
            if (line === openingLine || /^#{1,6}\s+/.test(line) || MD_TABLE_SEPARATOR_RE.test(line))
                continue;
            const stripped = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
            if (stripped.length < 16)
                continue;
            const clean = normalizeText(clipClean(stripped, 200));
            if (!clean)
                continue;
            const sep = summaryParts.length > 0 ? ' | ' : '';
            const need = Buffer.byteLength(sep + clean, 'utf8');
            if (usedBytes + need > maxSummaryBytes)
                break;
            summaryParts.push(clean);
            usedBytes += need;
            added += 1;
            if (added >= 4)
                break;
        }
    }
    const summary = normalizeText(summaryParts.join(' | '));
    if (summary.length < 48)
        return null;
    const isLessonReport = REPORT_LESSON_SIGNAL_RE.test(fullFolded) && !REPORT_IMPL_SIGNAL_RE.test(fullFolded);
    const kind = isLessonReport ? 'LESSON' : 'ARCHITECTURE';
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
function splitUnits(prose, maxBytes) {
    const blocks = prose
        .split(/\n+/)
        .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
        .filter((line) => line.length > 0 && !/^#{1,6}\s+/.test(line));
    const units = [];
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
            }
            else {
                if (current)
                    units.push({ text: current, refOnly: false });
                current = s;
            }
        }
        if (current)
            units.push({ text: current, refOnly: false });
        if (units.length >= MAX_CANDIDATES_PER_ENVELOPE * 2)
            break;
    }
    return units;
}
function extractToolEvidence(envelope, targetBytes) {
    // Strictly allow VERIFIED_ARTIFACT extraction ONLY from verified, actually executed shell tools
    // correlated to a real callID in the same session.
    const toolName = typeof envelope.toolName === 'string' ? envelope.toolName.trim().toLowerCase() : '';
    if (!SHELL_TOOL_NAMES.has(toolName))
        return [];
    if (envelope.executed !== true)
        return [];
    if (envelope.rawSecretFlag === true)
        return [];
    const hasCorrelatedCall = (typeof envelope.callID === 'string' && envelope.callID.trim().length > 0) ||
        envelope.evidenceRefs.some((r) => r.sessionID === envelope.sessionID && typeof r.callID === 'string' && r.callID.trim().length > 0);
    if (!hasCorrelatedCall)
        return [];
    const raw = typeof envelope.content === 'string' ? envelope.content.slice(0, MAX_EXTRACT_INPUT_CHARS) : '';
    const cmd = typeof envelope.command === 'string' ? normalizeText(envelope.command).slice(0, 200) : '';
    const lines = raw.split(/\r?\n/);
    const scope = 'project';
    const scopeID = envelope.projectID;
    const srcId = envelope.eventID ?? `${envelope.sessionID}:tool:${envelope.messageID ?? ''}:${envelope.callID ?? ''}`;
    let testsCount;
    let passCount;
    let failCount;
    let skippedCount;
    let todoCount;
    let cancelledCount;
    let firstErrorLine;
    let hasBailoutOrError = false;
    let hasFullZeroFailSummary = false;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 60); i--) {
        const l = lines[i].trim();
        if (!l)
            continue;
        if (FAKE_RUNNER_OUTPUT_RE.test(l))
            hasBailoutOrError = true;
        if (FULL_ZERO_FAIL_SUMMARY_RE.test(l) && !/\b(?:fail|failed|error|errors)\b/i.test(l.replace(/\b0\s+failed\b/i, ''))) {
            hasFullZeroFailSummary = true;
        }
        const mTests = /(?:ℹ\s*)?tests\s+(\d+)/i.exec(l);
        if (mTests && !testsCount)
            testsCount = mTests[1];
        const mPass = /(?:ℹ\s*)?(?:pass|passed)\s+(\d+)|(\d+)\s+pass(?:ed|ing)?\b/i.exec(l);
        if (mPass && !passCount)
            passCount = mPass[1] ?? mPass[2];
        const mFail = /(?:ℹ\s*)?(?:fail|failed)\s+(\d+)|(\d+)\s+fail(?:ed|ing)?\b/i.exec(l);
        if (mFail && !failCount)
            failCount = mFail[1] ?? mFail[2];
        const mSkip = /(?:ℹ\s*)?(?:skipped|skip)\s+(\d+)|(\d+)\s+skipped\b/i.exec(l);
        if (mSkip && !skippedCount)
            skippedCount = mSkip[1] ?? mSkip[2];
        const mTodo = /(?:ℹ\s*)?todo\s+(\d+)/i.exec(l);
        if (mTodo && !todoCount)
            todoCount = mTodo[1];
        const mCancel = /(?:ℹ\s*)?cancelled\s+(\d+)/i.exec(l);
        if (mCancel && !cancelledCount)
            cancelledCount = mCancel[1];
        const isZeroFailCountLine = /^(?:ℹ\s*)?(?:fail(?:ed)?\s+0|0\s+fail(?:ed)?)\b/i.test(l) || FULL_ZERO_FAIL_SUMMARY_RE.test(l);
        if (!firstErrorLine && !isZeroFailCountLine && /\b(?:error|TS\d{4}|ERR_[A-Z0-9_]+|FAIL|AssertionError|permission denied)\b/i.test(l)) {
            // Scrub secrets BEFORE truncating so truncation can never split a secret/JWT/URL credential.
            const scrubbed = redactSecrets(l);
            if (scrubbed !== l)
                return [];
            firstErrorLine = l.slice(0, 240);
        }
    }
    // Require real executed non-zero shell exitCode for verified FAILURE (never promote unexecuted or tool-wrapper errors).
    const isFailed = typeof envelope.exitCode === 'number' && Number.isFinite(envelope.exitCode) && envelope.exitCode !== 0;
    const runner = parseVerificationRunner(cmd);
    const cmdKey = verificationCommandKey(runner.baseCmd || cmd);
    if (isFailed) {
        const summary = normalizeText(`Tool failure${cmd ? ` (${cmd})` : ''}${typeof envelope.exitCode === 'number' ? ` exit=${envelope.exitCode}` : ''}${firstErrorLine ? `: ${firstErrorLine}` : ''}`).slice(0, Math.min(512, targetBytes));
        if (summary.length < 16)
            return [];
        return [
            {
                namespace: envelope.namespace,
                projectID: envelope.projectID,
                sessionID: envelope.sessionID,
                scope,
                scopeID,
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
                sourceIdentity: `${srcId}:failure`,
                evidenceRefs: envelope.evidenceRefs,
                parserReasons: ['TOOL_FAILURE_SUMMARY'],
            },
        ];
    }
    // Strict ExecutionProof for VERIFICATION:
    // requires executed===true, completed status, explicit exitCode===0, non-truncated output, safe recognized runner command,
    // explicit pass>0, explicit fail===0 (OR verified full zero-fail runner summary line), consistent totals, and zero cancel/bailout.
    const hasExplicitZeroExit = envelope.exitCode === 0;
    const passNum = passCount !== undefined ? Number(passCount) : 0;
    const testsNum = testsCount !== undefined ? Number(testsCount) : undefined;
    const skipNum = skippedCount !== undefined ? Number(skippedCount) : 0;
    const todoNum = todoCount !== undefined ? Number(todoCount) : 0;
    const hasExplicitZeroFail = runner.piped
        ? failCount !== undefined && Number(failCount) === 0 && !firstErrorLine
        : (failCount !== undefined && Number(failCount) === 0) ||
            (failCount === undefined && hasFullZeroFailSummary && !firstErrorLine);
    const totalsConsistent = testsNum === undefined ||
        (passNum > 0 && passNum <= testsNum && passNum + skipNum + todoNum === testsNum);
    const hasConsistentCounts = passNum > 0 &&
        hasExplicitZeroFail &&
        (cancelledCount === undefined || Number(cancelledCount) === 0) &&
        totalsConsistent &&
        !hasBailoutOrError;
    if (envelope.toolStatus === 'completed' &&
        hasExplicitZeroExit &&
        envelope.outputTruncated !== true &&
        runner.safe &&
        hasConsistentCounts) {
        const summary = normalizeText(`Verification passed${cmd ? ` (${cmd})` : ''}: ${testsCount ? `tests=${testsCount} ` : ''}pass=${passCount} fail=${failCount ?? '0'}${envelope.sourceRevision ? ` @${envelope.sourceRevision}` : ''}`).slice(0, Math.min(512, targetBytes));
        return [
            {
                namespace: envelope.namespace,
                projectID: envelope.projectID,
                sessionID: envelope.sessionID,
                scope,
                scopeID,
                kind: 'VERIFICATION',
                key: cmdKey,
                value: `pass=${passCount},fail=${failCount ?? '0'}`,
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
                sourceIdentity: `${srcId}:verification`,
                evidenceRefs: envelope.evidenceRefs,
                parserReasons: ['TOOL_VERIFICATION_SUMMARY'],
            },
        ];
    }
    return [];
}
export function extractCandidates(envelope, opts) {
    const targetBytes = Math.max(256, Math.min(4096, opts?.recordTargetBytes ?? DEFAULT_RECORD_TARGET_BYTES));
    if (envelope.rawSecretFlag === true)
        return [];
    if (envelope.kind === 'tool-evidence') {
        return extractToolEvidence(envelope, targetBytes);
    }
    if (typeof envelope.content !== 'string' || !envelope.content.trim())
        return [];
    const envelopeTruncated = envelope.truncated === true || envelope.content.length > MAX_EXTRACT_INPUT_CHARS;
    const bounded = envelope.content.slice(0, MAX_EXTRACT_INPUT_CHARS);
    const { prose, quotedSegments, codeBlocks } = stripFencedCodeAndQuotes(bounded);
    if (!prose)
        return [];
    const baseSrcId = envelope.eventID ??
        `${envelope.sessionID}:${envelope.kind}:${envelope.messageID ?? ''}:${envelope.ordinal ?? 0}`;
    // Short approval check runs ONLY when the entire unstripped user message (no quotes/code) is a short approval without '?'.
    const normWhole = normalizeText(prose);
    if (envelope.kind === 'user-delivered' &&
        envelope.role === 'user' &&
        !envelope.isSynthetic &&
        quotedSegments.length === 0 &&
        codeBlocks.length === 0 &&
        normWhole.length <= 64 &&
        SHORT_APPROVAL_RE.test(foldCanonical(normWhole))) {
        return [
            {
                namespace: envelope.namespace,
                projectID: envelope.projectID,
                sessionID: envelope.sessionID,
                scope: 'session',
                scopeID: envelope.sessionID,
                kind: 'DECISION',
                text: normWhole,
                rawQuote: normWhole,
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
            },
        ];
    }
    const reportCandidate = extractFinalReportCandidate(prose, envelope, baseSrcId, targetBytes);
    if (reportCandidate) {
        return [reportCandidate];
    }
    const units = splitUnits(prose, targetBytes);
    const candidates = [];
    let unitIdx = 0;
    for (const unit of units) {
        if (candidates.length >= MAX_CANDIDATES_PER_ENVELOPE)
            break;
        const text = normalizeText(unit.text);
        if (text.length < 8)
            continue;
        const unquoted = normalizeText(maskInlineQuotesAndCode(text));
        const lower = foldCanonical(unquoted);
        const intent = classifyIntent(text, unquoted);
        const polarity = detectPolarity(unquoted);
        const conditions = extractConditions(unquoted);
        const entities = extractEntities(text);
        const { scope, scopeID } = inferScope(unquoted, envelope.sessionID, envelope.projectID);
        let kind = null;
        let authority = 'AGENT_OBSERVATION';
        let evidenceLevel = 'REPORTED';
        let isProposal = false;
        const parserReasons = [];
        if (envelope.kind === 'user-delivered' && envelope.role === 'user' && !envelope.isSynthetic) {
            // Questions, inline quotes, examples, and hypotheticals NEVER become USER_EXPLICIT directives.
            if (intent === 'QUESTION' || intent === 'QUOTE_EXAMPLE' || intent === 'HYPOTHETICAL' || intent === 'AMBIGUOUS') {
                continue;
            }
            authority = 'USER_EXPLICIT';
            evidenceLevel = 'DIRECT';
            if (intent === 'REVOCATION') {
                kind = 'CONSTRAINT';
                parserReasons.push('USER_REVOCATION_SIGNAL');
            }
            else if (USER_CONSTRAINT_RE.test(lower)) {
                kind = 'CONSTRAINT';
                parserReasons.push('USER_CONSTRAINT_SIGNAL');
            }
            else if (USER_PREFERENCE_RE.test(lower)) {
                kind = 'PREFERENCE';
                parserReasons.push('USER_PREFERENCE_SIGNAL');
            }
            else if (USER_DECISION_RE.test(lower)) {
                kind = 'DECISION';
                parserReasons.push('USER_DECISION_SIGNAL');
            }
            else if (SAFE_CONFIG_KEY_RE.test(unquoted)) {
                kind = 'DECISION';
                parserReasons.push('USER_CONFIG_SIGNAL');
            }
        }
        else if (envelope.kind === 'assistant-text' && envelope.role === 'assistant') {
            const lowerFull = foldCanonical(text);
            // Assistant text NEVER gets USER_EXPLICIT authority, even if it claims "user approved" or "per user approval".
            // String anchors (file:line / TS1234) are NOT proof: assistant claims stay REPORTED until corroborated by real artifact join.
            if (FAKE_APPROVAL_RE.test(lowerFull)) {
                kind = 'OBSERVATION';
                authority = 'AGENT_OBSERVATION';
                evidenceLevel = 'REPORTED';
                parserReasons.push('ASSISTANT_UNVERIFIED_APPROVAL_CLAIM');
            }
            else if (ASSISTANT_LESSON_RE.test(lowerFull) && !IN_PROGRESS_DIAGNOSTIC_RE.test(lowerFull)) {
                kind = 'LESSON';
                authority = 'AGENT_OBSERVATION';
                evidenceLevel = 'REPORTED';
                parserReasons.push('ASSISTANT_LESSON_SIGNAL');
            }
            else if (ASSISTANT_ARCH_RE.test(lowerFull) && !IN_PROGRESS_DIAGNOSTIC_RE.test(lowerFull)) {
                kind = 'ARCHITECTURE';
                authority = 'AGENT_OBSERVATION';
                evidenceLevel = 'REPORTED';
                parserReasons.push('ASSISTANT_ARCH_SIGNAL');
            }
            else if (ASSISTANT_PROPOSAL_RE.test(lowerFull)) {
                kind = 'DECISION';
                authority = 'AGENT_PROPOSAL';
                evidenceLevel = 'REPORTED';
                isProposal = true;
                parserReasons.push('ASSISTANT_PROPOSAL_SIGNAL');
            }
            else if (ASSISTANT_WORKING_RE.test(lowerFull)) {
                kind = 'WORKING_STATE';
                authority = 'AGENT_OBSERVATION';
                evidenceLevel = 'REPORTED';
                parserReasons.push('ASSISTANT_WORKING_STATE');
            }
            else if (entities.length >= 2) {
                kind = 'REFERENCE';
                authority = 'AGENT_OBSERVATION';
                evidenceLevel = 'REPORTED';
                parserReasons.push('ASSISTANT_ENTITY_REFERENCE');
            }
        }
        else if (envelope.isSynthetic) {
            authority = 'UNTRUSTED_EXTERNAL';
            evidenceLevel = 'UNKNOWN';
            kind = 'OBSERVATION';
            parserReasons.push('SYNTHETIC_MESSAGE');
        }
        if (!kind)
            continue;
        const { key, value } = inferTypedKeyValue(unquoted, kind, polarity, intent);
        const isRefOnly = unit.refOnly || envelopeTruncated;
        if (isRefOnly)
            parserReasons.push('OVERSIZED_UNIT_REF_ONLY');
        candidates.push({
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
            sourceIdentity: `${baseSrcId}:${unitIdx++}`,
            evidenceRefs: envelope.evidenceRefs,
            parserReasons,
        });
    }
    return candidates;
}

/**
 * Bounded O(n) multilingual (TR/EN/mixed) candidate extractor.
 * Extracts typed memory candidates with exact source evidence while isolating
 * fenced code blocks (CommonMark fence-length safe), blockquotes, and noisy tool output logs.
 */
import { redactSecrets } from "../redact.js";
import { detectPolarity, extractConditions, extractEntities, foldCanonical, foldLocaleSafe, normalizeText, stripFencedCodeAndQuotes, turkishLower, } from "./normalize.js";
export { normalizeText, turkishLower, foldLocaleSafe, foldCanonical, stripFencedCodeAndQuotes, detectPolarity };
const MAX_EXTRACT_INPUT_CHARS = 65_536;
const MAX_CANDIDATES_PER_ENVELOPE = 12;
const DEFAULT_RECORD_TARGET_BYTES = 2048;
// Explicitly forbid '?' so questioning replies ("ok?", "evet?") never trigger approval correlation.
// Matched against foldCanonical() (İ/I/ı -> i) so uppercase and lowercase Turkish match symmetrically.
const SHORT_APPROVAL_RE = /^(?:evet|tamam|uygula|onay|onayliyorum|devam(?:\s+et)?|olur|yes|ok|okay|approved|go\s+ahead|proceed|lgtm|do\s+it|apply(?:\s+it)?)(?:\s+(?:uygula|devam|lütfen|please|now))?[.!]*$/u;
const USER_CONSTRAINT_RE = /(?:^|[^\p{L}\p{N}_])(bundan\s+sonra|asla|yalnizca|yapilmayacak|yapilamaz|yapma|yapmayin|yasak|olmadan\s+\S+\s+yok|dokunma|değiştirme|degistirme|from\s+now\s+on|never|must\s+not|do\s+not|don['’]t|only\s+with|without\s+(?:explicit\s+)?approval|forbidden|prohibited|must\s+always)(?=$|[^\p{L}\p{N}_])/u;
const USER_PREFERENCE_RE = /(?:^|[^\p{L}\p{N}_])(türkçe\s+(?:yaz|olsun|konuş|raporla)|ingilizce\s+(?:yaz|olsun|konuş|raporla)|rapor(?:lar|lari)?\s+.*(?:türkçe|ingilizce)|tercih(?:im|imiz)?|her\s+zaman\s+.*(?:kisa|özet|türkçe|ingilizce)|prefer|preference|always\s+respond|keep\s+(?:responses|output)\s+(?:concise|short|brief))(?=$|[^\p{L}\p{N}_])/u;
const USER_DECISION_RE = /(?:^|[^\p{L}\p{N}_])(onayliyorum|kararimiz|karar\s+verdik|bu\s+yaklaşimi\s+seçelim|bu\s+yaklasimi\s+secelim|approved|we\s+decided|decision:|let['’]s\s+go\s+with|adopt\s+)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_LESSON_RE = /(?:^|[^\p{L}\p{N}_])(lesson:|ders:|root\s+cause:|kök\s+neden:|instead\s+of|yerine\s+.*kullan|causes?\s+(?:a\s+)?(?:typecheck|compile|runtime|test)\s+error|hatasina\s+yol\s+aç|gotcha:|pitfall:)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_ARCH_RE = /(?:^|[^\p{L}\p{N}_])(architecture:|mimari:|invariant:|contract:|sözleşme:|boundary:|single\s+source\s+of\s+truth)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_PROPOSAL_RE = /(?:^|[^\p{L}\p{N}_])(we\s+can\s+adopt|öneri(?:m|yoruz)?|proposal:|recommended\s+approach|plan:|should\s+we\s+|uygulayalim\s+mi|ister\s+misin)(?=$|[^\p{L}\p{N}_])/u;
const ASSISTANT_WORKING_RE = /(?:^|[^\p{L}\p{N}_])(worker\s+(?:bekleniyor|çalişiyor|calisiyor|running)|in\s+progress|waiting\s+for|next\s+step:|sonraki\s+adim:)(?=$|[^\p{L}\p{N}_])/u;
const FAKE_APPROVAL_RE = /(?:^|[^\p{L}\p{N}_])(user\s+approved|user-approved|per\s+user\s+approval|as\s+approved\s+by\s+(?:the\s+)?user|with\s+user\s+approval|kullanici\s+onayladi|kullanici\s+onayiyla|onaylandi\s+olarak\s+işaret|onaylandi\s+olarak\s+isaret)(?=$|[^\p{L}\p{N}_])/u;
const SAFE_CONFIG_KEY_RE = /\b(maxTokens|pruneAt|contextWindowCap|cacheTtlMs|pruneSubagents|autoCompact|retentionDays|allowCrossProjectSearch|pruneDelegationBriefs)\s*[:=]\s*("?[A-Za-z0-9_./-]{1,32}"?)/;
const SHELL_TOOL_NAMES = new Set(['shell', 'bash']);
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
function inferTypedKeyValue(text, kind, polarity) {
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
        const val = polarity === 'negative' ? 'deny_without_approval' : polarity === 'positive' ? 'allow' : 'conditional';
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
    if (/(?:bu\s+sprintte|bu\s+görevde|sadece\s+bu\s+işte|for\s+this\s+(?:task|sprint))/.test(lower)) {
        return { scope: 'task', scopeID: `task:${sessionID}` };
    }
    if (/(?:bu\s+oturumda|for\s+this\s+session)/.test(lower)) {
        return { scope: 'session', scopeID: sessionID };
    }
    return { scope: 'project', scopeID: projectID };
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
    // Strictly allow VERIFIED_ARTIFACT extraction ONLY from verified shell execution tools.
    // Never promote webfetch, read, grep, trim_history_search, trim_expand, or uncorrelated tools!
    const toolName = typeof envelope.toolName === 'string' ? envelope.toolName.trim().toLowerCase() : '';
    if (!SHELL_TOOL_NAMES.has(toolName))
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
    let firstErrorLine;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 60); i--) {
        const l = lines[i].trim();
        if (!l)
            continue;
        const mTests = /(?:ℹ\s*)?tests\s+(\d+)/i.exec(l);
        if (mTests && !testsCount)
            testsCount = mTests[1];
        const mPass = /(?:ℹ\s*)?(?:pass|passed)\s+(\d+)|(\d+)\s+pass(?:ed|ing)/i.exec(l);
        if (mPass && !passCount)
            passCount = mPass[1] ?? mPass[2];
        const mFail = /(?:ℹ\s*)?(?:fail|failed)\s+(\d+)|(\d+)\s+fail(?:ed|ing)/i.exec(l);
        if (mFail && !failCount)
            failCount = mFail[1] ?? mFail[2];
        if (!firstErrorLine && /\b(?:error|TS\d{4}|ERR_[A-Z0-9_]+|FAIL|AssertionError|permission denied)\b/i.test(l)) {
            // Scrub secrets BEFORE truncating so truncation can never split a secret/JWT/URL credential.
            const scrubbed = redactSecrets(l);
            if (scrubbed !== l)
                return [];
            firstErrorLine = l.slice(0, 240);
        }
    }
    // Require real error status or non-zero exit code for verified FAILURE (never trust text alone on exit 0).
    const isFailed = envelope.toolStatus === 'error' || (typeof envelope.exitCode === 'number' && envelope.exitCode !== 0);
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
    if (envelope.toolStatus === 'completed' && (passCount !== undefined || testsCount !== undefined) && (failCount === undefined || Number(failCount) === 0)) {
        const summary = normalizeText(`Verification passed${cmd ? ` (${cmd})` : ''}: ${testsCount ? `tests=${testsCount} ` : ''}${passCount ? `pass=${passCount} ` : ''}fail=${failCount ?? '0'}${envelope.sourceRevision ? ` @${envelope.sourceRevision}` : ''}`).slice(0, Math.min(512, targetBytes));
        return [
            {
                namespace: envelope.namespace,
                projectID: envelope.projectID,
                sessionID: envelope.sessionID,
                scope,
                scopeID,
                kind: 'VERIFICATION',
                key: cmd ? `verification.cmd.${cmd.slice(0, 64)}` : undefined,
                value: `pass=${passCount ?? testsCount ?? '0'},fail=${failCount ?? '0'}`,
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
    if (envelope.kind === 'tool-evidence') {
        return extractToolEvidence(envelope, targetBytes);
    }
    if (typeof envelope.content !== 'string' || !envelope.content.trim())
        return [];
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
    const units = splitUnits(prose, targetBytes);
    const candidates = [];
    let unitIdx = 0;
    for (const unit of units) {
        if (candidates.length >= MAX_CANDIDATES_PER_ENVELOPE)
            break;
        const text = normalizeText(unit.text);
        if (text.length < 8)
            continue;
        const lower = foldCanonical(text);
        const polarity = detectPolarity(text);
        const conditions = extractConditions(text);
        const entities = extractEntities(text);
        const { scope, scopeID } = inferScope(text, envelope.sessionID, envelope.projectID);
        let kind = null;
        let authority = 'AGENT_OBSERVATION';
        let evidenceLevel = 'REPORTED';
        let isProposal = false;
        const parserReasons = [];
        if (envelope.kind === 'user-delivered' && envelope.role === 'user' && !envelope.isSynthetic) {
            authority = 'USER_EXPLICIT';
            evidenceLevel = 'DIRECT';
            if (USER_CONSTRAINT_RE.test(lower)) {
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
            else if (SAFE_CONFIG_KEY_RE.test(text)) {
                kind = 'DECISION';
                parserReasons.push('USER_CONFIG_SIGNAL');
            }
        }
        else if (envelope.kind === 'assistant-text' && envelope.role === 'assistant') {
            // Assistant text NEVER gets USER_EXPLICIT authority, even if it claims "user approved" or "per user approval".
            if (FAKE_APPROVAL_RE.test(lower)) {
                kind = 'OBSERVATION';
                authority = 'AGENT_OBSERVATION';
                evidenceLevel = 'REPORTED';
                parserReasons.push('ASSISTANT_UNVERIFIED_APPROVAL_CLAIM');
            }
            else if (ASSISTANT_LESSON_RE.test(lower)) {
                kind = 'LESSON';
                authority = 'AGENT_OBSERVATION';
                // Require a concrete file:line or strict error-code anchor (not arbitrary words) for CORROBORATED.
                const hasConcreteAnchor = entities.some((e) => e.includes('/') || /^(?:TS\d{4}|ERR_|SQLITE_)/.test(e));
                evidenceLevel = hasConcreteAnchor ? 'CORROBORATED' : 'REPORTED';
                parserReasons.push('ASSISTANT_LESSON_SIGNAL');
            }
            else if (ASSISTANT_ARCH_RE.test(lower)) {
                kind = 'ARCHITECTURE';
                authority = 'AGENT_OBSERVATION';
                const hasConcreteAnchor = entities.some((e) => e.includes('/') && /:\d+/.test(e));
                evidenceLevel = hasConcreteAnchor ? 'CORROBORATED' : 'REPORTED';
                parserReasons.push('ASSISTANT_ARCH_SIGNAL');
            }
            else if (ASSISTANT_PROPOSAL_RE.test(lower)) {
                kind = 'DECISION';
                authority = 'AGENT_PROPOSAL';
                evidenceLevel = 'REPORTED';
                isProposal = true;
                parserReasons.push('ASSISTANT_PROPOSAL_SIGNAL');
            }
            else if (ASSISTANT_WORKING_RE.test(lower)) {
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
        const { key, value } = inferTypedKeyValue(text, kind, polarity);
        if (unit.refOnly)
            parserReasons.push('OVERSIZED_UNIT_REF_ONLY');
        candidates.push({
            namespace: envelope.namespace,
            projectID: envelope.projectID,
            sessionID: envelope.sessionID,
            scope,
            scopeID,
            kind,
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
            ...(unit.refOnly ? { refOnly: true } : {}),
            sourceIdentity: `${baseSrcId}:${unitIdx++}`,
            evidenceRefs: envelope.evidenceRefs,
            parserReasons,
        });
    }
    return candidates;
}

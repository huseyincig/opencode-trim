const INVISIBLE_AND_BIDI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const UNICODE_LINE_SEP_RE = /[\u2028\u2029]/g;
export function normalizeText(raw) {
    return raw
        .normalize('NFC')
        .replace(/\r\n?/g, '\n')
        .replace(UNICODE_LINE_SEP_RE, ' ')
        .replace(INVISIBLE_AND_BIDI_RE, '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
/** Pure Turkish lowercase helper (İ -> i, I -> ı). */
export function turkishLower(raw) {
    return raw
        .normalize('NFC')
        .replace(/İ/g, 'i')
        .replace(/I/g, 'ı')
        .toLowerCase();
}
/**
 * Mixed TR/EN locale-safe lowercase matching SQLite FTS5 unicode61:
 * folds İ -> i and ASCII I -> i (never corrupting English API/SQLITE/ID/FORBIDDEN into dotless ı).
 */
export function foldLocaleSafe(raw) {
    return raw
        .normalize('NFC')
        .replace(/İ/g, 'i')
        .toLowerCase();
}
/**
 * Canonical TR/EN case-folding for deduplication and keyword/polarity matching:
 * folds İ -> i, ASCII I -> i, and Turkish dotless ı -> i so uppercase Turkish
 * ("KARARIMIZ", "YAPMAYIN", "KULLANICI ONAYLADI", "YALNIZCA") matches lowercase
 * ("kararımız", "yapmayın", "kullanıcı onayladı", "yalnızca") symmetrically
 * without corrupting English technical identifiers (API/SQLITE/ID).
 */
export function foldCanonical(raw) {
    return foldLocaleSafe(raw).replace(/ı/g, 'i');
}
/** Mask inline backtick code spans and inline quoted strings so quoted examples never fire directive rules. */
export function maskInlineQuotesAndCode(text) {
    return text
        .replace(/`[^`\n]{1,256}`/g, ' [code] ')
        .replace(/"[^"\n]{1,256}"/g, ' [quote] ')
        .replace(/“[^”\n]{1,256}”/g, ' [quote] ')
        .replace(/«[^»\n]{1,256}»/g, ' [quote] ');
}
export function stripFencedCodeAndQuotes(text) {
    const normalized = text.normalize('NFC').replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    const proseLines = [];
    const quotedSegments = [];
    const codeBlocks = [];
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let inQuote = false;
    let currentCode = [];
    let currentQuote = [];
    const flushQuote = () => {
        if (currentQuote.length > 0) {
            quotedSegments.push(currentQuote.join('\n'));
            currentQuote = [];
        }
        inQuote = false;
    };
    for (const line of lines) {
        const openMatch = !inFence ? /^\s{0,3}(`{3,}|~{3,})/.exec(line) : null;
        if (openMatch) {
            flushQuote();
            inFence = true;
            fenceChar = openMatch[1][0];
            fenceLen = openMatch[1].length;
            currentCode = [line];
            continue;
        }
        if (inFence) {
            currentCode.push(line);
            const closeRe = fenceChar === '`' ? /^\s{0,3}(`{3,})\s*$/ : /^\s{0,3}(~{3,})\s*$/;
            const closeMatch = closeRe.exec(line);
            if (closeMatch && closeMatch[1].length >= fenceLen) {
                codeBlocks.push(currentCode.join('\n'));
                currentCode = [];
                inFence = false;
                fenceChar = '';
                fenceLen = 0;
            }
            continue;
        }
        // Markdown blockquote + CommonMark lazy continuation until blank line
        if (/^\s*>/.test(line)) {
            inQuote = true;
            currentQuote.push(line);
            continue;
        }
        if (inQuote && line.trim().length > 0 && !/^\s*(?:#{1,6}\s|[-*•]\s|\d+[.)]\s|\|)/.test(line)) {
            currentQuote.push(line);
            continue;
        }
        flushQuote();
        // Skip indented code blocks (4+ leading spaces or leading tab)
        if (/^(?: {4}|\t)\S/.test(line)) {
            codeBlocks.push(line);
            continue;
        }
        // Skip Markdown table rows (| col | col |) and separator rows (| --- | --- |)
        if (/^\s*\|.*\|\s*$/.test(line)) {
            quotedSegments.push(line);
            continue;
        }
        proseLines.push(line);
    }
    if (inFence && currentCode.length > 0) {
        codeBlocks.push(currentCode.join('\n'));
    }
    flushQuote();
    const prose = proseLines.join('\n').trim();
    const proseUnquoted = maskInlineQuotesAndCode(prose).trim();
    return {
        prose,
        proseUnquoted,
        quotedSegments,
        codeBlocks,
    };
}
const QUESTION_INTENT_RE = /\?\s*$|(?:^|[^\p{L}\p{N}_])(?:doğru\s+mu|dogru\s+mu|iyi\s+mi|olur\s+mu|ne\s+olur|yapsak\s+mi|yapalim\s+mi|mümkün\s+mü|mumkun\s+mu|mi\s+yoksa|mi\s+dersin|should\s+we|would\s+it|is\s+it\s+(?:ok|okay|correct|true|better)|what\s+would\s+happen)(?=$|[^\p{L}\p{N}_])/u;
const QUOTE_EXAMPLE_INTENT_RE = /^\s*(?:örnek|ornek|example|e\.g\.|for\s+example|sample|quoted|alınti|alinti)\s*[:\-]|(?:^|[^\p{L}\p{N}_])(?:örnek\s+olarak|ornek\s+olarak|şöyle\s+yazmiş|soyle\s+yazmis|don['’]t\s+interpret|do\s+not\s+(?:interpret|treat)|as\s+an\s+example)(?=$|[^\p{L}\p{N}_])/u;
const HYPOTHETICAL_INTENT_RE = /(?:^|[^\p{L}\p{N}_])(?:olsaydi|yapsaydik|farz\s+edelim|diyelim\s+ki|hypothetically|suppose\s+(?:we|that)|what\s+if\s+we|if\s+we\s+(?:were|hypothetically))(?=$|[^\p{L}\p{N}_])/u;
const REVOCATION_INTENT_RE = /(?:^|[^\p{L}\p{N}_])(?:yasağini\s+kaldir|yasagini\s+kaldir|kurali\s+kaldir|kisiti\s+kaldir|kisitlamayi\s+kaldir|yasaği\s+kaldir|yasagi\s+kaldir|iptal\s+et|revoke\s+(?:the\s+)?(?:rule|ban|constraint|policy)|lift\s+the\s+ban|remove\s+the\s+(?:rule|restriction|constraint)|no\s+longer\s+(?:forbidden|prohibited|banned))(?=$|[^\p{L}\p{N}_])/u;
export function classifyIntent(rawText, unquotedText = maskInlineQuotesAndCode(rawText)) {
    const lowerRaw = foldCanonical(rawText);
    const lowerUnq = foldCanonical(unquotedText);
    if (!lowerUnq.trim())
        return 'QUOTE_EXAMPLE';
    if (QUESTION_INTENT_RE.test(lowerUnq) || QUESTION_INTENT_RE.test(lowerRaw))
        return 'QUESTION';
    if (QUOTE_EXAMPLE_INTENT_RE.test(lowerUnq) || QUOTE_EXAMPLE_INTENT_RE.test(lowerRaw))
        return 'QUOTE_EXAMPLE';
    if (HYPOTHETICAL_INTENT_RE.test(lowerUnq))
        return 'HYPOTHETICAL';
    if (REVOCATION_INTENT_RE.test(lowerUnq))
        return 'REVOCATION';
    return 'DIRECTIVE';
}
const NEGATIVE_RE = /(?:^|[^\p{L}\p{N}_])(asla|yasak|yapma|yapmayin|yapilmayacak|yapilamaz|olmasin|olmadan\s+\S+\s+yok|yoktur|hayir|değil|degil|onaylamadim|reddedildi|never|do\s+not|don['’]t|must\s+not|mustn['’]t|cannot|can['’]t|forbid|forbidden|prohibit|prohibited|not\s+allowed|disallowed|no\s+(?:auto|automatic)?\s*(?:commit|push|delete|write|deploy)|without\s+(?:explicit\s+)?approval)(?=$|[^\p{L}\p{N}_])/u;
const CONDITIONAL_RE = /(?:^|[^\p{L}\p{N}_])(unless|except|only\s+if|only\s+when|until|provided\s+that|hariç|haric|olmadikça|olmadikca|madikça|madikca|medikçe|medikce|yalnizca\s+\S+\s+(?:durumda|ise)|sadece\s+bu\s+(?:görevde|işte|sprintte|oturumda)|for\s+this\s+(?:task|sprint|session))(?=$|[^\p{L}\p{N}_])/u;
const POSITIVE_RE = /(?:^|[^\p{L}\p{N}_])(yapilabilir|serbest|izinli|onayliyorum|onaylandi|kabul|approved|allowed|permitted|enabled|always|her\s+zaman|kullan|use\s+)(?=$|[^\p{L}\p{N}_])/u;
export function detectPolarity(text) {
    const lower = foldCanonical(text);
    if (NEGATIVE_RE.test(lower))
        return 'negative';
    if (CONDITIONAL_RE.test(lower))
        return 'conditional';
    if (POSITIVE_RE.test(lower))
        return 'positive';
    return 'neutral';
}
export function extractConditions(text) {
    const lower = foldCanonical(text);
    const out = [];
    const patterns = [
        /\b(?:unless|except|until|only if|only when|for this (?:task|sprint|session)|without (?:explicit )?approval)[^.,;\n]{0,60}/gu,
        /(?:açik onay olmadan|acik onay olmadan|onay olmadan|sadece bu (?:işte|görevde|sprintte|oturumda)|bu sprintte|şu sürümde|hariç)[^.,;\n]{0,60}/gu,
    ];
    for (const re of patterns) {
        for (const m of lower.matchAll(re)) {
            const val = m[0].trim();
            if (val && !out.includes(val))
                out.push(val);
            if (out.length >= 4)
                return out;
        }
    }
    return out;
}
const PATH_LINE_RE = /\b(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}(?::\d{1,6}(?:-\d{1,6})?)?\b/g;
const STRICT_ERROR_CODE_RE = /\b(?:TS\d{4}|ERR_[A-Z0-9_]{2,24}|E(?:ACCES|ADDRINUSE|CONNREFUSED|EXIST|INVAL|NOENT|NOTDIR|PERM|PIPE|TIMEDOUT)|SQLITE_[A-Z_]{2,24}|[EFW]\d{3,4})\b/g;
const SHA_RE = /\b[0-9a-f]{7,40}\b/g;
export function extractEntities(text) {
    const out = [];
    const push = (v) => {
        if (v && !out.includes(v) && out.length < 12)
            out.push(v);
    };
    for (const m of text.matchAll(PATH_LINE_RE))
        push(m[0]);
    for (const m of text.matchAll(STRICT_ERROR_CODE_RE))
        push(m[0]);
    for (const m of text.matchAll(SHA_RE)) {
        if (/[0-9]/.test(m[0]) && /[a-f]/.test(m[0]))
            push(m[0]);
    }
    return out;
}

export function looksStructured(text) {
    const s = text.trimStart();
    if (s.startsWith("{"))
        return true;
    if (/^\[\s*(?:$|["{\[\]]|-(?:\d|$)|\d[\d.eE+-]*\s*(?:[,\]]|$)|(?:true|false|null)\b)/.test(s.slice(0, 256)))
        return true;
    if (/^\[\s{0,200}(?:t|tr|tru|f|fa|fal|fals|n|nu|nul)[ \t]*(?:\r?\n|$)/.test(s))
        return true;
    if (/^((?:-----BEGIN |<\?xml|<!doctype|<html|<svg)[\s\S]*)/i.test(s))
        return true;
    return looksJsonc(s) || looksConfigOrTable(s);
}
/** JSON with leading // or block comments (JSONC/JSON5-style) before the first value. */
function looksJsonc(s) {
    let rest = s.slice(0, 8192);
    let comments = 0;
    for (let n = 0; n < 64; n++) {
        rest = rest.trimStart();
        if (rest.startsWith("//")) {
            const nl = rest.indexOf("\n");
            if (nl < 0)
                return false;
            rest = rest.slice(nl + 1);
            comments++;
            continue;
        }
        if (rest.startsWith("/*")) {
            const end = rest.indexOf("*/");
            if (end < 0)
                return false;
            rest = rest.slice(end + 2);
            comments++;
            continue;
        }
        break;
    }
    return comments > 0 && /^[{[]/.test(rest);
}
const YAML_LINE = /^\s*(?:#.*|-(?:\s.*)?|[A-Za-z_][\w.-]{0,63}:(?:\s.*)?|(?:"[^"\n]{1,64}"|'[^'\n]{1,64}'):(?:\s.*)?)$/;
const YAML_KEY = /^\s*([A-Za-z_][\w.-]{0,63}):(?:\s|$)/;
const NOT_CONFIG = /^\s*(?:error|warning|warn|fatal|note|hint|help|fail\w*|info|debug)\b/i;
const TOML_HEADER = /^\s*\[\[?[A-Za-z0-9_.\-"' ]{1,80}\]\]?\s*(?:#.*)?$/;
const KEY_VALUE = /^\s*[A-Za-z_][\w.-]{0,63}\s*=\s*\S/;
const CSV_FIELD = /^"?[A-Za-z_][\w."\- ]{0,38}"?$/;
/** Conservative detection of CSV/TSV, YAML, TOML and INI payloads. A false positive only disables compression. */
function looksConfigOrTable(s) {
    const rows = configHeadRows(s);
    if (rows.length < 2)
        return false;
    const first = rows.findIndex((r) => !/^\s*[#;]/.test(r));
    if (first >= 0 && /^(?:---(?:\s.*)?|%YAML\b.*)$/.test(rows[first]))
        return true;
    return looksTomlTable(rows, first) || looksKeyValueBlock(rows) || looksYamlBlock(rows) || looksDelimitedTable(rows);
}
function configHeadRows(s) {
    const rows = [];
    for (const raw of s.slice(0, 4096).split("\n")) {
        const line = raw.replace(/\r$/, "");
        if (line.trim())
            rows.push(line);
        if (rows.length >= 8)
            break;
    }
    return rows;
}
/** A TOML table header followed by a key/value (or comment) line. */
function looksTomlTable(rows, first) {
    return first >= 0 && TOML_HEADER.test(rows[first]) && rows.slice(first + 1, first + 4).some((r) => KEY_VALUE.test(r) || /^\s*[#;]/.test(r));
}
/** Three consecutive key=value lines are INI/TOML-ish, not diagnostic prose. */
function looksKeyValueBlock(rows) {
    const head = rows.slice(0, 3);
    return head.length === 3 && head.every((r) => KEY_VALUE.test(r) && !NOT_CONFIG.test(r));
}
function looksYamlBlock(rows) {
    if (rows.length < 3 || !rows.every((r) => YAML_LINE.test(r) && !NOT_CONFIG.test(r)))
        return false;
    const keys = new Set(rows.map((r) => YAML_KEY.exec(r)?.[1]).filter(Boolean));
    return keys.size >= 3 || (keys.size >= 1 && rows.some((r) => /^\s*-(?:\s|$)/.test(r)) && rows.length >= 4);
}
function looksDelimitedTable(rows) {
    if (rows.length < 3)
        return false;
    for (const delim of [",", "\t"]) {
        const counts = rows.slice(0, 5).map((r) => r.split(delim).length - 1);
        if (counts[0] >= 2 && counts.slice(0, 3).every((c) => c === counts[0]) && rows[0].split(delim).every((f) => CSV_FIELD.test(f.trim())))
            return true;
    }
    return false;
}

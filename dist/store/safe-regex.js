function atomsDisjoint(a, b, caseSensitive) {
    if (a === 'any' || b === 'any')
        return false;
    if (a === 'ws') {
        if (b === 'digit' || b === 'word' || b === 'nonws')
            return true;
        if (b.startsWith('lit:'))
            return !/\s/.test(b.slice(4));
        return false;
    }
    if (b === 'ws')
        return atomsDisjoint(b, a, caseSensitive);
    if (a === 'digit') {
        if (b.startsWith('lit:'))
            return !/[0-9]/.test(b.slice(4));
        return false;
    }
    if (b === 'digit')
        return atomsDisjoint(b, a, caseSensitive);
    if (a === 'word') {
        if (b.startsWith('lit:'))
            return !/[A-Za-z0-9_]/.test(b.slice(4));
        return false;
    }
    if (b === 'word')
        return atomsDisjoint(b, a, caseSensitive);
    if (a.startsWith('lit:') && b.startsWith('lit:')) {
        const ca = a.slice(4);
        const cb = b.slice(4);
        return caseSensitive ? ca !== cb : ca.toLowerCase() !== cb.toLowerCase();
    }
    return false;
}
const NO_QUANTIFIER = (next) => ({
    next,
    quantified: false,
    optionalOnly: false,
    unboundedOrWide: false,
    hasRepetition: false,
    unsafe: false,
});
/** Parse a single quantifier starting at `start`, preserving the original accept/reject thresholds. */
function scanQuantifier(pattern, start) {
    if (start >= pattern.length)
        return NO_QUANTIFIER(start);
    const q = pattern[start];
    if (q === '+' || q === '*') {
        let next = start + 1;
        if (next < pattern.length && pattern[next] === '?')
            next++;
        return { next, quantified: true, optionalOnly: false, unboundedOrWide: true, hasRepetition: true, unsafe: false };
    }
    if (q === '?') {
        let next = start + 1;
        if (next < pattern.length && pattern[next] === '?')
            next++;
        return { next, quantified: false, optionalOnly: true, unboundedOrWide: false, hasRepetition: true, unsafe: false };
    }
    if (q !== '{')
        return NO_QUANTIFIER(start);
    const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(start));
    if (!m)
        return NO_QUANTIFIER(start);
    const min = Number(m[1]);
    const hasComma = m[0].includes(',');
    const max = m[2] === '' ? Infinity : m[2] !== undefined ? Number(m[2]) : min;
    if (!Number.isFinite(min) || min > 100 || (Number.isFinite(max) && max > 100) || (Number.isFinite(max) && max < min)) {
        return { ...NO_QUANTIFIER(start), unsafe: true };
    }
    const hasRepetition = max > 1 || (hasComma && max !== min);
    let quantified = false;
    let optionalOnly = false;
    let unboundedOrWide = false;
    if (hasComma && (max === Infinity || max > min)) {
        if (min === 0 && max === 1) {
            optionalOnly = true;
        }
        else {
            quantified = true;
            unboundedOrWide = max === Infinity || max - min >= 10;
        }
    }
    let next = start + m[0].length;
    if (next < pattern.length && pattern[next] === '?')
        next++;
    return { next, quantified, optionalOnly, unboundedOrWide, hasRepetition, unsafe: false };
}
/** Consume a `[...]` character class, returning the index after `]` and whether it is a wildcard class. */
function scanCharacterClass(pattern, start) {
    let i = start + 1;
    if (i < pattern.length && pattern[i] === '^')
        i++;
    if (i < pattern.length && pattern[i] === ']')
        i++;
    while (i < pattern.length && pattern[i] !== ']') {
        if (pattern[i] === '\\')
            i += 2;
        else
            i++;
    }
    if (i >= pattern.length)
        return { next: i, unterminated: true, wildcard: false };
    const cls = pattern.slice(start, i + 1);
    const wildcard = /^\[\^/.test(cls) || /\\s\\S|\\S\\s|\\d\\D|\\D\\d|\\w\\W|\\W\\w/.test(cls);
    return { next: i + 1, unterminated: false, wildcard };
}
export function isUnsafeGrepRegex(pattern, caseSensitive) {
    // Reject backreferences and lookarounds unconditionally.
    if (/\\[1-9]|\(\?[<!=]/.test(pattern))
        return true;
    // Stack-based star-height (<= 1), alternation-under-quantifier, and adjacent overlapping quantifier analyzer.
    // Catches arbitrary nesting depths (e.g. `(((a|a)))+$`, `(((a+)))+$`, `((a|a)(b?))+$`)
    // and group-separated overlapping quantifier chains (e.g. `a+(a+)(a+)+$`).
    let prevQuantClass = null;
    let wildcardQuantifiers = 0;
    let optionalQuantifiers = 0;
    const groupStack = [];
    let i = 0;
    while (i < pattern.length) {
        const ch = pattern[i];
        let atomClass = null;
        let isWildcardAtom = false;
        let closedGroup = null;
        if (ch === '\\') {
            if (i + 1 >= pattern.length)
                return true;
            const esc = pattern[i + 1];
            i += 2;
            if (esc === 's')
                atomClass = 'ws';
            else if (esc === 'S') {
                atomClass = 'nonws';
                isWildcardAtom = true;
            }
            else if (esc === 'd')
                atomClass = 'digit';
            else if (esc === 'w')
                atomClass = 'word';
            else if (esc === 'D' || esc === 'W') {
                atomClass = 'any';
                isWildcardAtom = true;
            }
            else if (esc === 'b' || esc === 'B') {
                prevQuantClass = null;
                continue;
            }
            else
                atomClass = `lit:${esc}`;
        }
        else if (ch === '[') {
            const scanned = scanCharacterClass(pattern, i);
            if (scanned.unterminated)
                return true;
            i = scanned.next;
            atomClass = 'any';
            isWildcardAtom = scanned.wildcard;
        }
        else if (ch === '(') {
            if (groupStack.length >= 4)
                return true;
            groupStack.push({ hasQuant: false, hasAlt: false });
            i++;
            if (pattern[i] === '?' && pattern[i + 1] === ':')
                i += 2;
            // Preserve prevQuantClass across `(` so `a+(a+)` cannot hide overlapping quantifiers behind group boundaries.
            continue;
        }
        else if (ch === ')') {
            if (groupStack.length === 0)
                return true;
            closedGroup = groupStack.pop();
            if (groupStack.length > 0) {
                const parent = groupStack[groupStack.length - 1];
                if (closedGroup.hasQuant)
                    parent.hasQuant = true;
                if (closedGroup.hasAlt)
                    parent.hasAlt = true;
            }
            i++;
            atomClass = 'any';
        }
        else if (ch === '|') {
            if (groupStack.length > 0)
                groupStack[groupStack.length - 1].hasAlt = true;
            prevQuantClass = null;
            i++;
            continue;
        }
        else if (ch === '^' || ch === '$') {
            prevQuantClass = null;
            i++;
            continue;
        }
        else if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
            return true;
        }
        else {
            isWildcardAtom = ch === '.';
            atomClass = ch === '.' ? 'any' : `lit:${ch}`;
            i++;
        }
        if (!atomClass)
            continue;
        let quantified = false;
        let optionalOnly = false;
        let unboundedOrWide = false;
        let hasRepetition = false;
        const quant = scanQuantifier(pattern, i);
        if (quant.unsafe)
            return true;
        i = quant.next;
        quantified = quant.quantified;
        optionalOnly = quant.optionalOnly;
        unboundedOrWide = quant.unboundedOrWide;
        hasRepetition = quant.hasRepetition;
        // Star-height > 1 or quantified alternation inside a group (at any nesting depth) -> reject.
        if (closedGroup && hasRepetition && (closedGroup.hasQuant || closedGroup.hasAlt)) {
            return true;
        }
        if (hasRepetition && groupStack.length > 0) {
            groupStack[groupStack.length - 1].hasQuant = true;
        }
        if (optionalOnly) {
            optionalQuantifiers++;
            if (optionalQuantifiers > 6)
                return true;
        }
        if (quantified) {
            if (prevQuantClass !== null && !atomsDisjoint(prevQuantClass, atomClass, caseSensitive)) {
                return true;
            }
            if (isWildcardAtom && unboundedOrWide) {
                wildcardQuantifiers++;
                if (wildcardQuantifiers > 2)
                    return true;
            }
            prevQuantClass = atomClass;
        }
        else if (!optionalOnly && !closedGroup) {
            prevQuantClass = null;
        }
    }
    return groupStack.length > 0;
}
export function compileSafeGrepRegex(pattern, caseSensitive) {
    if (typeof pattern !== 'string' || !pattern || pattern.length > 200 || isUnsafeGrepRegex(pattern, caseSensitive)) {
        throw new TypeError('invalid or unsafe grep regex');
    }
    try {
        return new RegExp(pattern, caseSensitive ? '' : 'i');
    }
    catch {
        throw new TypeError('invalid or unsafe grep regex');
    }
}

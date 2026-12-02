/**
 * Multilingual (TR/EN/mixed) text normalization, CommonMark fence/blockquote isolation,
 * polarity detection, and condition/entity extraction for TAME.
 */
import type { Polarity } from './types.ts';
export declare function normalizeText(raw: string): string;
/** Pure Turkish lowercase helper (İ -> i, I -> ı). */
export declare function turkishLower(raw: string): string;
/**
 * Mixed TR/EN locale-safe lowercase matching SQLite FTS5 unicode61:
 * folds İ -> i and ASCII I -> i (never corrupting English API/SQLITE/ID/FORBIDDEN into dotless ı).
 */
export declare function foldLocaleSafe(raw: string): string;
/**
 * Canonical TR/EN case-folding for deduplication and keyword/polarity matching:
 * folds İ -> i, ASCII I -> i, and Turkish dotless ı -> i so uppercase Turkish
 * ("KARARIMIZ", "YAPMAYIN", "KULLANICI ONAYLADI", "YALNIZCA") matches lowercase
 * ("kararımız", "yapmayın", "kullanıcı onayladı", "yalnızca") symmetrically
 * without corrupting English technical identifiers (API/SQLITE/ID).
 */
export declare function foldCanonical(raw: string): string;
export declare function stripFencedCodeAndQuotes(text: string): {
    prose: string;
    quotedSegments: string[];
    codeBlocks: string[];
};
export declare function detectPolarity(text: string): Polarity;
export declare function extractConditions(text: string): string[];
export declare function extractEntities(text: string): string[];

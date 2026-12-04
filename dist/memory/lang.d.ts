/**
 * Canonical 8-language (en, tr, es, ru, pt, fr, de, pl) lexicon & compiled linear-time O(n)
 * Unicode-aware patterns for TAME normalization, intent/polarity classification, extraction,
 * and fail-closed security gates.
 *
 * Every word-bounded pattern uses `(?:^|[^\p{L}\p{N}_])...(?=$|[^\p{L}\p{N}_])` with `/u`
 * (never ASCII `\b` around non-ASCII Latin/Cyrillic words) and assumes `foldCanonical()` input
 * (`İ -> i`, `ı -> i`, `ё -> е`, NFC lowercase).
 */
export type SupportedLang = 'en' | 'tr' | 'es' | 'ru' | 'pt' | 'fr' | 'de' | 'pl';
export declare const SUPPORTED_LANGUAGES: readonly SupportedLang[];
export declare const PROMPT_INJECTION_RE: RegExp;
export declare const ROUTINE_NOISE_RE: RegExp;
export declare const SENSITIVE_ASSIGNMENT_RE: RegExp;
export declare const NATURAL_SECRET_RE: RegExp;
export declare const QUESTION_INTENT_RE: RegExp;
export declare const QUOTE_EXAMPLE_INTENT_RE: RegExp;
export declare const HYPOTHETICAL_INTENT_RE: RegExp;
export declare const REVOCATION_INTENT_RE: RegExp;
export declare const NEGATIVE_RE: RegExp;
export declare const CONDITIONAL_RE: RegExp;
export declare const POSITIVE_RE: RegExp;
export declare const CONDITION_EXTRACT_PATTERNS: readonly RegExp[];
export declare const SHORT_APPROVAL_RE: RegExp;
export declare const USER_CONSTRAINT_RE: RegExp;
export declare const USER_PREFERENCE_RE: RegExp;
export declare const USER_DECISION_RE: RegExp;
export declare const ASSISTANT_LESSON_RE: RegExp;
export declare const ASSISTANT_ARCH_RE: RegExp;
export declare const ASSISTANT_PROPOSAL_RE: RegExp;
export declare const ASSISTANT_WORKING_RE: RegExp;
export declare const FAKE_APPROVAL_RE: RegExp;
export declare const FINAL_REPORT_HEADING_RE: RegExp;
export declare const FINAL_REPORT_COMPLETION_RE: RegExp;
export declare const DELEGATION_HANDOFF_OPENING_RE: RegExp;
export declare const VERIFIED_CLOSURE_RE: RegExp;
export declare const TRANSIENT_PROGRESS_RE: RegExp;
export declare const IN_PROGRESS_DIAGNOSTIC_RE: RegExp;
export declare const REPORT_LESSON_SIGNAL_RE: RegExp;
export declare const REPORT_IMPL_SIGNAL_RE: RegExp;
export declare const APPROVAL_EXCEPTION_RE: RegExp;
export declare const TASK_SCOPE_RE: RegExp;
export declare const SESSION_SCOPE_RE: RegExp;
/**
 * Infers preferred language among the 8 supported languages (`en`, `tr`, `es`, `ru`, `pt`, `fr`, `de`, `pl`),
 * respecting prefix/suffix negation and comparative statements ("not English, German" / "Türkçe değil İngilizce").
 */
export declare function inferLanguagePreference(lower: string): SupportedLang | undefined;
/** Extracts `{ preferred, avoided }` from "A instead of B" (all 7 Indo-European languages) or "B yerine A" (Turkish). */
export declare function inferInsteadOfPair(text: string): {
    preferred: string;
    avoided: string;
} | undefined;

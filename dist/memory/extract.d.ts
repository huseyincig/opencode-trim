import type { CaptureEnvelope, ExtractedCandidate } from './types.ts';
import { classifyIntent, detectPolarity, foldCanonical, foldLocaleSafe, normalizeText, stripFencedCodeAndQuotes, turkishLower } from './normalize.ts';
export { normalizeText, turkishLower, foldLocaleSafe, foldCanonical, stripFencedCodeAndQuotes, detectPolarity, classifyIntent };
export declare function extractCandidates(envelope: CaptureEnvelope, opts?: {
    recordTargetBytes?: number;
}): ExtractedCandidate[];

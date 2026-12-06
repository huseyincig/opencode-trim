import { type HandoffGlobalState, type MeshGlobalState } from "./types.js";
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export declare function ownData(obj: unknown, key: string): unknown;
export declare function canonicalMeshDirectory(directory?: string): string;
/**
 * Strict directory canonicalization: rejects empty, whitespace, NUL-bearing,
 * relative or unresolvable input. Never returns the `"*"` wildcard.
 */
export declare function strictMeshDirectory(directory?: string): string | undefined;
/**
 * Security-sensitive lease scope: an omitted directory keeps the legacy `"*"`
 * wildcard, but an explicitly supplied invalid/relative directory is rejected
 * (undefined) instead of silently widening to global scope.
 */
export declare function strictLeaseScope(directory?: string): string | undefined;
export declare function isMeshVersionCompatible(version: unknown): boolean;
export declare function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, max?: number, onEvict?: (evicted: V) => void): void;
export declare function getMeshState(): MeshGlobalState;
export declare function resetIsolatedMeshStateForTests(): void;
export declare function getHandoffGlobalState(): HandoffGlobalState;

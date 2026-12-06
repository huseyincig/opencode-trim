import { type MeshMessageKind, type MeshStampOptions } from "./types.js";
export declare const SYNTHETIC_MESH_KINDS: readonly MeshMessageKind[];
type ClaimInput = {
    protected?: unknown;
    sanitizedBy?: unknown;
    boundedBy?: unknown;
    taskID?: unknown;
    requiredSkills?: unknown;
};
/** Canonical (bridge 1.0.0) claim digest: SHA-256 over the five-element claim tuple (content digest is bound separately). */
export declare function meshClaimDigest(claims: ClaimInput): string;
/** SHA-256 hex over the normalized text of a string or message-like object. */
export declare function meshContentDigest(content: unknown): string | undefined;
export declare function stampMeshMetadata(sessionID: string, options: MeshStampOptions, base?: Record<string, unknown>): Record<string, unknown>;
export {};

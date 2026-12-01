import { type MeshCapability, type MeshPeerDescriptor } from "./types.js";
export declare function registerMeshPeer(input: {
    id: string;
    capabilities: readonly MeshCapability[];
    directory?: string | undefined;
    version?: number | undefined;
    metadata?: Record<string, unknown> | undefined;
    onSessionForget?: ((sessionID: string) => void) | undefined;
}): () => void;
export declare function getMeshPeers(options?: {
    directory?: string | undefined;
    capability?: MeshCapability | undefined;
}): MeshPeerDescriptor[];
export declare function hasMeshCapability(capability: MeshCapability, directory?: string): boolean;

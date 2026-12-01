import { type MeshRpcResult, type MeshStateRpcRegister } from "./types.js";
type RpcCallInput = {
    rpcGetter?: ((contract: unknown) => Record<string, unknown> | undefined) | undefined;
    contract: {
        id: string;
        methods: Record<string, unknown>;
    };
    method: string;
    payload: Record<string, unknown>;
    /**
     * `"server"`: server-local `ctx.rpc` — only `{ signal }` is passed (never location/headers).
     * `"client"` (default): network `client.rpc` — a provided `directory` becomes `location`.
     */
    target?: "server" | "client" | undefined;
    directory?: string | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
};
export declare function callMeshRpcResult<TOutput>(input: RpcCallInput & {
    validate?: ((value: unknown) => value is TOutput) | undefined;
}): Promise<MeshRpcResult<TOutput>>;
export declare function callMeshRpc<TOutput>(input: RpcCallInput): Promise<TOutput | undefined>;
export declare function registerMeshStateRpc(input: {
    rpcRegister?: MeshStateRpcRegister | undefined;
    owner: string;
    directory?: string | undefined;
}): Promise<() => Promise<void>>;
export declare function resetMeshStateForTests(): void;
export {};

export interface PluginUpdateStatus {
    current: string;
    latest?: string;
    updateAvailable: boolean;
    installKind: 'npm' | 'source';
    pinnedSpec?: string;
    restartRequired?: boolean;
    checkedAt?: string;
}
export interface UpdatePluginOutput {
    ok: boolean;
    status: 'updated' | 'up_to_date' | 'pinned' | 'unsupported' | 'in_progress' | 'failed';
    current?: string;
    latest?: string;
    restartRequired?: boolean;
    command?: string;
    message: string;
}
export interface ExecOptions {
    cwd: string;
    env: Record<string, string | undefined>;
    timeout: number;
    shell: false;
    signal?: AbortSignal;
}
export interface ExecResult {
    code: number;
    stdout: string;
    stderr: string;
}
export interface PluginUpdateDeps {
    packageRoot: string;
    workspaceDir: string;
    signal?: AbortSignal;
    listPlugins?: () => unknown;
    onUpdateAvailable?: () => void;
    exec?: (file: string, args: string[], options: ExecOptions) => Promise<ExecResult>;
    fetchImpl?: typeof fetch;
    existsSync?: (file: string) => boolean;
    realpath?: (file: string) => string;
    readText?: (file: string) => string;
    readDir?: (dir: string) => string[];
    env?: Record<string, string | undefined>;
    platform?: string;
    execPath?: string;
    now?: () => number;
    lockKey?: symbol;
}
export interface PluginUpdateManager {
    getStatus(input?: {
        refresh?: boolean;
    }): Promise<PluginUpdateStatus>;
    applyUpdate(input?: {
        confirm?: boolean;
    }): Promise<UpdatePluginOutput>;
}
export declare function createPluginUpdateManager(deps: PluginUpdateDeps): PluginUpdateManager;

import { type MemoryKind, type TameOptions } from './memory/types.ts';
import type { openTameStore } from './memory/store.ts';
export interface MemoryToolDeps {
    readonly project: string;
    readonly localDir: string;
    readonly mem: any;
    readonly store: any;
    readonly hooks?: any;
    readonly isAgentAllowed: (holder: any) => boolean;
    readonly tameOpts?: TameOptions;
    readonly tameNamespace: string;
    readonly getTameStore: () => ReturnType<typeof openTameStore> | null;
    readonly markTameDegraded: () => void;
}
export declare function buildExpandToolSpec(deps: MemoryToolDeps): {
    name: string;
    description: string;
    input: {
        type: string;
        properties: {
            id: {
                type: string;
                minLength: number;
                maxLength: number;
                pattern: string;
                description: string;
            };
            tool: {
                type: string;
                maxLength: number;
                description: string;
            };
            target: {
                type: string;
                maxLength: number;
                description: string;
            };
            limit: {
                type: string;
                minimum: number;
                maximum: number;
                description: string;
            };
            startLine: {
                type: string;
                minimum: number;
                description: string;
            };
            endLine: {
                type: string;
                minimum: number;
                description: string;
            };
            grep: {
                type: string;
                maxLength: number;
                description: string;
            };
            regex: {
                type: string;
                description: string;
            };
            caseSensitive: {
                type: string;
                description: string;
            };
            maxChars: {
                type: string;
                minimum: number;
                maximum: number;
                description: string;
            };
        };
        required: never[];
        additionalProperties: boolean;
    };
    output: {
        type: string;
        properties: {
            found: {
                type: string;
            };
            id: {
                type: string;
            };
            reason: {
                type: string;
            };
            completeness: {
                type: string;
            };
            mode: {
                type: string;
            };
            tool: {
                type: string[];
            };
            target: {
                type: string[];
            };
            totalLines: {
                type: string;
            };
            matchedRefs: {
                type: string;
            };
            matchedLines: {
                type: string;
            };
            truncated: {
                type: string;
            };
            totalVaultRows: {
                type: string;
            };
            refs: {
                type: string;
            };
            matches: {
                type: string;
            };
            text: {
                type: string;
            };
        };
        required: string[];
    };
    options: {
        codemode: boolean;
    };
    execute: (input: any, context: any) => Promise<{
        content: any;
        output: any;
    }>;
};
export declare function buildHistorySearchToolSpec(deps: MemoryToolDeps): {
    name: string;
    description: string;
    input: {
        type: string;
        properties: {
            query: {
                type: string;
                minLength: number;
                maxLength: number;
                description: string;
            };
            recent: {
                type: string;
                description: string;
            };
            source: {
                type: string;
                enum: string[];
                description: string;
            };
            id: {
                type: string;
                minLength: number;
                maxLength: number;
                pattern: string;
                description: string;
            };
            kind: {
                type: string;
                enum: MemoryKind[];
                description: string;
            };
            includeHistorical: {
                type: string;
                description: string;
            };
            scope: {
                type: string;
                enum: string[];
                description: string;
            };
            section: {
                type: string;
                description: string;
            };
            sessionID: {
                type: string;
                maxLength: number;
                description: string;
            };
            days: {
                type: string;
                minimum: number;
                maximum: number;
                description: string;
            };
            limit: {
                type: string;
                minimum: number;
                maximum: number;
                description: string;
            };
            fullSection: {
                type: string;
                description: string;
            };
        };
        required: never[];
        additionalProperties: boolean;
    };
    output: {
        type: string;
        properties: {
            results: {
                type: string;
                items: {
                    type: string;
                    properties: {
                        event_id: {
                            type: string;
                        };
                        project: {
                            type: string;
                        };
                        session_id: {
                            type: string[];
                        };
                        model: {
                            type: string[];
                        };
                        reason: {
                            type: string[];
                        };
                        created_at: {
                            type: string;
                        };
                        date: {
                            type: string;
                        };
                        rank: {
                            type: string;
                        };
                        snippet: {
                            type: string;
                        };
                        section: {
                            type: string[];
                        };
                    };
                };
            };
            memory: {
                type: string;
            };
            detail: {
                type: string[];
            };
            untrustedDataNotice: {
                type: string;
            };
        };
        required: string[];
    };
    options: {
        codemode: boolean;
    };
    execute: (input: any, context: any) => Promise<{
        content: string;
        output: {
            results: never[];
            detail: null;
            memory?: undefined;
            untrustedDataNotice?: undefined;
        };
    } | {
        content: string;
        output: {
            untrustedDataNotice: string;
            truncated?: boolean | undefined;
            results: never[];
            detail: import("./memory/types.ts").MemoryRecord;
            memory?: undefined;
        };
    } | {
        content: string;
        output: {
            results: any;
            memory: import("./memory/types.ts").TameRecallItem[];
            untrustedDataNotice: string;
            detail?: undefined;
        };
    } | {
        content: string;
        output: {
            results: any;
            memory: never[];
            detail?: undefined;
            untrustedDataNotice?: undefined;
        };
    } | {
        content: string;
        output: {
            results: any;
            detail?: undefined;
            memory?: undefined;
            untrustedDataNotice?: undefined;
        };
    }>;
};

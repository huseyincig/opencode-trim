export declare const SNAPSHOT_VERSION: number;
export declare const TRIM_STATS_RPC_ID: string;
export declare const TRIM_STATS_RPC: {
    id: string;
    methods: {
        snapshot: {
            input: {
                type: string;
                properties: {
                    sessionID: {
                        type: string;
                        minLength: number;
                        maxLength: number;
                    };
                    refresh: {
                        type: string;
                    };
                };
                required: string[];
                additionalProperties: boolean;
            };
            output: {
                type: string;
            };
        };
        update: {
            input: {
                type: string;
                properties: {
                    sessionID: {
                        type: string;
                        minLength: number;
                        maxLength: number;
                    };
                    confirm: {
                        type: string;
                    };
                };
                required: string[];
                additionalProperties: boolean;
            };
            output: {
                type: string;
                properties: {
                    ok: {
                        type: string;
                    };
                    status: {
                        type: string;
                    };
                    current: {
                        type: string;
                    };
                    latest: {
                        type: string;
                    };
                    restartRequired: {
                        type: string;
                    };
                    command: {
                        type: string;
                    };
                    message: {
                        type: string;
                    };
                };
                required: string[];
                additionalProperties: boolean;
            };
        };
        flush: {
            input: {
                type: string;
                properties: {
                    sessionID: {
                        type: string;
                        minLength: number;
                        maxLength: number;
                    };
                };
                required: string[];
                additionalProperties: boolean;
            };
            output: {
                type: string;
                properties: {
                    queued: {
                        type: string;
                    };
                    sessionID: {
                        type: string;
                    };
                };
                required: string[];
                additionalProperties: boolean;
            };
        };
    };
    events: {
        changed: {
            schema: {
                type: string;
                properties: {
                    sessionID: {
                        type: string;
                    };
                    revision: {
                        type: string;
                    };
                };
                required: string[];
                additionalProperties: boolean;
            };
        };
    };
};
export default TRIM_STATS_RPC;

// Plain JSON-schema RPC definition shared by the server plugin and the TUI. No @opencode import:
// the host's `Rpc.define` accepts this exact shape, and the TUI calls `client.rpc(TRIM_STATS_RPC)`.
// Deliberately not frozen: host validators may annotate schema objects.
export const SNAPSHOT_VERSION = 1;
export const TRIM_STATS_RPC_ID = 'opencode-trim-stats';
export const TRIM_STATS_RPC = {
    id: TRIM_STATS_RPC_ID,
    methods: {
        snapshot: {
            input: {
                type: 'object',
                properties: { sessionID: { type: 'string', minLength: 1, maxLength: 512 }, refresh: { type: 'boolean' } },
                required: ['sessionID'],
                additionalProperties: false,
            },
            output: { type: 'object' },
        },
        update: {
            input: {
                type: 'object',
                properties: { sessionID: { type: 'string', minLength: 1, maxLength: 512 }, confirm: { type: 'boolean' } },
                required: ['sessionID', 'confirm'],
                additionalProperties: false,
            },
            output: {
                type: 'object',
                properties: {
                    ok: { type: 'boolean' },
                    status: { type: 'string' },
                    current: { type: 'string' },
                    latest: { type: 'string' },
                    restartRequired: { type: 'boolean' },
                    command: { type: 'string' },
                    message: { type: 'string' },
                },
                required: ['ok', 'status', 'message'],
                additionalProperties: false,
            },
        },
        flush: {
            input: {
                type: 'object',
                properties: { sessionID: { type: 'string', minLength: 1, maxLength: 512 } },
                required: ['sessionID'],
                additionalProperties: false,
            },
            output: {
                type: 'object',
                properties: {
                    queued: { type: 'boolean' },
                    sessionID: { type: 'string' },
                },
                required: ['queued', 'sessionID'],
                additionalProperties: false,
            },
        },
        configure: {
            input: {
                type: 'object',
                properties: {
                    sessionID: { type: 'string', minLength: 1, maxLength: 512 },
                    reset: { type: 'boolean' },
                    shell: { type: 'boolean' },
                    toolFiltering: { type: 'boolean' },
                    pruning: { type: 'boolean' },
                    autoCompact: { type: 'boolean' },
                    pruneSubagents: { type: 'string', enum: ['never', 'emergency', 'always'] },
                    contextWindowCap: { type: 'integer', minimum: 0, maximum: 10000000 },
                    contextWindowRatioCap: { type: ['number', 'null'], minimum: 0.05, maximum: 1 },
                    memoryEnabled: { type: 'boolean' },
                    tameMode: { type: 'string', enum: ['off', 'observe', 'active'] },
                },
                required: ['sessionID'],
                additionalProperties: false,
            },
            output: {
                type: 'object',
                properties: {
                    ok: { type: 'boolean' },
                    persisted: { type: 'boolean' },
                    hasOverrides: { type: 'boolean' },
                    settings: { type: 'object' },
                    reloadRequired: { type: 'boolean' },
                },
                required: ['ok', 'persisted', 'hasOverrides', 'settings', 'reloadRequired'],
                additionalProperties: false,
            },
        },
    },
    events: {
        changed: {
            schema: {
                type: 'object',
                properties: { sessionID: { type: 'string' }, revision: { type: 'number' } },
                required: ['sessionID', 'revision'],
                additionalProperties: false,
            },
        },
    },
};
export default TRIM_STATS_RPC;

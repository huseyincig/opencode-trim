import { SECTION_NAMES, normalizeSection } from "./memory-sections.js";
import { MEMORY_KINDS } from "./memory/types.js";
import { expandMemoryRecord, formatExpandedDetail, formatTameRecall, recallMemory, TAME_ID_PATTERN, } from "./memory/retrieval.js";
import { applyUnifiedAllBudget } from "./memory/output-budget.js";
import { EXPAND_TOOL_NAME, MAX_QUERY, TOOL_NAME, callHook, formatHistoryRows, locationState, sessionIdOf, } from "./memory-helpers.js";
export function buildExpandToolSpec(deps) {
    const { project, localDir, store, hooks, isAgentAllowed } = deps;
    return {
        name: EXPAND_TOOL_NAME,
        description: 'Recover, slice, or search EPHEMERAL pruned command/web outputs (such as shell or web fetch logs) archived by opencode-trim in the project vault. Pass `id` ONLY with an exact "trm_<32 hex>" ref printed in an `[opencode-trim: ...]` notice or returned by `trim_expand({})` list/search mode. NEVER pass external background task/job/process IDs (use that tool\'s own status/output tool instead) and NEVER use trim_expand to read or search live source files on disk (always use live file/code tools, as vault entries are point-in-time historical snapshots that may be stale). Omit `id` and pass `grep`/`target`/`tool` to search cached vault outputs, or omit both to list recent cached refs.',
        input: {
            type: 'object',
            properties: {
                id: { type: 'string', minLength: 1, maxLength: 128, pattern: '^trm_[0-9a-f]{32}$', description: 'Exact opencode-trim vault ref ID ("trm_<32 hex>") from an `[opencode-trim: ...]` notice or `trim_expand` discovery output. Never pass external task/job/process IDs or file paths. Omit `id` to search across the vault (with `grep`) or list recent cached refs.' },
                tool: { type: 'string', maxLength: 64, description: 'Optional discovery/search filter when `id` is omitted: filter cached refs by tool name (e.g. "shell", "webfetch").' },
                target: { type: 'string', maxLength: 256, description: 'Optional discovery/search filter when `id` is omitted: case-insensitive substring match on target path or command.' },
                limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Optional discovery/search limit when `id` is omitted (default 20, max 50).' },
                startLine: { type: 'integer', minimum: 1, description: 'Optional 1-based start line (inclusive).' },
                endLine: { type: 'integer', minimum: 1, description: 'Optional 1-based end line (inclusive).' },
                grep: { type: 'string', maxLength: 200, description: 'Optional substring or regex line filter (within `id`, or across all project vault refs when `id` is omitted).' },
                regex: { type: 'boolean', description: 'Optional: treat `grep` as a regular expression (bounded/ReDoS-checked) instead of a literal substring.' },
                caseSensitive: { type: 'boolean', description: 'Optional: make `grep` matching case-sensitive (default false).' },
                maxChars: { type: 'integer', minimum: 200, maximum: 50000, description: 'Optional maximum characters to return (default 12000).' },
            },
            required: [], additionalProperties: false,
        },
        output: {
            type: 'object',
            properties: {
                found: { type: 'boolean' },
                id: { type: 'string' },
                reason: { type: 'string' },
                completeness: { type: 'string' },
                mode: { type: 'string' },
                tool: { type: ['string', 'null'] },
                target: { type: ['string', 'null'] },
                totalLines: { type: 'integer' },
                matchedRefs: { type: 'integer' },
                matchedLines: { type: 'integer' },
                truncated: { type: 'boolean' },
                totalVaultRows: { type: 'integer' },
                refs: { type: 'array' },
                matches: { type: 'array' },
                text: { type: 'string' },
            },
            required: ['found', 'id', 'text'],
        },
        options: { codemode: false },
        execute: async (input, context) => {
            if (context?.signal?.aborted)
                throw new Error('Cancelled');
            const ls = locationState(context, localDir);
            if (ls === 'ambiguous' || ls === 'conflict' || ls === 'foreign')
                throw new Error(`${EXPAND_TOOL_NAME} is not available for this location`);
            if (!isAgentAllowed(context))
                throw new Error(`${EXPAND_TOOL_NAME} is not available to this agent`);
            const id = input?.id;
            if (id === undefined || id === null) {
                if (input?.tool !== undefined && input?.tool !== null && (typeof input.tool !== 'string' || input.tool.length > 64)) {
                    throw new Error('tool must be a string up to 64 chars');
                }
                if (input?.target !== undefined && input?.target !== null && (typeof input.target !== 'string' || input.target.length > 256)) {
                    throw new Error('target must be a string up to 256 chars');
                }
                if (input?.limit !== undefined && input?.limit !== null && (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50)) {
                    throw new Error('limit must be an integer between 1 and 50');
                }
                if (input?.grep !== undefined && input?.grep !== null) {
                    if (typeof input.grep !== 'string' || !input.grep.trim() || input.grep.length > 200) {
                        throw new Error('grep must be a non-empty string up to 200 chars');
                    }
                    if (input?.maxChars !== undefined && input?.maxChars !== null && (typeof input.maxChars !== 'number' || !Number.isInteger(input.maxChars) || input.maxChars < 200 || input.maxChars > 50000)) {
                        throw new Error('maxChars must be an integer between 200 and 50000');
                    }
                    const out = store.searchVault({
                        project,
                        grep: input.grep,
                        regex: input?.regex === true,
                        caseSensitive: input?.caseSensitive === true,
                        tool: input?.tool,
                        target: input?.target,
                        limit: input?.limit,
                        maxChars: input?.maxChars,
                    });
                    return { content: out.text, output: out };
                }
                const out = store.listVault({
                    project,
                    tool: input?.tool,
                    target: input?.target,
                    limit: input?.limit,
                });
                return { content: out.text, output: out };
            }
            if (typeof id !== 'string' || !id.trim() || id.length > 128)
                throw new Error('id must be a non-empty string');
            if (input?.startLine !== undefined && input?.startLine !== null && (typeof input.startLine !== 'number' || !Number.isInteger(input.startLine) || input.startLine < 1)) {
                throw new Error('startLine must be a positive integer');
            }
            if (input?.endLine !== undefined && input?.endLine !== null && (typeof input.endLine !== 'number' || !Number.isInteger(input.endLine) || input.endLine < 1)) {
                throw new Error('endLine must be a positive integer');
            }
            if (input?.grep !== undefined && input?.grep !== null && (typeof input.grep !== 'string' || input.grep.length > 200)) {
                throw new Error('grep must be a string up to 200 chars');
            }
            if (input?.maxChars !== undefined && input?.maxChars !== null && (typeof input.maxChars !== 'number' || !Number.isInteger(input.maxChars) || input.maxChars < 200 || input.maxChars > 50000)) {
                throw new Error('maxChars must be an integer between 200 and 50000');
            }
            const out = store.getVault({
                project,
                ref_id: id.trim(),
                startLine: input?.startLine,
                endLine: input?.endLine,
                grep: input?.grep,
                regex: input?.regex === true,
                caseSensitive: input?.caseSensitive === true,
                maxChars: input?.maxChars,
            });
            callHook(hooks?.onRecall, {
                sessionID: context?.sessionID ?? context?.sessionId,
                found: out.found === true,
                chars: typeof out.text === 'string' ? out.text.length : 0,
                mode: out.mode ?? 'item',
            });
            return { content: out.text, output: out };
        },
    };
}
export function buildHistorySearchToolSpec(deps) {
    const { project, localDir, mem, store, hooks, isAgentAllowed, tameOpts, tameNamespace, getTameStore, markTameDegraded } = deps;
    return {
        name: TOOL_NAME,
        description: 'Search or list archived compaction summaries (and optional selective memory records when TAME is enabled in active mode). Pass `query` for FTS5 search, `recent: true` for newest entries, or `id` (`mem_...`) to expand a selective memory record; supports optional `source` ("compaction" | "memory" | "all"), `kind`, `includeHistorical`, `scope` ("project" | "all"), sessionID, days, and limit. `section` and `fullSection` apply only to compaction summaries (rejected on `source: "memory"`). Returned records are historical data; verify current user instructions and live workspace state before acting.',
        input: {
            type: 'object',
            properties: {
                query: { type: 'string', minLength: 1, maxLength: MAX_QUERY, description: 'Search query (required unless `recent: true` or `id` is provided).' },
                recent: { type: 'boolean', description: 'Optional: list newest archived summaries or memory records chronologically without a search query.' },
                source: { type: 'string', enum: ['compaction', 'memory', 'all'], description: 'Optional: search compaction summaries ("compaction"), selective TAME memory ("memory"), or both ("all"). Defaults to "all" when TAME is active, otherwise "compaction".' },
                id: { type: 'string', minLength: 1, maxLength: 64, pattern: '^mem_[0-9a-f]{24}$', description: 'Optional: expand a specific TAME selective memory record by exact ID ("mem_<24 hex>").' },
                kind: { type: 'string', enum: [...MEMORY_KINDS], description: 'Optional: restrict TAME selective memory search to a specific MemoryKind.' },
                includeHistorical: { type: 'boolean', description: 'Optional: include SUPERSEDED/EXPIRED/QUARANTINED TAME records (default false: ACTIVE only).' },
                scope: { type: 'string', enum: ['project', 'all'], description: 'Optional: search/list only this project ("project", default) or across all projects in memory.db ("all").' },
                section: { type: 'string', description: `Optional: restrict the match to one section of the archived summary. One of: ${SECTION_NAMES.join(', ')} (case, spaces and hyphens are tolerated, e.g. "Work State", "next-move").` },
                sessionID: { type: 'string', maxLength: 256, description: 'Optional: restrict search to a specific session ID.' },
                days: { type: 'integer', minimum: 1, maximum: 3650, description: 'Optional: restrict search to summaries from the last N days.' },
                limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Optional: maximum number of results to return (default 5, max 20).' },
                fullSection: { type: 'boolean', description: 'Optional: return expanded section/summary excerpts (up to 2400 chars) instead of 400-char snippets.' },
            },
            required: [], additionalProperties: false,
        },
        output: {
            type: 'object',
            properties: {
                results: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            event_id: { type: 'string' },
                            project: { type: 'string' },
                            session_id: { type: ['string', 'null'] },
                            model: { type: ['string', 'null'] },
                            reason: { type: ['string', 'null'] },
                            created_at: { type: 'integer' },
                            date: { type: 'string' },
                            rank: { type: 'number' },
                            snippet: { type: 'string' },
                            section: { type: ['string', 'null'] },
                        },
                    },
                },
                memory: { type: 'array' },
                detail: { type: ['object', 'null'] },
                truncated: { type: 'boolean' },
                untrustedDataNotice: { type: 'string' },
            },
            required: ['results'],
        },
        options: { codemode: false },
        execute: async (input, context) => {
            if (context?.signal?.aborted)
                throw new Error('Cancelled');
            const ls = locationState(context, localDir);
            if (ls === 'ambiguous' || ls === 'conflict' || ls === 'foreign')
                throw new Error(`${TOOL_NAME} is not available for this location`);
            if (!isAgentAllowed(context))
                throw new Error(`${TOOL_NAME} is not available to this agent`);
            const defaultSource = tameOpts?.enabled && tameOpts.mode === 'active' ? 'all' : 'compaction';
            const source = input?.source === undefined || input?.source === null ? defaultSource : input.source;
            if (source !== 'compaction' && source !== 'memory' && source !== 'all')
                throw new Error('source must be "compaction", "memory", or "all"');
            const tameStore = getTameStore();
            if (input?.id !== undefined && input?.id !== null) {
                if (typeof input.id !== 'string' || !TAME_ID_PATTERN.test(input.id.trim())) {
                    throw new Error('id must match ^mem_[0-9a-f]{24}$');
                }
                if (tameOpts?.mode === 'observe') {
                    return {
                        content: 'Selective memory (TAME) is in observe mode (read-only counters; persistence and recall are disabled).',
                        output: { results: [], detail: null },
                    };
                }
                if (!tameStore) {
                    const msg = tameOpts ? 'Selective memory (TAME) is temporarily degraded.' : 'Selective memory (TAME) is not enabled.';
                    return { content: msg, output: { results: [], detail: null } };
                }
                try {
                    const callerSid = sessionIdOf(context);
                    const detail = expandMemoryRecord(tameStore, tameNamespace, input.id.trim(), Date.now(), {
                        callerSessionID: callerSid ?? undefined,
                        includeHistorical: input.includeHistorical === true,
                        tokenBudget: tameOpts?.recallEstimatedTokenBudget,
                    });
                    if (!detail) {
                        return { content: `Memory record ${input.id.trim()} not found in this project scope.`, output: { results: [], detail: null } };
                    }
                    return {
                        content: formatExpandedDetail(detail),
                        output: {
                            results: [],
                            detail: detail.record,
                            ...(detail.truncated ? { truncated: true } : {}),
                            untrustedDataNotice: detail.untrustedDataNotice,
                        },
                    };
                }
                catch {
                    markTameDegraded();
                    return { content: 'Selective memory (TAME) is temporarily degraded.', output: { results: [], detail: null } };
                }
            }
            const recent = input?.recent === true;
            const q = input?.query;
            if (!recent) {
                if (typeof q !== 'string' || !q.trim() || q.length > MAX_QUERY)
                    throw new Error('query must be a non-empty string');
            }
            else if (q !== undefined && q !== null && (typeof q !== 'string' || q.length > MAX_QUERY)) {
                throw new Error('query must be a string up to 500 chars');
            }
            const scope = input?.scope === undefined || input?.scope === null ? 'project' : input.scope;
            if (scope !== 'project' && scope !== 'all')
                throw new Error('scope must be "project" or "all"');
            if (scope === 'all' && mem.allowCrossProjectSearch !== true)
                throw new Error('cross-project search is not enabled (set memory.allowCrossProjectSearch: true)');
            let section;
            if (input.section !== undefined && input.section !== null) {
                section = normalizeSection(input.section);
                if (!section)
                    throw new Error(`section must be one of: ${SECTION_NAMES.join(', ')}`);
            }
            let kind;
            if (input.kind !== undefined && input.kind !== null) {
                if (typeof input.kind !== 'string' || !MEMORY_KINDS.includes(input.kind)) {
                    throw new Error(`kind must be one of: ${MEMORY_KINDS.join(', ')}`);
                }
                kind = input.kind;
            }
            if (input.sessionID !== undefined && input.sessionID !== null && (typeof input.sessionID !== 'string' || !input.sessionID.trim() || input.sessionID.length > 256)) {
                throw new Error('sessionID must be a non-empty string');
            }
            if (input.days !== undefined && input.days !== null && (typeof input.days !== 'number' || !Number.isInteger(input.days) || input.days < 1 || input.days > 3650)) {
                throw new Error('days must be an integer between 1 and 3650');
            }
            if (input.limit !== undefined && input.limit !== null && (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 20)) {
                throw new Error('limit must be an integer between 1 and 20');
            }
            if (source === 'memory') {
                if (input.section !== undefined && input.section !== null) {
                    throw new Error('section is only supported for compaction summaries (source: "compaction" or "all"), not source: "memory"');
                }
                if (input.fullSection === true) {
                    throw new Error('fullSection is only supported for compaction summaries (source: "compaction" or "all"); use id ("mem_...") to expand a selective memory record');
                }
                if (tameOpts?.mode === 'observe') {
                    return {
                        content: 'Selective memory (TAME) is in observe mode (read-only counters; persistence and recall are disabled).',
                        output: { results: [], memory: [] },
                    };
                }
                if (!tameStore || !tameOpts) {
                    const msg = tameOpts ? 'Selective memory (TAME) is temporarily degraded.' : 'Selective memory (TAME) is not enabled.';
                    return { content: msg, output: { results: [], memory: [] } };
                }
                if (scope === 'all' && tameOpts.allowCrossProjectSearch !== true) {
                    throw new Error('cross-project selective memory search is not enabled (set memory.tame.allowCrossProjectSearch: true)');
                }
                const allowAll = scope === 'all' && mem.allowCrossProjectSearch === true && tameOpts.allowCrossProjectSearch === true;
                const callerSid = sessionIdOf(context);
                try {
                    const rec = recallMemory(tameStore, {
                        namespace: tameNamespace,
                        ...(typeof q === 'string' && q.trim() ? { query: q } : {}),
                        recent,
                        ...(kind ? { kind } : {}),
                        ...(typeof input.sessionID === 'string' && input.sessionID.trim() ? { filterSessionID: input.sessionID.trim() } : {}),
                        ...(callerSid ? { callerSessionID: callerSid, currentSessionID: callerSid } : {}),
                        includeHistorical: input.includeHistorical === true,
                        allowAllNamespaces: allowAll,
                        ...(input.days ? { days: input.days } : {}),
                        limit: input.limit ?? tameOpts.recallLimit,
                        tokenBudget: tameOpts.recallEstimatedTokenBudget,
                    });
                    callHook(hooks?.onSearch, { sessionID: callerSid, results: rec.results });
                    return {
                        content: formatTameRecall(rec),
                        output: {
                            results: [],
                            memory: [...rec.results],
                            ...(rec.truncated ? { truncated: true } : {}),
                            untrustedDataNotice: rec.untrustedDataNotice,
                        },
                    };
                }
                catch {
                    markTameDegraded();
                    return { content: 'Selective memory (TAME) is temporarily degraded.', output: { results: [], memory: [] } };
                }
            }
            const results = store.search({
                project,
                ...(typeof q === 'string' && q.trim() ? { query: q } : {}),
                recent,
                scope,
                ...(section ? { section } : {}),
                ...(input.sessionID ? { sessionID: input.sessionID } : {}),
                ...(input.days ? { days: input.days } : {}),
                ...(input.limit ? { limit: input.limit } : {}),
                ...(input.fullSection === true ? { fullSection: true } : {}),
            });
            if (source === 'all' && tameOpts?.mode === 'active' && tameStore) {
                const allowAll = scope === 'all' && mem.allowCrossProjectSearch === true && tameOpts.allowCrossProjectSearch === true;
                const callerSid = sessionIdOf(context);
                const unifiedMaxBytes = Math.max(800, tameOpts.recallEstimatedTokenBudget * 4);
                try {
                    const rec = recallMemory(tameStore, {
                        namespace: tameNamespace,
                        ...(typeof q === 'string' && q.trim() ? { query: q } : {}),
                        recent,
                        ...(kind ? { kind } : {}),
                        ...(typeof input.sessionID === 'string' && input.sessionID.trim() ? { filterSessionID: input.sessionID.trim() } : {}),
                        ...(callerSid ? { callerSessionID: callerSid, currentSessionID: callerSid } : {}),
                        includeHistorical: input.includeHistorical === true,
                        allowAllNamespaces: allowAll,
                        ...(input.days ? { days: input.days } : {}),
                        limit: input.limit ?? tameOpts.recallLimit,
                        tokenBudget: tameOpts.recallEstimatedTokenBudget,
                    });
                    const bounded = applyUnifiedAllBudget({
                        compactionRows: results,
                        tameRecall: rec,
                        formatCompaction: formatHistoryRows,
                        formatTame: formatTameRecall,
                        maxBytes: unifiedMaxBytes,
                    });
                    callHook(hooks?.onSearch, { sessionID: callerSid, results: [...bounded.returnedResults, ...bounded.returnedMemory] });
                    return { content: bounded.content, output: bounded.output };
                }
                catch {
                    markTameDegraded();
                    const boundedFallback = applyUnifiedAllBudget({
                        compactionRows: results,
                        tameRecall: null,
                        formatCompaction: formatHistoryRows,
                        formatTame: formatTameRecall,
                        maxBytes: unifiedMaxBytes,
                    });
                    callHook(hooks?.onSearch, { sessionID: callerSid, results: boundedFallback.returnedResults });
                    return { content: boundedFallback.content, output: boundedFallback.output };
                }
            }
            callHook(hooks?.onSearch, { sessionID: sessionIdOf(context), results });
            return { content: formatHistoryRows(results), output: { results } };
        },
    };
}

import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { redactSecrets } from "./redact.js";
import { BUSY_TIMEOUT_MS, initSchema } from "./store/schema.js";
import { DAY_MS, MAX_TEXT_CHARS, SCAN_BATCH, SCAN_MAX_CHARS, SCAN_MAX_ROWS, clampInt, secureFile, } from "./store/util.js";
import { buildMatchQuery, createHistoryRepo } from "./store/history.js";
import { VAULT_REF_PATTERN, createVaultRepo, } from "./store/vault.js";
import { createSessionStateRepo } from "./store/session-state.js";
export { redactSecrets, VAULT_REF_PATTERN, MAX_TEXT_CHARS, SCAN_BATCH, SCAN_MAX_ROWS, SCAN_MAX_CHARS, buildMatchQuery, };
function ensureStoreDirectory(dbPath) {
    const dir = dirname(dbPath);
    // Only tighten a directory we create ourselves; never chmod a pre-existing (possibly shared) one.
    const existed = existsSync(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!existed) {
        try {
            chmodSync(dir, 0o700);
        }
        catch { }
    }
}
function bootstrapStoreRepos(db, dbPath, memory, ctx, project) {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec('PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;');
    initSchema(db);
    if (!memory)
        secureFile(dbPath);
    const historyRepo = createHistoryRepo(db, ctx);
    const vaultRepo = createVaultRepo(db, ctx);
    const sessionRepo = createSessionStateRepo(db, ctx);
    if (typeof project === 'string' && project) {
        const cutoff = Date.now() - ctx.retentionMs;
        historyRepo.pruneHistory(cutoff, project);
        vaultRepo.pruneVault(cutoff, project);
        sessionRepo.pruneSessionState(cutoff, project);
    }
    return { historyRepo, vaultRepo, sessionRepo };
}
export function openMemoryStore({ dbPath, retentionDays = 90, maxResults, maxSnippetChars = 400, maxVaultRows = 500, project, } = {}) {
    if (typeof dbPath !== 'string' || !dbPath)
        throw new TypeError('dbPath is required');
    const memory = dbPath === ':memory:';
    if (!memory)
        ensureStoreDirectory(dbPath);
    const retentionMs = clampInt(retentionDays, 90, 1, 36500) * DAY_MS;
    let closed = false;
    const ctx = {
        dbPath,
        memory,
        retentionMs,
        hasExplicitMaxResults: maxResults !== undefined,
        defaultLimit: clampInt(maxResults, 5, 1, 50),
        defaultSnippet: clampInt(maxSnippetChars, 400, 20, 4000),
        vaultCap: clampInt(maxVaultRows, 500, 1, 5000),
        isClosed: () => closed,
    };
    const db = new DatabaseSync(dbPath);
    let repos;
    try {
        repos = bootstrapStoreRepos(db, dbPath, memory, ctx, project);
    }
    catch (error) {
        try {
            db.close();
        }
        catch { }
        throw error;
    }
    const { historyRepo, vaultRepo, sessionRepo } = repos;
    return {
        archive: historyRepo.archive,
        updateContextAfter: historyRepo.updateContextAfter,
        search: historyRepo.search,
        recentWork: historyRepo.recentWork,
        stats: historyRepo.stats,
        sidebarStats: sessionRepo.sidebarStats,
        addSessionToolSaved: sessionRepo.addSessionToolSaved,
        updateSessionPruneActive: sessionRepo.updateSessionPruneActive,
        updateSessionSystemChars: sessionRepo.updateSessionSystemChars,
        bankSessionCompactionPrune: sessionRepo.bankSessionCompactionPrune,
        prune(pruneProject, now = Date.now()) {
            if (closed)
                throw new Error('store closed');
            if (typeof pruneProject !== 'string' || !pruneProject)
                return { deleted: 0 };
            const cutoff = Number(now) - retentionMs;
            const deleted = historyRepo.pruneHistory(cutoff, pruneProject);
            vaultRepo.pruneVault(cutoff, pruneProject);
            sessionRepo.pruneSessionState(cutoff, pruneProject);
            return { deleted };
        },
        saveVault: vaultRepo.saveVault,
        hasVault: vaultRepo.hasVault,
        listVault: vaultRepo.listVault,
        searchVault: vaultRepo.searchVault,
        getVault: vaultRepo.getVault,
        loadPruneDecisions: sessionRepo.loadPruneDecisions,
        savePruneDecisions: sessionRepo.savePruneDecisions,
        clearPruneDecisions: sessionRepo.clearPruneDecisions,
        getDatabase() {
            return closed ? null : db;
        },
        close() {
            if (closed)
                return;
            closed = true;
            db.close();
        },
    };
}

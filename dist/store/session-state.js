import { clampInt, secureFile } from "./util.js";
export function createSessionStateRepo(db, ctx) {
    const statsStmt = db.prepare('SELECT count(*) AS c, max(created_at) AS m FROM history WHERE project = ? AND created_at >= ?');
    const vaultStatsStmt = db.prepare('SELECT count(*) AS c, coalesce(sum(length(text)), 0) AS chars FROM vault WHERE project = ? AND created_at >= ?');
    const sessionCompactionsStmt = db.prepare(`
    SELECT count(*) AS c,
           sum(CASE WHEN reason = 'auto' THEN 1 ELSE 0 END) AS auto_c,
           sum(CASE WHEN reason = 'manual' THEN 1 ELSE 0 END) AS manual_c,
           coalesce(sum(CASE WHEN context_before_tokens IS NOT NULL AND context_after_tokens IS NOT NULL AND context_before_tokens > context_after_tokens THEN context_before_tokens - context_after_tokens ELSE 0 END), 0) AS reduced_tokens,
           min(created_at) AS first_at,
           max(created_at) AS last_at
    FROM history
    WHERE project = ? AND session_id = ? AND created_at >= ?
      AND (reason IS NULL OR reason IN ('auto', 'manual'))`);
    const sessionLastReasonStmt = db.prepare(`
    SELECT reason FROM history
    WHERE project = ? AND session_id = ? AND created_at >= ?
      AND (reason IS NULL OR reason IN ('auto', 'manual'))
    ORDER BY created_at DESC, id DESC LIMIT 1`);
    const sessionVaultStatsStmt = db.prepare('SELECT count(*) AS c, coalesce(sum(length(text)), 0) AS chars, min(created_at) AS first_at FROM vault WHERE project = ? AND session_id = ? AND created_at >= ?');
    const dropsLoadStmt = db.prepare(`
    SELECT drop_id FROM prune_decisions
    WHERE project = ? AND session_id = ? AND created_at >= ?
    ORDER BY created_at DESC
    LIMIT ?`);
    const dropsInsertStmt = db.prepare(`
    INSERT OR REPLACE INTO prune_decisions (project, session_id, drop_id, created_at)
    VALUES (?, ?, ?, ?)`);
    const dropsCountStmt = db.prepare('SELECT count(*) AS c FROM prune_decisions WHERE project = ? AND session_id = ?');
    const dropsEvictStmt = db.prepare(`
    DELETE FROM prune_decisions WHERE rowid IN (
      SELECT rowid FROM prune_decisions
      WHERE project = ? AND session_id = ?
      ORDER BY created_at ASC, rowid ASC
      LIMIT ?
    )`);
    const dropsClearStmt = db.prepare('DELETE FROM prune_decisions WHERE project = ? AND session_id = ?');
    const dropsPruneStmt = db.prepare('DELETE FROM prune_decisions WHERE created_at < ? AND project = ?');
    const sessionStatsGetStmt = db.prepare(`
    SELECT shell_saved_chars, filter_saved_chars,
           prune_archived_chars, prune_active_chars,
           prune_archived_drops, prune_active_drops,
           last_system_chars, vault_baseline_chars,
           updated_at
    FROM session_stats
    WHERE project = ? AND session_id = ? AND updated_at >= ?`);
    const sessionStatsAddShellStmt = db.prepare(`
    INSERT INTO session_stats (project, session_id, shell_saved_chars, vault_baseline_chars, updated_at)
    VALUES (?, ?, ?, COALESCE((SELECT SUM(LENGTH(v.text)) FROM vault v WHERE v.project = ? AND v.session_id = ? AND v.created_at < ?), 0), ?)
    ON CONFLICT(project, session_id) DO UPDATE SET
      shell_saved_chars = shell_saved_chars + excluded.shell_saved_chars,
      updated_at = MAX(updated_at, excluded.updated_at)`);
    const sessionStatsAddFilterStmt = db.prepare(`
    INSERT INTO session_stats (project, session_id, filter_saved_chars, vault_baseline_chars, updated_at)
    VALUES (?, ?, ?, COALESCE((SELECT SUM(LENGTH(v.text)) FROM vault v WHERE v.project = ? AND v.session_id = ? AND v.created_at < ?), 0), ?)
    ON CONFLICT(project, session_id) DO UPDATE SET
      filter_saved_chars = filter_saved_chars + excluded.filter_saved_chars,
      updated_at = MAX(updated_at, excluded.updated_at)`);
    const sessionStatsUpdatePruneStmt = db.prepare(`
    INSERT INTO session_stats (project, session_id, prune_active_chars, prune_active_drops, vault_baseline_chars, updated_at)
    VALUES (?, ?, ?, ?, COALESCE((SELECT SUM(LENGTH(v.text)) FROM vault v WHERE v.project = ? AND v.session_id = ? AND v.created_at < ?), 0), ?)
    ON CONFLICT(project, session_id) DO UPDATE SET
      prune_active_chars = MAX(prune_active_chars, excluded.prune_active_chars),
      prune_active_drops = MAX(prune_active_drops, excluded.prune_active_drops),
      updated_at = MAX(updated_at, excluded.updated_at)`);
    const sessionStatsBankPruneStmt = db.prepare(`
    UPDATE session_stats
    SET prune_archived_chars = prune_archived_chars + prune_active_chars,
        prune_active_chars = 0,
        prune_archived_drops = prune_archived_drops + prune_active_drops,
        prune_active_drops = 0,
        updated_at = MAX(updated_at, ?)
    WHERE project = ? AND session_id = ?`);
    const sessionStatsUpdateSysStmt = db.prepare(`
    INSERT INTO session_stats (project, session_id, last_system_chars, vault_baseline_chars, updated_at)
    VALUES (?, ?, ?, COALESCE((SELECT SUM(LENGTH(v.text)) FROM vault v WHERE v.project = ? AND v.session_id = ? AND v.created_at < ?), 0), ?)
    ON CONFLICT(project, session_id) DO UPDATE SET
      last_system_chars = excluded.last_system_chars,
      updated_at = MAX(updated_at, excluded.updated_at)`);
    const sessionStatsPruneStmt = db.prepare('DELETE FROM session_stats WHERE updated_at < ? AND project = ?');
    return {
        /** Read-only project + optional session summary/vault aggregates for TUI sidebar hydration. */
        sidebarStats(statsProject, sessionID, now = Date.now()) {
            if (ctx.isClosed())
                throw new Error('store closed');
            if (typeof statsProject !== 'string' || !statsProject) {
                return {
                    summaries: 0, lastSummaryAt: null, vaultRefs: 0, vaultChars: 0,
                    sessionCompactions: null, sessionAutoCompactions: null, sessionManualCompactions: null,
                    sessionCompactionReducedTokens: null,
                    sessionLastCompactionAt: null, sessionLastCompactionReason: null, sessionFirstAt: null,
                    sessionVaultRefs: null, sessionVaultChars: null,
                    sessionSavedChars: null, sessionShellSavedChars: null, sessionFilterSavedChars: null,
                    sessionPruneSavedChars: null, sessionPruneDrops: null, sessionLastSystemChars: null,
                };
            }
            const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
            const cutoff = t - ctx.retentionMs;
            const hRow = statsStmt.get(statsProject, cutoff);
            const vRow = vaultStatsStmt.get(statsProject, cutoff);
            const sid = typeof sessionID === 'string' && sessionID.trim() ? sessionID.trim().slice(0, 256) : null;
            let sessionCompactions = null;
            let sessionAutoCompactions = null;
            let sessionManualCompactions = null;
            let sessionCompactionReducedTokens = null;
            let sessionLastCompactionAt = null;
            let sessionLastCompactionReason = null;
            let sessionFirstAt = null;
            let sessionVaultRefs = null;
            let sessionVaultChars = null;
            let sessionSavedChars = null;
            let sessionShellSavedChars = null;
            let sessionFilterSavedChars = null;
            let sessionPruneSavedChars = null;
            let sessionPruneDrops = null;
            let sessionLastSystemChars = null;
            if (sid) {
                const sc = sessionCompactionsStmt.get(statsProject, sid, cutoff);
                sessionCompactions = Number(sc?.c ?? 0);
                sessionAutoCompactions = Number(sc?.auto_c ?? 0);
                sessionManualCompactions = Number(sc?.manual_c ?? 0);
                sessionCompactionReducedTokens = Number(sc?.reduced_tokens ?? 0);
                sessionLastCompactionAt = sc?.last_at == null ? null : Number(sc.last_at);
                if (sessionCompactions > 0) {
                    const lr = sessionLastReasonStmt.get(statsProject, sid, cutoff);
                    sessionLastCompactionReason = lr?.reason === 'auto' || lr?.reason === 'manual' ? lr.reason : null;
                }
                const sv = sessionVaultStatsStmt.get(statsProject, sid, cutoff);
                sessionVaultRefs = Number(sv?.c ?? 0);
                sessionVaultChars = Number(sv?.chars ?? 0);
                const ss = sessionStatsGetStmt.get(statsProject, sid, cutoff);
                sessionShellSavedChars = Number(ss?.shell_saved_chars ?? 0);
                sessionFilterSavedChars = Number(ss?.filter_saved_chars ?? 0);
                sessionPruneSavedChars = Number(ss?.vault_baseline_chars ?? 0) + Number(ss?.prune_archived_chars ?? 0) + Number(ss?.prune_active_chars ?? 0);
                sessionPruneDrops = Number(ss?.prune_archived_drops ?? 0) + Number(ss?.prune_active_drops ?? 0);
                sessionSavedChars = sessionShellSavedChars + sessionFilterSavedChars + sessionPruneSavedChars;
                const rawSys = Number(ss?.last_system_chars ?? 0);
                sessionLastSystemChars = rawSys > 0 ? rawSys : null;
                const hFirst = sc?.first_at == null ? null : Number(sc.first_at);
                const vFirst = sv?.first_at == null ? null : Number(sv.first_at);
                sessionFirstAt = hFirst !== null && vFirst !== null ? Math.min(hFirst, vFirst) : (hFirst ?? vFirst);
            }
            return {
                summaries: Number(hRow?.c ?? 0),
                lastSummaryAt: hRow?.m == null ? null : Number(hRow.m),
                vaultRefs: Number(vRow?.c ?? 0),
                vaultChars: Number(vRow?.chars ?? 0),
                sessionCompactions,
                sessionAutoCompactions,
                sessionManualCompactions,
                sessionCompactionReducedTokens,
                sessionLastCompactionAt,
                sessionLastCompactionReason,
                sessionFirstAt,
                sessionVaultRefs,
                sessionVaultChars,
                sessionSavedChars,
                sessionShellSavedChars,
                sessionFilterSavedChars,
                sessionPruneSavedChars,
                sessionPruneDrops,
                sessionLastSystemChars,
            };
        },
        addSessionToolSaved(statsProject, sessionId, kind, chars, now = Date.now()) {
            if (ctx.isClosed())
                return;
            if (typeof statsProject !== 'string' || !statsProject || typeof sessionId !== 'string' || !sessionId)
                return;
            if (kind !== 'shell' && kind !== 'filtering')
                return;
            const n = Number(chars);
            if (!Number.isFinite(n) || n <= 0)
                return;
            const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
            const sid = sessionId.slice(0, 256);
            const stmt = kind === 'shell' ? sessionStatsAddShellStmt : sessionStatsAddFilterStmt;
            stmt.run(statsProject, sid, Math.trunc(n), statsProject, sid, t - 1000, t);
            if (!ctx.memory)
                secureFile(ctx.dbPath);
        },
        updateSessionPruneActive(statsProject, sessionId, chars, drops, now = Date.now()) {
            if (ctx.isClosed())
                return;
            if (typeof statsProject !== 'string' || !statsProject || typeof sessionId !== 'string' || !sessionId)
                return;
            const c = Number(chars);
            const d = Number(drops);
            if (!Number.isFinite(c) || c < 0 || !Number.isFinite(d) || d < 0)
                return;
            if (c === 0 && d === 0)
                return;
            const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
            const sid = sessionId.slice(0, 256);
            sessionStatsUpdatePruneStmt.run(statsProject, sid, Math.trunc(c), Math.trunc(d), statsProject, sid, t - 1000, t);
            if (!ctx.memory)
                secureFile(ctx.dbPath);
        },
        updateSessionSystemChars(statsProject, sessionId, systemChars, now = Date.now()) {
            if (ctx.isClosed())
                return;
            if (typeof statsProject !== 'string' || !statsProject || typeof sessionId !== 'string' || !sessionId)
                return;
            const c = Number(systemChars);
            if (!Number.isFinite(c) || c <= 0)
                return;
            const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
            const sid = sessionId.slice(0, 256);
            sessionStatsUpdateSysStmt.run(statsProject, sid, Math.trunc(c), statsProject, sid, t - 1000, t);
            if (!ctx.memory)
                secureFile(ctx.dbPath);
        },
        bankSessionCompactionPrune(statsProject, sessionId, now = Date.now()) {
            if (ctx.isClosed())
                return;
            if (typeof statsProject !== 'string' || !statsProject || typeof sessionId !== 'string' || !sessionId)
                return;
            const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
            sessionStatsBankPruneStmt.run(t, statsProject, sessionId.slice(0, 256));
            if (!ctx.memory)
                secureFile(ctx.dbPath);
        },
        loadPruneDecisions(dropProject, sessionId, limit = 4000, now = Date.now()) {
            if (ctx.isClosed())
                return [];
            if (typeof dropProject !== 'string' || !dropProject || typeof sessionId !== 'string' || !sessionId)
                return [];
            const lim = clampInt(limit, 4000, 1, 4000);
            const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
            const rows = dropsLoadStmt.all(dropProject, sessionId.slice(0, 256), t - ctx.retentionMs, lim);
            return rows.map((r) => String(r.drop_id)).reverse();
        },
        savePruneDecisions(dropProject, sessionId, ids, now = Date.now()) {
            if (ctx.isClosed())
                return 0;
            if (typeof dropProject !== 'string' || !dropProject || typeof sessionId !== 'string' || !sessionId)
                return 0;
            const sid = sessionId.slice(0, 256);
            const batch = [];
            for (const id of ids) {
                if (typeof id === 'string' && id && id.length <= 512)
                    batch.push(id);
                if (batch.length >= 4000)
                    break;
            }
            if (!batch.length)
                return 0;
            const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
            let inserted = 0;
            db.exec('BEGIN IMMEDIATE');
            try {
                for (const id of batch) {
                    dropsInsertStmt.run(dropProject, sid, id, t);
                    inserted++;
                }
                const total = Number(dropsCountStmt.get(dropProject, sid)?.c ?? 0);
                if (total > 4000)
                    dropsEvictStmt.run(dropProject, sid, total - 4000);
                db.exec('COMMIT');
            }
            catch (err) {
                try {
                    db.exec('ROLLBACK');
                }
                catch { }
                throw err;
            }
            if (!ctx.memory)
                secureFile(ctx.dbPath);
            return inserted;
        },
        clearPruneDecisions(dropProject, sessionId) {
            if (ctx.isClosed())
                return;
            if (typeof dropProject !== 'string' || !dropProject || typeof sessionId !== 'string' || !sessionId)
                return;
            dropsClearStmt.run(dropProject, sessionId.slice(0, 256));
        },
        pruneSessionState(cutoff, project) {
            dropsPruneStmt.run(cutoff, project);
            sessionStatsPruneStmt.run(cutoff, project);
        },
    };
}

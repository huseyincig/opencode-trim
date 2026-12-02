export const SCHEMA_VERSION = 1;
export const BUSY_TIMEOUT_MS = 5000;
const TABLE_SQL = (name) => `
  CREATE TABLE ${name} (
    id INTEGER PRIMARY KEY,
    event_id TEXT NOT NULL,
    project TEXT NOT NULL,
    session_id TEXT,
    model TEXT,
    reason TEXT,
    created_at INTEGER NOT NULL,
    text TEXT NOT NULL,
    tokens_json TEXT,
    context_before_tokens INTEGER,
    context_after_tokens INTEGER,
    UNIQUE(project, event_id)
  );`;
const DERIVED_SQL = `
  CREATE INDEX IF NOT EXISTS history_project_created ON history(project, created_at);
  CREATE INDEX IF NOT EXISTS history_created ON history(created_at);
  CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(
    text, content='history', content_rowid='id', tokenize='unicode61'
  );
  CREATE TRIGGER IF NOT EXISTS history_ai AFTER INSERT ON history BEGIN
    INSERT INTO history_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS history_ad AFTER DELETE ON history BEGIN
    INSERT INTO history_fts(history_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;
  CREATE TRIGGER IF NOT EXISTS history_au AFTER UPDATE OF text ON history BEGIN
    INSERT INTO history_fts(history_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO history_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TABLE IF NOT EXISTS vault (
    id INTEGER PRIMARY KEY,
    project TEXT NOT NULL,
    session_id TEXT,
    ref_id TEXT NOT NULL,
    tool TEXT,
    target TEXT,
    tokens INTEGER,
    line_count INTEGER,
    created_at INTEGER NOT NULL,
    completeness TEXT NOT NULL DEFAULT 'redacted-original',
    text TEXT NOT NULL,
    UNIQUE(project, ref_id)
  );
  CREATE INDEX IF NOT EXISTS vault_project_created ON vault(project, created_at, id);
  CREATE TABLE IF NOT EXISTS prune_decisions (
    project TEXT NOT NULL,
    session_id TEXT NOT NULL,
    drop_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (project, session_id, drop_id)
  );
  CREATE INDEX IF NOT EXISTS prune_decisions_session ON prune_decisions(project, session_id, created_at);
  CREATE TABLE IF NOT EXISTS session_stats (
    project TEXT NOT NULL,
    session_id TEXT NOT NULL,
    shell_saved_chars INTEGER NOT NULL DEFAULT 0,
    filter_saved_chars INTEGER NOT NULL DEFAULT 0,
    prune_archived_chars INTEGER NOT NULL DEFAULT 0,
    prune_active_chars INTEGER NOT NULL DEFAULT 0,
    prune_archived_drops INTEGER NOT NULL DEFAULT 0,
    prune_active_drops INTEGER NOT NULL DEFAULT 0,
    last_system_chars INTEGER NOT NULL DEFAULT 0,
    vault_baseline_chars INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (project, session_id)
  );
  CREATE INDEX IF NOT EXISTS session_stats_project_updated ON session_stats(project, updated_at);`;
/** True when `history` still carries the legacy global UNIQUE(event_id) constraint. */
function hasGlobalEventIdUnique(db) {
    for (const ix of db.prepare('PRAGMA index_list(history)').all()) {
        if (!ix.unique || ix.origin === 'pk')
            continue;
        const cols = db.prepare('SELECT name FROM pragma_index_info(?)').all(String(ix.name)).map((c) => c.name);
        if (cols.length === 1 && cols[0] === 'event_id')
            return true;
    }
    return false;
}
function tableExists(db) {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'history'").get();
}
/** Add additive vault.completeness column on pre-0.13 databases idempotently inside the active write transaction. */
export function ensureVaultCompletenessColumn(db) {
    const vCols = db.prepare('PRAGMA table_info(vault)').all();
    if (vCols.length && !vCols.some((c) => c.name === 'completeness')) {
        db.exec("ALTER TABLE vault ADD COLUMN completeness TEXT NOT NULL DEFAULT 'redacted-original'");
    }
}
/** Add additive session_stats columns on pre-0.13.8 databases and seed vault_baseline_chars once inside the active write transaction. */
export function ensureSessionStatsColumns(db) {
    const sCols = db.prepare('PRAGMA table_info(session_stats)').all();
    if (!sCols.length)
        return;
    if (!sCols.some((c) => c.name === 'last_system_chars')) {
        db.exec('ALTER TABLE session_stats ADD COLUMN last_system_chars INTEGER NOT NULL DEFAULT 0');
    }
    if (!sCols.some((c) => c.name === 'vault_baseline_chars')) {
        db.exec('ALTER TABLE session_stats ADD COLUMN vault_baseline_chars INTEGER NOT NULL DEFAULT 0');
        // One-time seed for existing v0.13.7 rows: capture pre-existing vault chars strictly older than updated_at so Saved is never frozen or shrunk by vault eviction.
        db.exec(`
      UPDATE session_stats
      SET vault_baseline_chars = COALESCE((
        SELECT SUM(LENGTH(v.text)) FROM vault v
        WHERE v.project = session_stats.project
          AND v.session_id = session_stats.session_id
          AND v.created_at < session_stats.updated_at
      ), 0)
    `);
    }
}
/**
 * Create the schema or migrate a legacy one (global UNIQUE(event_id)) to UNIQUE(project, event_id).
 * Migration is one BEGIN IMMEDIATE transaction that copies every row with its id, rebuilds the FTS
 * index and bumps user_version; any error rolls back and leaves the old data untouched. The legacy
 * check is repeated after the write lock is taken so concurrent openers migrate at most once.
 */
export function initSchema(db) {
    if (!tableExists(db)) {
        db.exec('BEGIN IMMEDIATE');
        try {
            if (!tableExists(db))
                db.exec(TABLE_SQL('history'));
            db.exec(DERIVED_SQL);
            ensureVaultCompletenessColumn(db);
            ensureSessionStatsColumns(db);
            db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
            db.exec('COMMIT');
        }
        catch (error) {
            try {
                db.exec('ROLLBACK');
            }
            catch { }
            throw error;
        }
        return;
    }
    if (!hasGlobalEventIdUnique(db)) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const hadFts = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'history_fts'").get();
            const auTrig = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'history_au'").get();
            if (auTrig && typeof auTrig.sql === 'string' && !/AFTER\s+UPDATE\s+OF\s+text\b/i.test(auTrig.sql)) {
                db.exec('DROP TRIGGER IF EXISTS history_au');
            }
            db.exec(DERIVED_SQL); // pre-existing composite table: just make sure derived objects exist
            ensureVaultCompletenessColumn(db);
            ensureSessionStatsColumns(db);
            if (!hadFts) {
                db.exec("INSERT INTO history_fts(history_fts) VALUES('rebuild')");
            }
            const v = Number(db.prepare('PRAGMA user_version').get()?.user_version);
            if (v < SCHEMA_VERSION)
                db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
            db.exec('COMMIT');
        }
        catch (error) {
            try {
                db.exec('ROLLBACK');
            }
            catch { }
            throw error;
        }
        return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
        if (hasGlobalEventIdUnique(db)) {
            db.exec(`
        DROP TRIGGER IF EXISTS history_ai;
        DROP TRIGGER IF EXISTS history_ad;
        DROP TRIGGER IF EXISTS history_au;
        DROP TABLE IF EXISTS history_fts;
        DROP INDEX IF EXISTS history_project_created;
        DROP INDEX IF EXISTS history_created;
        ALTER TABLE history RENAME TO history_legacy;
      `);
            db.exec(TABLE_SQL('history'));
            db.exec(`
        INSERT INTO history
          (id, event_id, project, session_id, model, reason, created_at, text, tokens_json,
           context_before_tokens, context_after_tokens)
        SELECT id, event_id, project, session_id, model, reason, created_at, text, tokens_json,
               context_before_tokens, context_after_tokens
        FROM history_legacy ORDER BY id;
        DROP TABLE history_legacy;
      `);
        }
        db.exec(DERIVED_SQL);
        ensureVaultCompletenessColumn(db);
        ensureSessionStatsColumns(db);
        db.exec("INSERT INTO history_fts(history_fts) VALUES('rebuild')");
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        db.exec('COMMIT');
    }
    catch (error) {
        try {
            db.exec('ROLLBACK');
        }
        catch { }
        throw error;
    }
}

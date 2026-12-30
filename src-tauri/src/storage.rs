//! Single-writer board state. Imports rebuild only known tables in a private
//! sibling file. No source triggers, connector queues or host caches cross over.
use anyhow::{ensure, Context, Result};
use fs2::FileExt;
use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
#[cfg(unix)]
use std::{
    fs::Permissions,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
};
use std::{
    fs::{self, File, OpenOptions},
    path::Path,
};
use tempfile::NamedTempFile;

pub(crate) fn visible_at(row: &Value) -> Option<f64> {
    match (row["updatedAt"].as_f64(), row["todoLinkedAt"].as_f64()) {
        (Some(updated), Some(linked)) => Some(updated.max(linked)),
        (None, None) if crate::harnesses::kind(row) != "codex" => {
            // An undated source has no native activity time. The local
            // resolution event still belongs in this board's history.
            row["resolutionEvents"].as_array()?.last()?["at"]
                .as_i64()
                .map(|ms| ms as f64 / 1000.)
        }
        (updated, linked) => updated.or(linked),
    }
}

const SCHEMA: &str = "
CREATE TABLE migrations(name TEXT PRIMARY KEY) STRICT;
CREATE TABLE tasks(id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
    instance_id TEXT, thread_id TEXT, updated_at REAL NOT NULL, later INTEGER NOT NULL, position INTEGER NOT NULL) STRICT;
CREATE INDEX tasks_position ON tasks(position);
CREATE INDEX tasks_instance_updated ON tasks(instance_id, updated_at);
CREATE INDEX tasks_instance_later ON tasks(instance_id, later);
CREATE TABLE task_sessions(task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    environment TEXT NOT NULL, harness TEXT NOT NULL, profile TEXT NOT NULL, native_id TEXT NOT NULL,
    PRIMARY KEY(environment,harness,profile,native_id)) STRICT;
CREATE INDEX task_sessions_owner ON task_sessions(task_id);
CREATE TABLE instances(id TEXT PRIMARY KEY,payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE TABLE settings(key TEXT PRIMARY KEY,payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
CREATE TABLE browser_preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
CREATE TABLE browser_preferences_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
";

struct WriterLock(File);

impl Drop for WriterLock {
    fn drop(&mut self) {
        // Release ownership after SQLite closes even if a concurrent process
        // launch briefly holds a duplicate descriptor between fork and exec.
        let _ = FileExt::unlock(&self.0);
    }
}

pub struct Store {
    pub db: Connection,
    _lock: WriterLock,
}

fn connect(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;")?;
    Ok(db)
}

fn version(db: &Connection) -> Result<i64> {
    let version = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(version <= 3, "Board database requires a newer app.");
    Ok(version)
}

fn verify(db: &Connection) -> Result<()> {
    let result: String = db.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    ensure!(result == "ok", "Board integrity check failed");
    ensure!(
        !db.prepare("PRAGMA foreign_key_check")?.exists([])?,
        "Broken board references"
    );
    Ok(())
}

fn copy_tables(from: &Connection, to: &Connection) -> Result<()> {
    let v = version(from)?;
    ensure!((0..=3).contains(&v), "Invalid board version");
    verify(from)?;
    for (table, columns) in [
        ("migrations", "name"),
        (
            "tasks",
            "id,payload,instance_id,thread_id,updated_at,later,position",
        ),
        ("settings", "key,payload"),
        ("instances", "id,payload"),
        ("browser_preferences", "key,value"),
        ("browser_preferences_meta", "key,value"),
        (
            "task_sessions",
            "task_id,environment,harness,profile,native_id",
        ),
    ] {
        let exists = from
            .prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'")?
            .exists([table])?;
        if table == "task_sessions" && v < 2 {
            continue;
        }
        if !exists && (table.starts_with("browser_") || (v == 0 && table != "tasks")) {
            continue;
        }
        ensure!(exists, "Missing board table {table}");
        let mut query = from.prepare(&format!("SELECT {columns} FROM {table} ORDER BY rowid"))?;
        let n = query.column_count();
        let mut rows = query.query([])?;
        let marks = vec!["?"; n].join(",");
        let mut insert = to.prepare(&format!("INSERT INTO {table} VALUES({marks})"))?;
        while let Some(row) = rows.next()? {
            let values = (0..n)
                .map(|i| row.get::<_, rusqlite::types::Value>(i))
                .collect::<rusqlite::Result<Vec<_>>>()?;
            insert.execute(params_from_iter(values))?;
        }
    }
    if v < 2 {
        to.execute("UPDATE tasks SET payload=json_set(payload,'$.instanceId',instance_id,'$.threadId',thread_id) WHERE json_extract(payload,'$.instanceId') IS NULL OR json_extract(payload,'$.threadId') IS NULL",[])?;
        // Older payloads can omit the two indexed fields. The v1 columns
        // already contain the resolved profile and native session ID.
        to.execute("INSERT INTO task_sessions SELECT id,'local','codex',instance_id,thread_id FROM tasks WHERE instance_id IS NOT NULL AND thread_id IS NOT NULL",[])?;
    }
    Ok(())
}

// Keep notes already displayed on a chat. Never transfer prompts, drafts or
// unattached records to the task table.
fn preserve_notes(from: &Connection, to: &Connection) -> Result<()> {
    if !from
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='todos'")?
        .exists([])?
    {
        return Ok(());
    }
    let mut notes=from.prepare(
        "SELECT instance_id,thread_id,json_extract(payload,'$.note') FROM todos
         WHERE instance_id IS NOT NULL AND thread_id IS NOT NULL AND json_type(payload,'$.note')='text'
         ORDER BY position")?;
    let mut update = to.prepare(
        "UPDATE tasks SET payload=json_set(payload,'$.note',?3)
         WHERE instance_id=?1 AND thread_id=?2 AND json_extract(payload,'$.note') IS NULL",
    )?;
    let mut rows = notes.query([])?;
    while let Some(row) = rows.next()? {
        update.execute([row.get::<_, String>(0)?, row.get(1)?, row.get(2)?])?;
    }
    Ok(())
}

fn clean_layout(db: &Connection) -> Result<()> {
    db.execute("DELETE FROM migrations WHERE name='todos'", [])?;
    let cache: Option<String> = db
        .query_row(
            "SELECT value FROM browser_preferences WHERE key='jab-collapsed-columns'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(mut columns) =
        cache.and_then(|value| serde_json::from_str::<Vec<String>>(&value).ok())
    {
        columns.retain(|id| id != "todo");
        db.execute(
            "UPDATE browser_preferences SET value=? WHERE key='jab-collapsed-columns'",
            [serde_json::to_string(&columns)?],
        )?;
    }
    let saved: Option<String> = db
        .query_row(
            "SELECT payload FROM settings WHERE key='column-layout'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(saved) = saved {
        let mut layout: Value = serde_json::from_str(&saved)?;
        if let Some(columns) = layout["collapsedColumns"].as_array_mut() {
            columns.retain(|id| id != "todo");
            db.execute(
                "UPDATE settings SET payload=? WHERE key='column-layout'",
                [layout.to_string()],
            )?;
        }
    }
    Ok(())
}

fn upgrade_v2(db: &Connection) -> Result<()> {
    // Roll back atomically if any step fails. Do not create another copy of
    // the outbox in a backup file while retiring it.
    db.execute_batch("PRAGMA secure_delete=ON;")?;
    let tx = db.unchecked_transaction()?;
    preserve_notes(&tx, &tx)?;
    tx.execute_batch("DROP TABLE IF EXISTS todos;")?;
    clean_layout(&tx)?;
    verify(&tx)?;
    tx.pragma_update(None, "user_version", 3)?;
    tx.commit()?;
    Ok(())
}

impl Store {
    pub fn open(dir: &Path, import: Option<&Path>) -> Result<Self> {
        Self::open_with_profile(dir, import, "local")
    }
    pub fn open_with_profile(dir: &Path, import: Option<&Path>, legacy_id: &str) -> Result<Self> {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        builder.recursive(true).create(dir)?;
        ensure!(
            dir.symlink_metadata()?.is_dir(),
            "Invalid application data directory"
        );
        #[cfg(unix)]
        fs::set_permissions(dir, Permissions::from_mode(0o700))?;
        let mut options = OpenOptions::new();
        #[cfg(unix)]
        options.mode(0o600);
        let lock = options
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("board.lock"))?;
        lock.try_lock_exclusive()
            .context("Another app is using the board")?;
        let lock = WriterLock(lock);
        let path = dir.join("board.sqlite");
        let existing = path.try_exists()?;
        let source = import.map(fs::canonicalize).transpose()?;
        if existing {
            ensure!(path.symlink_metadata()?.is_file(), "Invalid database path");
            #[cfg(unix)]
            fs::set_permissions(&path, Permissions::from_mode(0o600))?;
            let db = connect(&path)?;
            let current = version(&db)?;
            if current >= 2 {
                let store = Self { db, _lock: lock };
                if let Some(source) = source {
                    ensure!(
                        store.setting("desktop-import")? == json!(source),
                        "Cannot overwrite an existing board"
                    );
                }
                if current == 2 {
                    upgrade_v2(&store.db)?;
                }
                return Ok(store);
            }
            ensure!(
                source.is_none(),
                "Upgrade the existing board before importing"
            );
            let backup = tempfile::Builder::new()
                .prefix("backup-")
                .suffix(".sqlite")
                .tempfile_in(dir)?;
            db.backup("main", backup.path(), None)?;
            backup.as_file().sync_all()?;
            backup.keep()?;
        }
        let stage = NamedTempFile::new_in(dir)?;
        let store = Self {
            db: connect(stage.path())?,
            _lock: lock,
        };
        let tx = store.db.unchecked_transaction()?;
        tx.execute_batch(SCHEMA)?;
        if let Some(input) = source.as_deref().or(existing.then_some(path.as_path())) {
            let folder = if input.is_dir() {
                input
            } else {
                input.parent().context("Invalid board path")?
            };
            let custom = input.is_file() && input.extension().is_some_and(|s| s == "json");
            ensure!(
                !custom || input.file_name().is_none_or(|n| n != "todos.json"),
                "Choose a board database or tasks file."
            );
            let database = if custom || input.is_dir() {
                folder.join("board.sqlite")
            } else {
                input.to_owned()
            };
            let sqlite = database.try_exists()?;
            if sqlite {
                ensure!(
                    database.symlink_metadata()?.is_file(),
                    "Invalid source database"
                );
                for suffix in ["-journal", "-wal", "-shm"] {
                    let mut journal = database.as_os_str().to_owned();
                    journal.push(suffix);
                    ensure!(
                        !Path::new(&journal).try_exists()?,
                        "Stop the old board and close its SQLite journal before importing"
                    );
                }
                let old = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                old.execute_batch("PRAGMA trusted_schema=OFF; BEGIN")?;
                copy_tables(&old, &tx)?;
                if version(&old)? <= 2 {
                    preserve_notes(&old, &tx)?;
                }
            }
            let found = store.legacy(folder, custom.then_some(input), legacy_id)?;
            // A portable board is never authority to start a local executable
            // or read a new directory. Keep task associations for reattachment.
            tx.execute("DELETE FROM instances WHERE coalesce(json_extract(payload,'$.harness'),'codex') <> 'codex'", [])?;
            tx.execute("DELETE FROM settings WHERE key GLOB 'monitor.v1.*'", [])?;
            ensure!(sqlite || found, "No board files found");
            if !existing {
                store.save_setting("desktop-import", &json!(input))?;
            }
        }
        crate::platform::profiles(store.instances()?)?;
        store.preferences()?;
        for name in ["settings", "column-layout"] {
            let setting = store.setting(name)?;
            if !setting.is_null() {
                validate(name, &setting)?;
            }
        }
        for row in store.tasks()? {
            store.associate(&row)?;
        }
        clean_layout(&tx)?;
        verify(&tx)?;
        tx.pragma_update(None, "user_version", 3)?;
        tx.commit()?;
        drop(store.db);
        stage.as_file().sync_all()?;
        if existing {
            stage.persist(&path)?;
        } else {
            stage.persist_noclobber(&path)?;
        }
        Ok(Self {
            db: connect(&path)?,
            _lock: store._lock,
        })
    }

    fn legacy(&self, folder: &Path, custom: Option<&Path>, profile: &str) -> Result<bool> {
        let mut found = false;
        for table in ["tasks", "instances", "settings", "column-layout"] {
            if self
                .db
                .prepare("SELECT 1 FROM migrations WHERE name=?")?
                .exists([table])?
            {
                continue;
            }
            let default = folder.join(format!("{table}.json"));
            let path = if table == "tasks" {
                custom.unwrap_or(&default)
            } else {
                &default
            };
            if path.try_exists()? {
                ensure!(path.symlink_metadata()?.is_file(), "Invalid {table} file");
                let data: Value = serde_json::from_slice(&fs::read(path)?)
                    .with_context(|| format!("Could not migrate {table}"))?;
                found = true;
                match table {
                    "tasks" => {
                        for raw in data.as_array().context("Expected a board array")? {
                            let mut row = raw.clone();
                            let id = identifier(raw)?;
                            let instance = raw["instanceId"].as_str().unwrap_or(profile);
                            let thread = raw["threadId"].as_str().unwrap_or(id);
                            row["id"] = json!(format!("{instance}-{thread}"));
                            row["instanceId"] = json!(instance);
                            row["threadId"] = json!(thread);
                            ensure!(
                                !self
                                    .db
                                    .prepare(&format!("SELECT 1 FROM {table} WHERE id=?"))?
                                    .exists([identifier(&row)?])?,
                                "Duplicate {table} ID"
                            );
                            self.write(&row)?;
                        }
                    }
                    "instances" => self.save_instances(&data)?,
                    _ => {
                        validate(table, &data)?;
                        self.save_setting(table, &data)?;
                    }
                }
            }
            self.db
                .execute("INSERT INTO migrations VALUES(?)", [table])?;
        }
        Ok(found)
    }

    pub fn row(&self, id: &str) -> Result<Option<Value>> {
        let sql = "SELECT payload FROM tasks WHERE id=?";
        let payload: Option<String> = self.db.query_row(sql, [id], |r| r.get(0)).optional()?;
        payload
            .map(|data| Ok(serde_json::from_str(&data)?))
            .transpose()
    }

    // Skip archived payloads before deserialization. Board::task_column handles
    // settings-dependent resolution (for example, merged pull requests).
    pub fn board_candidates(&self, since: i64) -> Result<Vec<Value>> {
        let mut query = self.db.prepare(
            "SELECT payload FROM tasks WHERE updated_at>=?1 OR (
                updated_at=0 AND json_extract(payload,'$.harness') <> 'codex'
                AND json_extract(payload,'$.resolutionEvents[#-1].at') >= ?1*1000
            ) OR (
                json_extract(payload,'$.manualDone') IS NOT 1 AND
                json_extract(payload,'$.autoResolve.state') IS NOT 'resolved'
            ) ORDER BY position,rowid",
        )?;
        let data = query.query_map([since], |row| row.get::<_, String>(0))?;
        data.map(|item| Ok(serde_json::from_str(&item?)?)).collect()
    }

    pub fn due(&self, now: i64) -> Result<Vec<Value>> {
        let mut query = self.db.prepare(
            "SELECT payload FROM tasks WHERE json_extract(payload,'$.autoResolve.state')='pending'
             AND json_extract(payload,'$.autoResolve.deadline')<=?",
        )?;
        let data = query.query_map([now], |row| row.get::<_, String>(0))?;
        data.map(|item| Ok(serde_json::from_str(&item?)?)).collect()
    }

    pub fn tasks(&self) -> Result<Vec<Value>> {
        let mut statement = self
            .db
            .prepare("SELECT id,payload FROM tasks ORDER BY position,rowid")?;
        let mut rows = statement.query([])?;
        let mut result = vec![];
        while let Some(row) = rows.next()? {
            let payload: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
            ensure!(
                identifier(&payload)? == row.get::<_, String>(0)?,
                "Inconsistent record ID"
            );
            result.push(payload);
        }
        Ok(result)
    }

    fn atomic(&self, op: impl FnOnce() -> Result<()>) -> Result<()> {
        if !self.db.is_autocommit() {
            return op();
        }
        let tx = self.db.unchecked_transaction()?;
        op()?;
        tx.commit()?;
        Ok(())
    }

    pub fn put(&self, row: &Value) -> Result<()> {
        self.atomic(|| {
            self.write(row)?;
            self.associate(row)
        })
    }

    fn write(&self, row: &Value) -> Result<()> {
        let id = identifier(row)?;
        let profile = row["instanceId"].as_str();
        let thread = row["threadId"].as_str();
        // Keep a newly linked Todo visible for its first day on this board,
        // even if Codex finished while JAB was closed. Preserve native dates.
        let visible_at = visible_at(row).unwrap_or_default();
        self.db.execute("INSERT INTO tasks VALUES (?,?,?,?,?,?,(SELECT coalesce(max(position),-1)+1 FROM tasks))
                ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,instance_id=excluded.instance_id,thread_id=excluded.thread_id,updated_at=excluded.updated_at,later=excluded.later",
                params![id,row.to_string(),profile,thread,visible_at,row["later"].as_bool().unwrap_or(false)])?;
        Ok(())
    }

    fn associate(&self, row: &Value) -> Result<()> {
        if let Some(thread) = row["threadId"].as_str() {
            let profile = row["instanceId"].as_str().context("Missing task profile")?;
            ensure!(
                !profile.is_empty() && !thread.is_empty(),
                "Missing session identifier"
            );
            let id = identifier(row)?;
            let environment = row["environmentId"].as_str().unwrap_or("local");
            let harness = crate::harnesses::kind(row);
            if let Some(owner) = self.session_id(environment, harness, profile, thread)? {
                ensure!(
                    owner == id,
                    "Session is already associated with another task"
                );
            } else {
                self.db.execute(
                    "INSERT INTO task_sessions VALUES(?,?,?,?,?)",
                    [id, environment, harness, profile, thread],
                )?;
            }
        }
        Ok(())
    }

    pub fn task_id(
        &self,
        environment: &str,
        profile: &str,
        thread: &str,
    ) -> Result<Option<String>> {
        self.session_id(environment, "codex", profile, thread)
    }

    pub fn session_id(
        &self,
        environment: &str,
        harness: &str,
        profile: &str,
        native: &str,
    ) -> Result<Option<String>> {
        Ok(self.db.query_row("SELECT task_id FROM task_sessions WHERE environment=? AND harness=? AND profile=? AND native_id=?",[environment,harness,profile,native],|r|r.get(0)).optional()?)
    }

    // Keep in-progress inventories out of task state. One bounded list per
    // page survives restart without copying the whole inventory on every poll.
    pub(crate) fn stage_inventory(&self, profile: &str, ids: &Value) -> Result<()> {
        self.save_setting(
            &format!("monitor.v1.inventory.{profile}.{}", uuid::Uuid::new_v4()),
            ids,
        )
    }

    pub(crate) fn clear_inventory(&self, profile: &str) -> Result<()> {
        self.db.execute(
            "DELETE FROM settings WHERE key GLOB ?1",
            [format!("monitor.v1.inventory.{profile}.*")],
        )?;
        Ok(())
    }

    pub(crate) fn reconcile_inventory(
        &self,
        environment: &str,
        harness: &str,
        profile: &str,
        ids: &Value,
    ) -> Result<bool> {
        let mut query = self.db.prepare(
            "WITH present(id) AS (
                SELECT value FROM json_each(?4)
                UNION ALL
                SELECT j.value FROM settings s, json_each(s.payload) j WHERE s.key GLOB ?5
             )
             SELECT task_id, native_id IN (SELECT id FROM present)
             FROM task_sessions WHERE environment=?1 AND harness=?2 AND profile=?3",
        )?;
        let mut rows = query.query(params![
            environment,
            harness,
            profile,
            ids,
            format!("monitor.v1.inventory.{profile}.*")
        ])?;
        let mut seen = false;
        while let Some(row) = rows.next()? {
            if row.get::<_, bool>(1)? {
                seen = true;
                continue;
            }
            let id: String = row.get(0)?;
            // Preserve all manual fields, links and cached messages. Missing
            // sessions are stale, never evidence of a completed turn.
            self.db.execute("UPDATE tasks SET payload=json_set(payload,'$.sourceStatus','stale','$.attentionReason',NULL)
                WHERE id=?1 AND instance_id=?2 AND json_extract(payload,'$.harness')=?3
                AND json_extract(payload,'$.sourceStatus') IS NOT 'stale'",params![id,profile,harness])?;
        }
        self.clear_inventory(profile)?;
        Ok(seen)
    }

    pub fn setting(&self, key: &str) -> Result<Value> {
        let saved: Option<String> = self
            .db
            .query_row("SELECT payload FROM settings WHERE key=?", [key], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(serde_json::from_str(saved.as_deref().unwrap_or("null"))?)
    }

    pub fn save_setting(&self, key: &str, value: &Value) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO settings VALUES(?,?)",
            params![key, value.to_string()],
        )?;
        Ok(())
    }

    pub fn instances(&self) -> Result<Option<Value>> {
        let mut result = json!({});
        let mut query = self.db.prepare("SELECT id,payload FROM instances")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let entry: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
            ensure!(entry.is_object(), "Invalid profile");
            result[row.get::<_, String>(0)?] = entry;
        }
        Ok(
            (self.setting("instances-initialized")? == true || result != json!({}))
                .then_some(result),
        )
    }

    pub fn save_instances(&self, instances: &Value) -> Result<()> {
        self.atomic(|| {
            self.db.execute("DELETE FROM instances", [])?;
            for (id, entry) in instances.as_object().context("Invalid profiles")? {
                ensure!(entry.is_object(), "Invalid profile");
                self.db.execute(
                    "INSERT INTO instances VALUES(?,?)",
                    params![id, entry.to_string()],
                )?;
            }
            self.save_setting("instances-initialized", &json!(true))
        })
    }

    pub fn preferences(&self) -> Result<Value> {
        let mut result = json!({});
        let mut q = self
            .db
            .prepare("SELECT key,value FROM browser_preferences")?;
        let mut rows = q.query([])?;
        while let Some(row) = rows.next()? {
            result[row.get::<_, String>(0)?] = Value::String(row.get(1)?);
        }
        Ok(result)
    }

    pub fn update_preferences(&self, body: &Value) -> Result<Value> {
        const KEYS: [&str; 19] = [
            "jab-environment-filter",
            "jab-harness-filter",
            "jab-profile-filter",
            "jab-theme",
            "jab-sound",
            "jab-card-click",
            "jab-hover-actions",
            "jab-runtime-indicator",
            "jab-sort",
            "jab-sidebar",
            "jab-sidebar-width",
            "jab-status-filter",
            "jab-collapsed-projects",
            "jab-pinned-projects",
            "jab-closed-projects",
            "jab-hide-projects",
            "jab-collapsed-columns",
            "jab-task-preferences",
            "jab-todo-defaults",
        ];
        const INVALID: &str = "Send known preference keys with text values or null.";
        const LIMIT: usize = 5 * 1024 * 1024;
        ensure!(body.as_object().is_some_and(|o| o.len() == 1), INVALID);
        let legacy = body.get("legacy").is_some();
        let changes = body[if legacy { "legacy" } else { "changes" }]
            .as_object()
            .context(INVALID)?;
        let mut length = 0;
        for (key, value) in changes {
            ensure!(
                KEYS.contains(&key.as_str()) && (value.is_string() || (!legacy && value.is_null())),
                INVALID
            );
            length += value.as_str().unwrap_or_default().encode_utf16().count();
            ensure!(length <= LIMIT, INVALID);
        }
        self.atomic(|| {
            if legacy
                && self
                    .db
                    .prepare("SELECT 1 FROM browser_preferences_meta WHERE key='legacy-imported'")?
                    .exists([])?
            {
                return Ok(());
            }
            for (key, value) in changes {
                if let Some(text) = value.as_str() {
                    let sql = if legacy {
                        "INSERT OR IGNORE INTO browser_preferences VALUES(?,?)"
                    } else {
                        "INSERT OR REPLACE INTO browser_preferences VALUES(?,?)"
                    };
                    self.db.execute(sql, params![key, text])?;
                } else {
                    self.db
                        .execute("DELETE FROM browser_preferences WHERE key=?", [key])?;
                }
            }
            let next = self.preferences()?;
            ensure!(
                next.as_object()
                    .unwrap()
                    .values()
                    .filter_map(Value::as_str)
                    .map(|s| s.encode_utf16().count())
                    .sum::<usize>()
                    <= LIMIT,
                INVALID
            );
            if legacy {
                self.db.execute(
                    "INSERT INTO browser_preferences_meta VALUES('legacy-imported','1')",
                    [],
                )?;
            }
            Ok(())
        })?;
        self.preferences()
    }
}

fn identifier(row: &Value) -> Result<&str> {
    row["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .context("Missing record ID")
}

fn validate(name: &str, data: &Value) -> Result<()> {
    let valid = if name == "settings" {
        let a = &data["autoResolve"];
        a["enabled"].is_boolean()
            && a["delaySeconds"]
                .as_u64()
                .is_some_and(|d| (1..=3600).contains(&d))
            && a.get("resolvePulls").is_none_or(Value::is_boolean)
            && a.get("maxUserMessages")
                .is_none_or(|n| n.as_u64().is_some_and(|n| n <= 1000000))
            && a.get("shortTaskSeconds")
                .is_none_or(|n| n.as_u64().is_some_and(|n| (1..=86400).contains(&n)))
    } else {
        data.get("widthMode")
            .is_none_or(|v| matches!(v.as_str(), Some("full" | "limited")))
            && data["revision"].as_u64().is_some_and(|n| n > 0)
            && data["collapsedColumns"].as_array().is_some_and(|columns| {
                columns.iter().all(|v| {
                    matches!(v.as_str(), Some("todo" | "open" | "later" | "resolved"))
                        || v.as_str().is_some_and(crate::columns::custom_id)
                })
            })
    };
    ensure!(valid, "Invalid legacy {name}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[cfg(unix)]
    #[test]
    fn harnesses_peer_start_cannot_extend_the_board_lock() -> Result<()> {
        let dir = tempdir()?;
        let first = Store::open(dir.path(), None)?;
        // A process starting in another thread may still have the same open
        // file description until exec closes its inherited descriptors.
        let inherited = first._lock.0.try_clone()?;
        assert!(Store::open(dir.path(), None).is_err());
        drop(first);
        let second = Store::open(dir.path(), None)?;
        drop(inherited);
        assert!(Store::open(dir.path(), None).is_err());
        drop(second);
        Ok(())
    }

    #[test]
    fn legacy_import_and_restart() -> Result<()> {
        let old = tempdir()?;
        let dir = tempdir()?;
        let custom = old.path().join("custom.json");
        let tasks = json!([{"id":"chat","note":"Keep","updatedAt":123}]).to_string();
        fs::write(&custom, &tasks)?;
        fs::write(old.path().join("todos.json"),json!([{"id":"a","prompt":"Private prompt","skills":["/skill/SKILL.md"],"status":"draft"},{"id":"b","status":"sending"}]).to_string())?;
        fs::write(
            old.path().join("instances.json"),
            json!({"demo":{"name":"Demo","enabled":true}}).to_string(),
        )?;
        fs::write(
            old.path().join("column-layout.json"),
            json!({"collapsedColumns":["resolved"],"revision":5}).to_string(),
        )?;
        let settings = old.path().join("settings.json");
        for bad in ["{", r#"{"autoResolve":{"enabled":true,"delaySeconds":-1}}"#] {
            fs::write(&settings, bad)?;
            assert!(Store::open(dir.path(), Some(&custom)).is_err());
            assert!(!dir.path().join("board.sqlite").exists());
        }
        fs::write(
            settings,
            json!({"autoResolve":{"enabled":false,"delaySeconds":30}}).to_string(),
        )?;
        assert!(Store::open(dir.path(), Some(&old.path().join("todos.json"))).is_err());
        let s = Store::open_with_profile(dir.path(), Some(&custom), "demo")?;
        assert!(Store::open(dir.path(), None).is_err());
        #[cfg(unix)]
        assert_eq!(
            fs::metadata(dir.path().join("board.sqlite"))?
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        assert_eq!(
            s.task_id("local", "demo", "chat")?.as_deref(),
            Some("demo-chat")
        );
        assert_eq!(s.tasks()?[0]["note"], "Keep");
        assert_eq!(s.instances()?.unwrap()["demo"]["name"], "Demo");
        assert_eq!(s.setting("column-layout")?["revision"], 5);
        assert!(!s.db.table_exists(None, "todos")?);
        s.db.execute("DELETE FROM tasks WHERE id='demo-chat'", [])?;
        drop(s);
        let s = Store::open(dir.path(), Some(&custom))?;
        assert!(!s.db.table_exists(None, "todos")?);
        assert!(s.tasks()?.is_empty());
        assert_eq!(fs::read_to_string(custom)?, tasks);
        Ok(())
    }

    #[test]
    fn copy_v1_without_resurrection() -> Result<()> {
        let old = tempdir()?;
        let dir = tempdir()?;
        let path = old.path().join("board.sqlite");
        let db = Connection::open(&path)?;
        db.execute_batch(SCHEMA)?;
        db.execute_batch(
            "DROP TABLE task_sessions; PRAGMA user_version=1;
        INSERT INTO migrations VALUES ('tasks');
        INSERT INTO browser_preferences VALUES('jab-theme','dark');
        INSERT INTO browser_preferences_meta VALUES('legacy-imported','1');",
        )?;
        db.execute(
            "INSERT INTO tasks VALUES('stable',?,'demo','chat',0,0,11)",
            [
                json!({"id":"stable","instanceId":"demo","threadId":"chat","pull":{"number":9}})
                    .to_string(),
            ],
        )?;
        drop(db);
        fs::write(old.path().join("tasks.json"), "broken")?;
        let before = fs::read(&path)?;
        let s = Store::open(dir.path(), Some(old.path()))?;
        assert_eq!(before, fs::read(&path)?);
        assert_eq!(s.tasks()?[0]["pull"]["number"], 9);
        assert_eq!(s.task_id("local", "demo", "chat")?.unwrap(), "stable");
        assert_eq!(
            s.db.query_row("SELECT position FROM tasks", [], |r| r.get::<_, i64>(0))?,
            11
        );
        assert_eq!(
            s.update_preferences(&json!({"legacy":{"jab-sort":"foo"}}))?,
            json!({"jab-theme":"dark"})
        );
        drop(s);
        assert!(Store::open(dir.path(), Some(&path)).is_err());
        Connection::open(&path)?.execute_batch("PRAGMA user_version=4")?;
        assert!(Store::open(tempdir()?.path(), Some(&path)).is_err());
        Ok(())
    }

    #[test]
    fn upgrade_preserves_a_cold_backup() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("board.sqlite");
        let db = Connection::open(&path)?;
        db.execute_batch(SCHEMA)?;
        db.execute_batch("DROP TABLE task_sessions; PRAGMA user_version=1;")?;
        db.execute(
            "INSERT INTO tasks VALUES('stable',?,'demo','chat',0,0,11)",
            [json!({"id":"stable"}).to_string()],
        )?;
        drop(db);
        let store = Store::open(dir.path(), None)?;
        assert_eq!(
            store.task_id("local", "demo", "chat")?.as_deref(),
            Some("stable")
        );
        let backup = fs::read_dir(dir.path())?
            .flatten()
            .find(|entry| entry.file_name().to_string_lossy().starts_with("backup-"))
            .unwrap();
        assert_eq!(version(&Connection::open(backup.path())?)?, 1);
        assert_eq!(version(&store.db)?, 3);
        Ok(())
    }

    #[test]
    fn retire_v2_outbox_without_losing_chat_notes() -> Result<()> {
        let dir = tempdir()?;
        let db = Connection::open(dir.path().join("board.sqlite"))?;
        db.execute_batch(SCHEMA)?;
        db.execute_batch(r#"
            PRAGMA user_version=2;
            CREATE TABLE todos(id,payload,instance_id,thread_id,status,position);
            INSERT INTO migrations VALUES('todos');
            INSERT INTO browser_preferences VALUES('jab-collapsed-columns','["open","todo"]');
            INSERT INTO tasks VALUES('a','{"id":"a"}','one','chat',4,0,1),
                                     ('b','{"id":"b","note":"Keep"}','two','chat',5,1,2);
            INSERT INTO task_sessions VALUES('a','local','codex','one','chat');
            INSERT INTO todos VALUES('draft','{"prompt":"secret"}','one',NULL,'draft',1),
                                    ('sent','{"note":"Carry"}','one','chat','sent',2),
                                    ('other','{"note":"Unused"}','two','chat','sent',3);
            INSERT INTO settings VALUES('column-layout','{"collapsedColumns":["todo","later"],"revision":4}');
            CREATE TRIGGER fail BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT,'disk full'); END;
        "#)?;
        assert!(upgrade_v2(&db).is_err());
        assert_eq!(version(&db)?, 2);
        assert!(db.table_exists(None, "todos")?);
        db.execute_batch("DROP TRIGGER fail")?;
        drop(db);
        for _ in 0..2 {
            let store = Store::open(dir.path(), None)?;
            assert_eq!(version(&store.db)?, 3);
            assert!(!store.db.table_exists(None, "todos")?);
            assert_eq!(store.preferences()?["jab-collapsed-columns"], r#"["open"]"#);
            assert_eq!(store.task_id("local", "one", "chat")?.as_deref(), Some("a"));
            assert_eq!(
                store.tasks()?,
                vec![
                    json!({"id":"a","note":"Carry"}),
                    json!({"id":"b","note":"Keep"})
                ]
            );
            assert_eq!(
                store.setting("column-layout")?,
                json!({"collapsedColumns":["later"],"revision":4})
            );
        }
        Ok(())
    }

    #[test]
    fn identity_and_rollback() -> Result<()> {
        let dir = tempdir()?;
        let s = Store::open(dir.path(), None)?;
        s.put(&json!({"id":"a"}))?;
        for profile in ["first", "second"] {
            s.put(&json!({"id":"a","instanceId":profile,"threadId":"same"}))?;
        }
        assert_eq!(s.tasks()?.len(), 1);
        assert!(s
            .put(&json!({"id":"c","instanceId":"second","threadId":"same"}))
            .is_err());
        assert_eq!(s.tasks()?.len(), 1);
        s.db.execute_batch("CREATE TEMP TRIGGER fail BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'disk full'); END;")?;
        assert!(s
            .put(&json!({"id":"d","instanceId":"third","threadId":"same"}))
            .is_err());
        assert_eq!(s.tasks()?.len(), 1);
        s.db.execute("DELETE FROM tasks WHERE id='a'", [])?;
        assert_eq!(s.task_id("local", "first", "same")?, None);
        Ok(())
    }

    #[test]
    fn task_preferences_survive_reopening_the_board() -> Result<()> {
        let dir = tempdir()?;
        let defaults = json!({
            "jab-runtime-indicator": "edge",
            "jab-hover-actions": "false",
            "jab-hide-projects": "true",
            "jab-closed-projects": r#"[["work","local","/workspace/demo"]]"#,
            "jab-pinned-projects": r#"[["work","local","/workspace/demo"],["personal","local","/workspace/demo"]]"#,
            "jab-todo-defaults": r#"{"instanceId":"work","cwd":"/workspace/demo","model":"demo-large","reasoning":"high"}"#
        });
        Store::open(dir.path(), None)?.update_preferences(&json!({"changes":defaults}))?;
        assert_eq!(Store::open(dir.path(), None)?.preferences()?, defaults);
        Ok(())
    }

    #[test]
    fn preferences_seed_once_and_reject_invalid_changes() -> Result<()> {
        let dir = tempdir()?;
        let s = Store::open(dir.path(), None)?;
        s.update_preferences(&json!({"changes":{"jab-theme":"dark"}}))?;
        s.update_preferences(&json!({"legacy":{"jab-sort":"date","jab-theme":"light"}}))?;
        s.update_preferences(&json!({"changes":{"jab-sort":null}}))?;
        assert_eq!(
            s.update_preferences(&json!({"legacy":{"jab-sort":"date"}}))?,
            json!({"jab-theme":"dark"})
        );
        assert!(s
            .update_preferences(&json!({"changes":{"bad":""}}))
            .is_err());
        assert!(s
            .update_preferences(&json!({"changes":{"jab-sort":"🙂".repeat(5*512*1024)}}))
            .is_err());
        assert_eq!(s.preferences()?, json!({"jab-theme":"dark"}));
        Ok(())
    }
}

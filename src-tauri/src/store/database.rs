use super::analytics::{self, Filter};
use super::securefs::{Dir, SIDECARS};
use crate::workspace::GitMetadata;
use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::fs::File;
use std::io;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    Corrupt,
    Permission,
    DiskFull,
    Capacity,
    NewerSchema,
    UnsupportedSchema,
    MigrationFailed(i64),
    Missing,
    Conflict,
    Invalid,
    Busy,
    Io,
}
#[derive(Clone, Copy, Debug)]
pub struct StoreError {
    pub kind: ErrorKind,
}
impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self.kind {
            ErrorKind::Corrupt => "zelith.db is damaged or not a SQLite database",
            ErrorKind::UnsupportedSchema => "unsupported zelith.db schema version",
            ErrorKind::MigrationFailed(version) => {
                return write!(f, "zelith.db migration to v{version} failed");
            }
            ErrorKind::Permission => "storage permission or file safety error",
            ErrorKind::DiskFull => "storage is full",
            ErrorKind::Capacity => "invocation attempt limit reached",
            ErrorKind::NewerSchema => "zelith.db requires a newer version of Zelith",
            ErrorKind::Missing => "record or file is missing",
            ErrorKind::Conflict => "storage conflict",
            ErrorKind::Invalid => "invalid storage input",
            ErrorKind::Busy => "zelith.db is busy",
            ErrorKind::Io => "storage I/O error",
        })
    }
}
impl std::error::Error for StoreError {}
impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        let kind = match error.raw_os_error() {
            Some(libc::ENOSPC | libc::EDQUOT) => ErrorKind::DiskFull,
            Some(libc::ELOOP | libc::ENOTDIR) => ErrorKind::Permission,
            _ => match error.kind() {
                io::ErrorKind::PermissionDenied => ErrorKind::Permission,
                io::ErrorKind::NotFound => ErrorKind::Missing,
                io::ErrorKind::AlreadyExists => ErrorKind::Conflict,
                io::ErrorKind::InvalidInput => ErrorKind::Invalid,
                _ => ErrorKind::Io,
            },
        };
        Self { kind }
    }
}
impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        Self {
            kind: match error {
                rusqlite::Error::SqliteFailure(error, _) => match error.code {
                    ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase => ErrorKind::Corrupt,
                    ErrorCode::PermissionDenied | ErrorCode::ReadOnly | ErrorCode::CannotOpen => {
                        ErrorKind::Permission
                    }
                    ErrorCode::DiskFull => ErrorKind::DiskFull,
                    ErrorCode::ConstraintViolation => ErrorKind::Conflict,
                    ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => ErrorKind::Busy,
                    _ => ErrorKind::Io,
                },
                rusqlite::Error::QueryReturnedNoRows => ErrorKind::Missing,
                _ => ErrorKind::Corrupt,
            },
        }
    }
}
impl From<StoreError> for io::Error {
    fn from(error: StoreError) -> Self {
        let kind = match error.kind {
            ErrorKind::Missing => io::ErrorKind::NotFound,
            ErrorKind::Permission => io::ErrorKind::PermissionDenied,
            ErrorKind::Invalid => io::ErrorKind::InvalidInput,
            _ => io::ErrorKind::Other,
        };
        io::Error::new(kind, error)
    }
}
pub(super) fn fail(kind: ErrorKind) -> StoreError {
    StoreError { kind }
}

/// Observed Bazel facts. Missing fields have not been reported by BEP.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvocationRecord {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    pub root_relpath: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cmd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command_arguments: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
}

pub(super) fn id(value: &str) -> Result<String, StoreError> {
    uuid::Uuid::parse_str(value)
        .map(|v| v.to_string())
        .map_err(|_| fail(ErrorKind::Invalid))
}
pub(super) fn workspace_path(ws: &Path) -> Result<PathBuf, StoreError> {
    if !ws.is_absolute() {
        return Err(fail(ErrorKind::Invalid));
    }
    Ok(ws.canonicalize().unwrap_or_else(|_| ws.to_path_buf()))
}

pub(crate) struct Store {
    pub(super) conn: Connection,
    pub(super) root: Dir,
}

impl Store {
    pub(super) fn open(data: &Path) -> Result<Self, StoreError> {
        Self::connect(data, OpenFlags::SQLITE_OPEN_READ_WRITE)
    }

    /// Reservation already synced this root. Keep SQLite connections local to each save.
    pub(super) fn reopen(root: &Dir) -> Result<Connection, StoreError> {
        root.check_path()?;
        let conn = match Self::current(root, OpenFlags::SQLITE_OPEN_READ_WRITE)? {
            Some(conn) => conn,
            None => Self::initialize(root.path())?.conn,
        };
        root.check_path()?;
        Ok(conn)
    }

    pub(super) fn read(data: &Path) -> Result<Self, StoreError> {
        Self::connect(data, OpenFlags::SQLITE_OPEN_READ_ONLY)
    }

    /// Open the current schema without creating, migrating, or repairing storage.
    #[tracing::instrument(target = "zelith::operations", name = "store.existing", skip_all)]
    pub(crate) fn existing(data: &Path) -> Result<Self, StoreError> {
        let root = Dir::read_only_root(data)?;
        root.check_path()?;
        let conn = match Self::current(&root, OpenFlags::SQLITE_OPEN_READ_ONLY)? {
            Some(conn) => conn,
            None => {
                return Err(fail(match root.database_file("zelith.db")? {
                    None => ErrorKind::Missing,
                    Some(0) => ErrorKind::Corrupt,
                    Some(_) => ErrorKind::UnsupportedSchema,
                }));
            }
        };
        root.check_path()?;
        Ok(Self { conn, root })
    }

    fn connect(data: &Path, mode: OpenFlags) -> Result<Self, StoreError> {
        let root = if mode == OpenFlags::SQLITE_OPEN_READ_ONLY {
            match Dir::existing_root(data) {
                Ok(root) => root,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Self::initialize(data),
                Err(e) => return Err(e.into()),
            }
        } else {
            Dir::root(data)?
        };
        if let Some(conn) = Self::current(&root, mode)? {
            return Ok(Self { conn, root });
        }
        Self::initialize(data)
    }

    fn current(root: &Dir, mode: OpenFlags) -> Result<Option<Connection>, StoreError> {
        // Another opener may still be creating the database. Recheck under INIT.
        if !matches!(root.database_file("zelith.db")?, Some(1..)) || check_sidecars(root)? {
            return Ok(None);
        }
        let conn = Self::connection(root, mode)?;
        if conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?
            != super::migration::CURRENT
            || conn.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))? != "wal"
        {
            return Ok(None);
        }
        if mode == OpenFlags::SQLITE_OPEN_READ_WRITE {
            conn.execute_batch("PRAGMA synchronous=FULL;")?;
        }
        Ok(Some(conn))
    }

    fn initialize(data: &Path) -> Result<Self, StoreError> {
        static INIT: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = tracing::info_span!(target: "zelith::operations", "store.lock.wait")
            .in_scope(|| INIT.lock().expect("store initialization lock poisoned"));
        let _hold = tracing::info_span!(target: "zelith::operations", "store.lock.hold").entered();
        let root = Dir::root(data)?;
        let size = root.database_file("zelith.db")?;
        if size == Some(0) {
            return Err(fail(ErrorKind::Corrupt));
        }
        if size.is_none() {
            create_database_file(&root)?;
        } else {
            check_sidecars(&root)?;
        }
        let mut conn = Self::connection(&root, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        super::migration::prepare(&mut conn, size.is_none())?;
        conn.execute_batch("PRAGMA journal_mode=WAL;")?;
        Ok(Self { conn, root })
    }

    fn connection(root: &Dir, mode: OpenFlags) -> Result<Connection, StoreError> {
        let conn = Connection::open_with_flags(
            root.path().join("zelith.db"),
            mode | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        conn.busy_timeout(Duration::from_secs(2))?;
        conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
        Ok(conn)
    }

    pub(super) fn invocation_dir(
        &self,
        invocation_id: &str,
        create: bool,
    ) -> Result<Dir, StoreError> {
        Ok(self
            .root
            .child("invocations", create)?
            .child(&id(invocation_id)?, create)?)
    }
}

fn create_database_file(root: &Dir) -> Result<(), StoreError> {
    for name in SIDECARS {
        if root.exists(name)? {
            return Err(fail(ErrorKind::Corrupt));
        }
    }
    // Close the creation FD before SQLite takes any POSIX locks.
    root.file("zelith.db", true)?.sync_all()?;
    root.sync()?;
    Ok(())
}

/// Validate all sidecars and report whether a rollback journal is present.
fn check_sidecars(root: &Dir) -> Result<bool, StoreError> {
    let mut journal = false;
    for name in SIDECARS {
        if root.database_file(name)?.is_some() && name == "zelith.db-journal" {
            journal = true;
        }
    }
    Ok(journal)
}

const RECORD_COLS: &str = "r.id,r.cmd,r.target_pattern,r.started_at_ms,r.finished_at_ms,r.exit_code,w.canonical_path,w.root_relpath";
const EXACT_SCOPE: &str =
    "FROM invocation r JOIN workspace w ON w.id=r.workspace_id WHERE w.id=?1 AND r.id=?2";
const ATTEMPT_COLS: &str = "r.attempt,r.received_complete";
const WORKSPACE_SCOPE: &str = "FROM invocation r JOIN workspace w ON w.id=r.workspace_id JOIN workspace current ON current.canonical_path=?1 WHERE (w.id=current.id OR w.repo_url=current.repo_url)";
/// Number of recent records returned by [`list`], before any pinned records.
pub const LIST_LIMIT: usize = 100;
fn row_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<InvocationRecord> {
    fn time(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<Option<u64>> {
        row.get::<_, Option<i64>>(column)?
            .map(|v| {
                v.try_into()
                    .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(column, v))
            })
            .transpose()
    }
    let path: Vec<u8> = row.get(6)?;
    let ws = PathBuf::from(std::ffi::OsString::from_vec(path));
    Ok(InvocationRecord {
        id: row.get(0)?,
        workspace: Some(ws.to_string_lossy().into_owned()),
        root_relpath: row.get(7)?,
        cmd: row.get(1)?,
        command_arguments: row.get(2)?,
        started_at: time(row, 3)?,
        finished_at: time(row, 4)?,
        exit_code: row.get(5)?,
    })
}

/// Resolve a saved ID to its original workspace, even for a closed checkout.
/// Saved reads and comparisons keep their existing repository checks there.
pub(crate) fn invocation_workspace(
    data: &Path,
    ws: &Path,
    id: &str,
) -> Result<PathBuf, StoreError> {
    let ws = workspace_path(ws)?;
    let store = Store::read(data)?;
    let path: Vec<u8> = store.conn.query_row(
        "SELECT w.canonical_path FROM invocation r JOIN workspace w ON w.id=r.workspace_id
         JOIN workspace current ON current.canonical_path=?1 WHERE r.id=?2",
        params![ws.as_os_str().as_bytes(), id],
        |r| r.get(0),
    )?;
    Ok(PathBuf::from(std::ffi::OsString::from_vec(path)))
}

pub fn read_record(
    data: &Path,
    ws: &Path,
    invocation_id: &str,
) -> Result<InvocationRecord, StoreError> {
    let ws = workspace_path(ws)?;
    let store = Store::read(data)?;
    Ok(store.conn.query_row(
        &format!("SELECT {RECORD_COLS} {WORKSPACE_SCOPE} AND r.id=?2"),
        params![ws.as_os_str().as_bytes(), id(invocation_id)?],
        row_record,
    )?)
}

/// The record and attempt come from one scoped row. Artifact errors stay
/// separate so the caller can still display the record.
#[derive(Debug)]
pub(crate) struct SavedInvocation {
    pub record: InvocationRecord,
    pub events: io::Result<(File, bool)>,
}

impl Store {
    pub(super) fn workspace_path_bytes(
        conn: &Connection,
        workspace_id: &str,
    ) -> Result<Vec<u8>, StoreError> {
        Ok(conn.query_row(
            "SELECT canonical_path FROM workspace WHERE id=?1",
            [id(workspace_id)?],
            |row| row.get(0),
        )?)
    }

    #[tracing::instrument(target = "zelith::operations", name = "store.saved", skip_all)]
    pub(crate) fn saved(
        &self,
        workspace_id: &str,
        invocation_id: &str,
    ) -> Result<SavedInvocation, StoreError> {
        Ok(self.conn.query_row(
            &format!("SELECT {RECORD_COLS},{ATTEMPT_COLS} {EXACT_SCOPE}"),
            params![id(workspace_id)?, id(invocation_id)?],
            |row| self.saved_invocation(row),
        )?)
    }

    #[tracing::instrument(target = "zelith::operations", name = "store.raw", skip_all)]
    pub(crate) fn raw(
        &self,
        workspace_id: &str,
        invocation_id: &str,
        name: &str,
    ) -> Result<(File, bool), StoreError> {
        let require_complete = match name {
            "bep.binpb.zst" => false,
            super::events::EXECUTION_LOG => true,
            _ => return Err(fail(ErrorKind::Invalid)),
        };
        let (dir, complete) = self.saved_attempt(workspace_id, invocation_id, require_complete)?;
        Ok((dir.artifact(name)?, complete))
    }

    pub(crate) fn exact_record(
        &self,
        workspace_id: &str,
        invocation_id: &str,
    ) -> Result<InvocationRecord, StoreError> {
        Ok(self.conn.query_row(
            &format!("SELECT {RECORD_COLS} {EXACT_SCOPE}"),
            params![id(workspace_id)?, id(invocation_id)?],
            row_record,
        )?)
    }

    pub(crate) fn saved_test_log(
        &self,
        workspace_id: &str,
        invocation_id: &str,
        key: super::TestKey<'_>,
    ) -> io::Result<(File, bool)> {
        let (dir, _) = self.saved_attempt(workspace_id, invocation_id, false)?;
        open_test_log(&dir, key)
    }

    fn saved_attempt(
        &self,
        workspace_id: &str,
        invocation_id: &str,
        require_complete: bool,
    ) -> Result<(Dir, bool), StoreError> {
        let invocation_id = id(invocation_id)?;
        let (attempt, complete): (i64, bool) = self.conn.query_row(
            &format!("SELECT {ATTEMPT_COLS} {EXACT_SCOPE}"),
            params![id(workspace_id)?, invocation_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if require_complete && !complete {
            return Err(fail(ErrorKind::Missing));
        }
        Ok((self.attempt_directory(&invocation_id, attempt)?, complete))
    }

    fn saved_invocation(&self, row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedInvocation> {
        let record = row_record(row)?;
        let events = self.open_events(&record.id, row).map_err(Into::into);
        Ok(SavedInvocation { record, events })
    }

    fn open_events(&self, id: &str, row: &rusqlite::Row<'_>) -> Result<(File, bool), StoreError> {
        let dir = self.attempt_directory(id, row.get("attempt")?)?;
        Ok((
            dir.artifact("bep.binpb.zst")?,
            row.get("received_complete")?,
        ))
    }

    fn attempt_directory(&self, id: &str, attempt: i64) -> Result<Dir, StoreError> {
        if attempt == 0 {
            return Err(fail(ErrorKind::Missing));
        }
        Ok(self
            .invocation_dir(id, false)?
            .child("attempt", false)?
            .child(&attempt.to_string(), false)?)
    }
}

pub(crate) fn read_invocation(
    data: &Path,
    ws: &Path,
    invocation_id: &str,
) -> Result<SavedInvocation, StoreError> {
    let ws = workspace_path(ws)?;
    let store = Store::read(data)?;
    Ok(store.conn.query_row(
        &format!("SELECT {RECORD_COLS},{ATTEMPT_COLS} {WORKSPACE_SCOPE} AND r.id=?2"),
        params![ws.as_os_str().as_bytes(), id(invocation_id)?],
        |row| store.saved_invocation(row),
    )?)
}

/// Recheck the left invocation even when the UI has cached its details.
/// Both sides must be visible in History. Automatic choices must also
/// match the left Git-relative path, grouping unknown paths together.
#[tracing::instrument(target = "zelith::operations", name = "store.comparison", skip_all)]
pub(crate) fn comparison_invocation(
    data: &Path,
    ws: &Path,
    left_id: &str,
    right_id: Option<&str>,
    live: &[String],
) -> Result<Option<SavedInvocation>, StoreError> {
    let ws = workspace_path(ws)?;
    let path = ws.as_os_str().as_bytes();
    let store = Store::read(data)?;
    store.compare(&store.conn, path, left_id, right_id, live)
}

impl Store {
    #[tracing::instrument(target = "zelith::operations", name = "store.comparison", skip_all)]
    pub(crate) fn comparison(
        &self,
        workspace_id: &str,
        left_id: &str,
        right_id: Option<&str>,
    ) -> Result<Option<SavedInvocation>, StoreError> {
        let tx = self.conn.unchecked_transaction()?;
        tx.query_row(
            &format!("SELECT 1 {EXACT_SCOPE}"),
            params![id(workspace_id)?, id(left_id)?],
            |_| Ok(()),
        )?;
        let path = Self::workspace_path_bytes(&tx, workspace_id)?;
        self.compare(&tx, &path, left_id, right_id, &[])
    }

    fn compare(
        &self,
        conn: &Connection,
        path: &[u8],
        left_id: &str,
        right_id: Option<&str>,
        live: &[String],
    ) -> Result<Option<SavedInvocation>, StoreError> {
        use rusqlite::OptionalExtension;

        let left_id = id(left_id)?;
        let pair = format!(
            "WITH visible AS (SELECT {RECORD_COLS},{ATTEMPT_COLS} {WORKSPACE_SCOPE})
         SELECT r.* FROM visible a JOIN visible r WHERE a.id=?2"
        );
        if let Some(right_id) = right_id {
            return Ok(Some(conn.query_row(
                &format!("{pair} AND r.id=?3"),
                params![path, left_id, id(right_id)?],
                |row| self.saved_invocation(row),
            )?));
        }

        let live = serde_json::to_string(live).expect("serialize live invocation IDs");
        let sql = format!(
            "{pair} AND r.exit_code=0
           AND r.root_relpath IS a.root_relpath
           AND r.started_at_ms<a.started_at_ms
           AND r.cmd=NULLIF(a.cmd,'') AND r.target_pattern=NULLIF(a.target_pattern,'')
           AND r.id NOT IN (SELECT value FROM json_each(?3))
         ORDER BY r.started_at_ms DESC,r.id LIMIT 1"
        );
        Ok(conn
            .query_row(&sql, params![path, left_id, live], |row| {
                self.saved_invocation(row)
            })
            .optional()?)
    }
}

/// Quick Open filters recent commands locally. ID fragments search the entire repository.
pub fn palette_invocations(
    data: &Path,
    ws: &Path,
    id_fragment: Option<&str>,
) -> Result<Vec<InvocationRecord>, StoreError> {
    let ws = workspace_path(ws)?;
    let store = Store::read(data)?;
    let limit = if id_fragment.is_some() { 8 } else { 200 };
    Ok(store
        .conn
        .prepare(&format!(
            "SELECT {RECORD_COLS} {WORKSPACE_SCOPE} AND (?2 IS NULL OR instr(r.id,lower(?2)) > 0)
             ORDER BY r.started_at_ms DESC,r.id LIMIT ?3"
        ))?
        .query_map(
            params![ws.as_os_str().as_bytes(), id_fragment, limit],
            row_record,
        )?
        .collect::<Result<_, _>>()?)
}

fn list_sql(conditions: &str) -> String {
    use super::analytics::FILTERED_INVOCATIONS;
    format!("WITH recent AS (SELECT {RECORD_COLS} {FILTERED_INVOCATIONS} {conditions}
         ORDER BY r.started_at_ms DESC,r.id LIMIT {LIST_LIMIT})
         SELECT * FROM recent
         UNION SELECT {RECORD_COLS} {FILTERED_INVOCATIONS} AND r.id IN (SELECT value FROM json_each(:pins))
         ORDER BY started_at_ms DESC,id")
}

/// List the newest records and any pinned IDs in the same repository scope.
pub fn list(
    data: &Path,
    ws: &Path,
    pinned_ids: &[String],
) -> Result<Vec<InvocationRecord>, StoreError> {
    Ok(list_history(data, ws, pinned_ids, None, None, &[])?.0)
}

/// Diagnostic IDs are lookup-only. A recorded invocation can retire a local
/// diagnostic even when it does not match the filter or the 100-row window.
#[tracing::instrument(target = "zelith::operations", name = "store.list_history", skip_all)]
pub(crate) fn list_history(
    data: &Path,
    ws: &Path,
    live: &[String],
    selected: Option<String>,
    filter: Option<&(super::analytics::Filter, String)>,
    diagnostics: &[String],
) -> Result<(Vec<InvocationRecord>, Vec<String>), StoreError> {
    let ws = workspace_path(ws)?;
    let path = ws.as_os_str().as_bytes();
    let mut store = Store::read(data)?;
    // Diagnostics and history must describe the same committed rows.
    let tx = store.conn.transaction()?;
    let mut recorded = Vec::new();
    if !diagnostics.is_empty() {
        let ids = serde_json::to_string(diagnostics).expect("serialize diagnostic IDs");
        let sql = "SELECT id FROM invocation WHERE workspace_id=(
                       SELECT id FROM workspace WHERE canonical_path=?1
                   ) AND id IN (SELECT value FROM json_each(?2))";
        recorded = tx
            .prepare(sql)?
            .query_map(params![path, ids], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
    }
    let pins = live.iter().chain(selected.iter()).collect::<Vec<_>>();
    let pins = serde_json::to_string(&pins).expect("serialize pinned invocation IDs");
    let Some((filter, status)) = filter else {
        let records = tx
            .prepare(&list_sql(""))?
            .query_map(params![path, None::<&str>, pins], row_record)?
            .collect::<Result<_, _>>()?;
        return Ok((records, recorded));
    };
    let records = filtered_history(&tx, path, filter, status, live, &pins)?;
    Ok((records, recorded))
}

impl Store {
    #[tracing::instrument(target = "zelith::operations", name = "store.list_history", skip_all)]
    pub(crate) fn history(&self, filter: &Filter) -> Result<Vec<InvocationRecord>, StoreError> {
        let mut filter = filter.clone();
        let workspace_id = id(filter
            .workspace_id
            .as_deref()
            .ok_or(fail(ErrorKind::Invalid))?)?;
        let tx = self.conn.unchecked_transaction()?;
        let path = Self::workspace_path_bytes(&tx, &workspace_id)?;
        filter.workspace_id = Some(workspace_id);
        analytics::validate_filter(&tx, &filter)?;
        filtered_history(&tx, &path, &filter, "all", &[], "[]")
    }
}

fn filtered_history(
    conn: &Connection,
    path: &[u8],
    filter: &Filter,
    status: &str,
    live: &[String],
    pins: &str,
) -> Result<Vec<InvocationRecord>, StoreError> {
    use super::analytics::{COMMAND_RESULT, DATE_RANGE};

    let failed = status == "failed";
    let dates = analytics::date_range(conn, filter)?;
    let (from, until) = analytics::bounds(conn, &dates.start, &dates.end)?;
    // Keep the date predicate in WHEN so SQLite skips local-time conversion
    // for unrelated commands and records outside the timestamp bounds.
    let sql = list_sql(&format!(
        "AND :status <> 'running'
         AND (:root IS NULL OR w.root_relpath IS NULLIF(:root,''))
         AND (:command_arguments IS NULL OR r.target_pattern=:command_arguments)
         AND (:live IS NULL OR r.id NOT IN (SELECT value FROM json_each(:live)))
         AND CASE WHEN ({COMMAND_RESULT}) IS NOT TRUE THEN 0
             WHEN r.started_at_ms IS NULL THEN :undated
             WHEN {DATE_RANGE} THEN 1
         END"
    ));
    Ok(conn
        .prepare(&sql)?
        .query_map(
            rusqlite::named_params! {
                ":workspace": path, ":selected_workspace": filter.workspace_id, ":root": filter.root_relpath, ":status": status,
                ":cmd": filter.cmd, ":command_arguments": filter.command_arguments, ":start": from, ":end": until,
                ":first_day": dates.start, ":last_day": dates.end,
                ":undated": filter.start.is_none() && filter.end.is_none(),
                ":outcome": failed.then_some("failed").or(filter.outcome.as_deref()),
                ":live": failed.then(|| serde_json::to_string(live).expect("serialize live IDs")),
                ":pins": pins,
            },
            row_record,
        )?
        .collect::<Result<_, _>>()?)
}

pub fn frequent_workspaces(data: &Path) -> Result<Vec<PathBuf>, StoreError> {
    let store = Store::read(data)?;
    Ok(store
        .conn
        .prepare(
            "WITH recent AS (
                SELECT workspace_id,started_at_ms FROM invocation
                ORDER BY started_at_ms DESC,id LIMIT 100
            )
            SELECT w.canonical_path FROM recent r
            JOIN workspace w ON w.id=r.workspace_id
            GROUP BY w.id
            ORDER BY COUNT(*) DESC,MAX(r.started_at_ms) DESC,w.canonical_path
            LIMIT 5",
        )?
        .query_map([], |row| {
            let path: Vec<u8> = row.get(0)?;
            Ok(PathBuf::from(std::ffi::OsString::from_vec(path)))
        })?
        .collect::<Result<_, _>>()?)
}

pub fn artifact(data: &Path, ws: &Path, invocation_id: &str, name: &str) -> io::Result<File> {
    let require_complete = match name {
        "bep.binpb.zst" => false,
        "profile.json.gz" | super::events::EXECUTION_LOG => true,
        _ => return Err(fail(ErrorKind::Invalid).into()),
    };
    let dir = attempt_dir(data, ws, invocation_id, require_complete)?;
    Ok(dir.artifact(name).map_err(StoreError::from)?)
}

pub fn refresh_workspace(data: &Path, ws: &Path, git: &GitMetadata) -> Result<(), StoreError> {
    let ws = workspace_path(ws)?;
    let mut store = Store::open(data)?;
    let tx = store
        .conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    save_workspace(&tx, ws.as_os_str().as_bytes(), git)?;
    tx.commit()?;
    Ok(())
}

pub(super) fn save_workspace(
    tx: &rusqlite::Transaction<'_>,
    path: &[u8],
    git: &GitMetadata,
) -> Result<String, StoreError> {
    tx.execute(
        "INSERT INTO workspace(id,canonical_path,repo_url,root_relpath) VALUES(?1,?2,?3,?4)
         ON CONFLICT(canonical_path) DO UPDATE SET repo_url=excluded.repo_url,root_relpath=excluded.root_relpath",
        params![uuid::Uuid::new_v4().to_string(), path, git.repo_url, git.root_relpath],
    )?;
    Ok(tx.query_row(
        "SELECT id FROM workspace WHERE canonical_path=?1",
        [path],
        |r| r.get(0),
    )?)
}

pub fn test_log(
    data: &Path,
    ws: &Path,
    invocation_id: &str,
    key: super::TestKey<'_>,
) -> io::Result<(File, bool)> {
    let dir = attempt_dir(data, ws, invocation_id, false)?;
    open_test_log(&dir, key)
}

fn open_test_log(dir: &Dir, key: super::TestKey<'_>) -> io::Result<(File, bool)> {
    let logs = dir.child("test_logs", false)?;
    match logs.artifact(&key.log_name(false)) {
        Ok(file) => Ok((file, false)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            Ok((logs.artifact(&key.log_name(true))?, true))
        }
        Err(error) => Err(error),
    }
}

fn attempt_dir(
    data: &Path,
    ws: &Path,
    invocation_id: &str,
    require_complete: bool,
) -> Result<Dir, StoreError> {
    let ws = workspace_path(ws)?;
    let invocation_id = id(invocation_id)?;
    let store = Store::read(data)?;
    let (attempt, complete): (i64, bool) = store.conn.query_row(
        &format!("SELECT {ATTEMPT_COLS} {WORKSPACE_SCOPE} AND r.id=?2"),
        params![ws.as_os_str().as_bytes(), &invocation_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if require_complete && !complete {
        return Err(fail(ErrorKind::Missing));
    }
    store.attempt_directory(&invocation_id, attempt)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{Core, ProcessDiagnostic};
    use crate::store::events::test_support::Fixture;
    use crate::store::migration::CURRENT;
    use std::fs;
    use std::os::unix::fs::symlink;

    #[test]
    fn frequent_workspaces_ranks_paths_within_the_latest_hundred_invocations() {
        let f = Fixture::new();
        let mut store = Store::open(&f.data).unwrap();
        let tx = store.conn.transaction().unwrap();
        let workspaces = [
            ("old", 200),
            ("a", 40),
            ("b", 25),
            ("c", 15),
            ("d", 10),
            ("e", 5),
            ("f", 5),
        ];
        for (name, _) in workspaces {
            let path = f.root.join(name);
            let repo = match name {
                "a" | "b" => Some("https://example.com/shared.git"),
                _ => None,
            };
            tx.execute(
                "INSERT INTO workspace(id,canonical_path,repo_url) VALUES(?1,?2,?3)",
                params![name, path.as_os_str().as_bytes(), repo],
            )
            .unwrap();
        }
        for (index, name) in workspaces
            .into_iter()
            .flat_map(|(name, count)| std::iter::repeat_n(name, count))
            .enumerate()
        {
            tx.execute(
                "INSERT INTO invocation(id,workspace_id,started_at_ms) VALUES(?1,?2,?3)",
                params![format!("{name}-{index}"), name, index as i64 + 1],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        drop(store);
        let candidates = frequent_workspaces(&f.data).unwrap();
        assert_eq!(
            candidates,
            ["a", "b", "c", "d", "f"].map(|name| f.root.join(name))
        );
        assert!(candidates.iter().all(|path| !path.exists()));
    }

    #[test]
    fn frequent_workspaces_limits_before_discarding_records_without_a_workspace() {
        let f = Fixture::new();
        assert!(frequent_workspaces(&f.data).unwrap().is_empty());
        f.complete();
        let expected = [f.ws.canonicalize().unwrap()];
        assert_eq!(frequent_workspaces(&f.data).unwrap(), expected);
        let mut store = Store::open(&f.data).unwrap();
        let tx = store.conn.transaction().unwrap();
        for index in 0..99 {
            tx.execute(
                "INSERT INTO invocation(id,started_at_ms) VALUES(?1,?2)",
                params![format!("unknown-{index}"), 3000 + index],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        assert_eq!(frequent_workspaces(&f.data).unwrap(), expected);

        store
            .conn
            .execute(
                "INSERT INTO invocation(id,started_at_ms) VALUES('unknown-last',3100)",
                [],
            )
            .unwrap();
        assert!(frequent_workspaces(&f.data).unwrap().is_empty());
    }

    #[test]
    fn frequent_workspaces_keeps_untimed_records_and_breaks_ties_by_path() {
        let f = Fixture::new();
        let store = Store::open(&f.data).unwrap();
        for name in ["b", "a"] {
            store
                .conn
                .execute(
                    "INSERT INTO workspace(id,canonical_path) VALUES(?1,?2)",
                    params![name, f.root.join(name).as_os_str().as_bytes()],
                )
                .unwrap();
            store
                .conn
                .execute(
                    "INSERT INTO invocation(id,workspace_id) VALUES(?1,?1)",
                    [name],
                )
                .unwrap();
        }
        drop(store);
        assert_eq!(
            frequent_workspaces(&f.data).unwrap(),
            vec![f.root.join("a"), f.root.join("b")]
        );
    }

    const V3: &str = include_str!("../../tests/fixtures/zelith-v3.sql");
    const V4: &str = include_str!("../../tests/fixtures/zelith-v4.sql");
    const V5: &str = concat!(
        include_str!("migrations/baselines/005.sql"),
        "\nPRAGMA user_version=5;"
    );

    fn released_db(f: &Fixture, schema: &str) -> Connection {
        let root = Dir::root(&f.data).unwrap();
        root.file("zelith.db", true).unwrap();
        let conn = Connection::open(root.path().join("zelith.db")).unwrap();
        conn.execute_batch(schema).unwrap();
        conn
    }

    fn seed_released_history(
        f: &Fixture,
        incoming: &Fixture,
        partial: &str,
        schema: &str,
        metrics: Option<[i64; 4]>,
    ) {
        let conn = released_db(f, schema);
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .unwrap();
        conn.execute(
            "INSERT INTO workspace(id,canonical_path) VALUES('a',?1),('b',?2)",
            params![
                f.ws.canonicalize().unwrap().as_os_str().as_bytes(),
                incoming.ws.canonicalize().unwrap().as_os_str().as_bytes()
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO invocation(id,workspace_id,cmd,target_pattern,started_at_ms,
                                    finished_at_ms,exit_code,attempt,received_complete)
             VALUES(?1,'a','test','//:old',unixepoch('2026-03-07','utc')*1000,
                    unixepoch('2026-03-07','utc')*1000+800,1,2,1),
                   (?2,'b','build',NULL,3000,NULL,NULL,3,0)",
            params![f.stream.invocation_id, partial],
        )
        .unwrap();
        if let Some(values) = metrics {
            conn.execute(
                "UPDATE invocation SET spawn_cache_hits=?1,spawn_total=?2,
                     analysis_ms=?3,execution_ms=?4 WHERE received_complete=1",
                values,
            )
            .unwrap();
        }
        drop(conn);
        let attempt = f.dir().join("attempt/2");
        fs::create_dir_all(&attempt).unwrap();
        fs::write(attempt.join("bep.binpb.zst"), b"events").unwrap();
        fs::write(attempt.join("profile.json.gz"), b"profile").unwrap();
    }

    fn assert_preserved_history(f: &Fixture) {
        let rows = list(&f.data, &f.ws, &[]).unwrap();
        let id = &f.stream.invocation_id;
        assert_eq!(rows.len(), 1);
        assert_eq!(&rows[0].id, id);
        assert_eq!(rows[0].command_arguments.as_deref(), Some("//:old"));
        assert_eq!(rows[0].root_relpath, None);
        assert_eq!(rows[0].exit_code, Some(1));
        assert!(
            read_invocation(&f.data, &f.ws, id)
                .unwrap()
                .events
                .unwrap()
                .1
        );
        artifact(&f.data, &f.ws, id, "profile.json.gz").unwrap();
    }

    fn assert_preserved_metrics(f: &Fixture, metrics: Option<[i64; 4]>) {
        use crate::store::analytics::{Filter, query};

        let filter = Filter {
            start: Some("2026-03-07".into()),
            end: Some("2026-03-07".into()),
            ..Default::default()
        };
        let analytics = query(&f.data, &f.ws, filter).unwrap();
        let day = &analytics.days[0];
        assert_eq!((day.count, day.failed, day.total_ms), (1, 1, 800));
        assert_eq!(
            [
                day.spawn_cache_hits,
                day.spawn_total,
                day.analysis_ms,
                day.execution_ms
            ],
            metrics.unwrap_or_default()
        );

        // Daily totals display zero even when the measurements are absent.
        let store = Store::open(&f.data).unwrap();
        let stored: [Option<i64>; 4] = store
            .conn
            .query_row(
                "SELECT spawn_cache_hits,spawn_total,analysis_ms,execution_ms
             FROM invocation WHERE id=?1",
                [&f.stream.invocation_id],
                |r| Ok([r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?]),
            )
            .unwrap();
        assert_eq!(stored, metrics.map(|m| m.map(Some)).unwrap_or_default());
    }

    #[test]
    fn first_receipt_upgrades_released_databases_and_preserves_history() {
        for (schema, metrics) in [
            (V3, None),
            (V4, Some([7, 9, 120, 450])),
            (V5, Some([7, 9, 120, 450])),
        ] {
            let f = Fixture::new();
            let mut incoming = Fixture::new();
            incoming.data = f.data.clone();
            let partial = uuid::Uuid::new_v4().to_string();
            seed_released_history(&f, &incoming, &partial, schema, metrics);

            incoming.complete();

            assert_preserved_history(&f);
            assert_preserved_metrics(&f, metrics);
            let other = list(&f.data, &incoming.ws, &[]).unwrap();
            assert_eq!(other.len(), 2);
            assert_eq!(other[0].id, partial);
            assert_eq!(other[1].id, incoming.stream.invocation_id);

            let store = Store::open(&f.data).unwrap();
            let version: i64 = store
                .conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap();
            assert_eq!(version, CURRENT);
            let state: (i64, bool) = store
                .conn
                .query_row(
                    "SELECT attempt,received_complete FROM invocation WHERE id=?1",
                    [&partial],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(state, (3, false));
        }
    }

    #[test]
    fn opens_database_with_repo_url_added_by_alter_table() {
        let v3 = V3.replace(
            ",repo_url TEXT);",
            "); ALTER TABLE workspace ADD COLUMN repo_url TEXT;",
        );
        let v4 = format!(
            "{v3} {} PRAGMA user_version=4;",
            include_str!("migrations/004.sql")
        );
        let v5 = format!(
            "{v4} {} PRAGMA user_version=5;",
            include_str!("migrations/005.sql")
        );
        for schema in [v5, v4, v3] {
            let f = Fixture::new();
            let incoming = Fixture::new();
            let partial = uuid::Uuid::new_v4().to_string();
            seed_released_history(&f, &incoming, &partial, &schema, None);

            assert_preserved_history(&f);
            assert_preserved_metrics(&f, None);
        }
    }

    #[test]
    fn history_survives_upgrade_build_and_restart() {
        use crate::store::analytics::{Filter, query};

        const ROOT: &str = "ZELITH_TEST_MIGRATED_ROOT";
        const ID: &str = "ZELITH_TEST_NEW_BUILD_ID";
        const VERIFIED: i32 = 73;
        if let Some(root) = std::env::var_os(ROOT) {
            let data = PathBuf::from(&root).join("data");
            let ws = PathBuf::from(root).join("workspace");
            let rows = list(&data, &ws, &[]).unwrap();
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0].command_arguments.as_deref(), Some("//:old"));
            assert_eq!(rows[1].id, std::env::var(ID).unwrap());
            // Include the fixture's epoch + 1s timestamp in every time zone.
            let filter = Filter {
                start: Some("1969-12-31".into()),
                end: Some("1970-01-02".into()),
                ..Default::default()
            };
            let analytics = query(&data, &ws, filter).unwrap();
            let day = analytics.days.iter().find(|d| d.count > 0).unwrap();
            assert_eq!((day.count, day.ok, day.total_ms), (1, 1, 1000));
            std::process::exit(VERIFIED);
        }

        for schema in [V3, V4, V5] {
            let f = Fixture::new();
            let mut incoming = Fixture::new();
            // A quoted default and a different index set must not affect version selection.
            let schema = format!(
                "{schema} ALTER TABLE workspace ADD COLUMN note TEXT DEFAULT 'a, b';
                DROP INDEX workspace_repo_url;"
            );
            seed_released_history(
                &f,
                &incoming,
                &uuid::Uuid::new_v4().to_string(),
                &schema,
                None,
            );
            assert_preserved_history(&f);
            assert_preserved_metrics(&f, None);
            incoming.data = f.data.clone();
            incoming.ws = f.ws.clone();
            incoming.complete();

            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "store::database::tests::history_survives_upgrade_build_and_restart",
                ])
                .env(ROOT, &f.root)
                .env(ID, &incoming.stream.invocation_id)
                .status()
                .unwrap();
            assert_eq!(status.code(), Some(VERIFIED));
        }
    }

    #[test]
    fn new_store_creates_only_workspace_and_invocation() {
        let f = Fixture::new();
        let store = Store::open(&f.data).unwrap();
        let tables: Vec<String> = store
            .conn
            .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(tables, ["invocation", "workspace"]);
    }

    #[track_caller]
    fn assert_rejected(data: &Path, expected: ErrorKind) {
        assert_eq!(Store::read(data).err().unwrap().kind, expected);
        assert_eq!(Store::open(data).err().unwrap().kind, expected);
    }

    #[test]
    fn rejects_unsupported_versions_without_modification() {
        for version in [-1, 0, 1, 2] {
            let f = Fixture::new();
            released_db(&f, V3)
                .pragma_update(None, "user_version", version)
                .unwrap();
            let path = f.data.join("zelith.db");
            let bytes = fs::read(&path).unwrap();
            assert_rejected(&f.data, ErrorKind::UnsupportedSchema);
            assert_eq!(fs::read(path).unwrap(), bytes, "version {version}");
        }
    }

    #[test]
    fn failed_v5_migration_rolls_back_v4_and_allows_retry() -> Result<(), StoreError> {
        let f = Fixture::new();
        let conn = released_db(&f, V3);
        // The final ALTER fails because the column already exists.
        conn.execute_batch(
            "ALTER TABLE workspace ADD COLUMN root_relpath TEXT;
             INSERT INTO invocation(id,cmd) VALUES('old','test');",
        )?;
        let error = Store::open(&f.data).err().unwrap();
        assert_eq!(error.kind, ErrorKind::MigrationFailed(5));
        assert_eq!(
            conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?,
            3
        );
        assert!(!conn.column_exists(None, "invocation", "spawn_cache_hits")?);
        let query = "SELECT cmd FROM invocation WHERE id='old'";
        let cmd: String = conn.query_row(query, [], |r| r.get(0))?;
        assert_eq!(cmd, "test");

        conn.execute_batch("ALTER TABLE workspace DROP COLUMN root_relpath;")?;
        let store = Store::open(&f.data)?;
        let db = &store.conn;
        let version: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        assert_eq!(version, CURRENT);
        let cmd: String = db.query_row(
            "SELECT cmd FROM invocation WHERE id='old' AND spawn_cache_hits IS NULL",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(cmd, "test");
        assert!(db.column_exists(None, "workspace", "root_relpath")?);
        Ok(())
    }

    #[test]
    fn reports_newer_version_before_parsing_unknown_schema() -> rusqlite::Result<()> {
        let f = Fixture::new();
        let conn = released_db(&f, V4);
        conn.pragma_update(None, "user_version", CURRENT + 1)?;
        // Simulate a table option that this SQLite version cannot parse.
        conn.execute_batch(
            "PRAGMA writable_schema=ON;
             UPDATE sqlite_schema SET sql=sql || ' FUTURE_OPTION' WHERE name='workspace';
             PRAGMA writable_schema=OFF;",
        )?;
        drop(conn);
        assert_rejected(&f.data, ErrorKind::NewerSchema);
        Ok(())
    }

    #[test]
    fn orphan_wal_is_preserved_when_database_is_missing() {
        let f = Fixture::new();
        let sidecar = f.data.join("zelith.db-wal");
        Dir::root(&f.data)
            .unwrap()
            .file("zelith.db-wal", true)
            .unwrap();
        fs::write(&sidecar, b"orphan WAL").unwrap();

        assert_rejected(&f.data, ErrorKind::Corrupt);
        assert!(!f.data.join("zelith.db").exists());
        assert_eq!(fs::read(sidecar).unwrap(), b"orphan WAL");
    }

    #[test]
    fn empty_database_is_not_initialized() {
        let f = Fixture::new();
        drop(released_db(&f, ""));

        assert_rejected(&f.data, ErrorKind::Corrupt);
        assert_eq!(fs::read(f.data.join("zelith.db")).unwrap(), b"");
    }

    #[test]
    fn corrupt_database_bytes_are_preserved() {
        let f = Fixture::new();
        drop(released_db(&f, ""));
        let database = f.data.join("zelith.db");
        fs::write(&database, b"invalid").unwrap();

        assert_rejected(&f.data, ErrorKind::Corrupt);
        assert_eq!(fs::read(database).unwrap(), b"invalid");
    }

    #[test]
    fn newer_database_bytes_are_preserved() {
        let f = Fixture::new();
        let store = Store::open(&f.data).unwrap();
        store
            .conn
            .pragma_update(None, "user_version", CURRENT + 1)
            .unwrap();
        drop(store);
        let database = f.data.join("zelith.db");
        let before = fs::read(&database).unwrap();

        assert_rejected(&f.data, ErrorKind::NewerSchema);
        assert_eq!(fs::read(database).unwrap(), before);
    }
    #[test]
    fn invocations_are_invisible_to_unobserved_workspaces() {
        let f = Fixture::new();
        f.complete();
        let invocation_id = &f.stream.invocation_id;
        let other = f.root.join("other");
        fs::create_dir(&other).unwrap();
        assert!(list(&f.data, &other, &[]).unwrap().is_empty());
        assert_eq!(
            read_record(&f.data, &other, invocation_id)
                .unwrap_err()
                .kind,
            ErrorKind::Missing
        );
        assert!(artifact(&f.data, &other, invocation_id, "bep.binpb.zst").is_err());
    }
    #[test]
    fn workspace_aliases_list_the_same_invocations() {
        let f = Fixture::new();
        f.complete();
        let alias = f.root.join("alias");
        symlink(&f.ws, &alias).unwrap();
        assert_eq!(
            list(&f.data, &alias, &[]).unwrap(),
            list(&f.data, &f.ws, &[]).unwrap()
        );
    }
    #[test]
    fn artifact_paths_and_symlinks_cannot_escape_the_invocation_directory() {
        let f = Fixture::new();
        f.complete();
        let invocation_id = &f.stream.invocation_id;
        assert!(artifact(&f.data, &f.ws, "../../escape", "bep.binpb.zst").is_err());
        assert!(artifact(&f.data, &f.ws, invocation_id, "../zelith.db").is_err());
        let path = f.dir().join("attempt/1/bep.binpb.zst");
        fs::remove_file(&path).unwrap();
        symlink(f.data.join("zelith.db"), &path).unwrap();
        assert_eq!(
            artifact(&f.data, &f.ws, invocation_id, "bep.binpb.zst")
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
    }
    #[test]
    fn invocation_records_survive_when_invocation_details_disappear() {
        let f = Fixture::new();
        f.complete();
        fs::remove_dir_all(f.dir()).unwrap();
        assert_eq!(list(&f.data, &f.ws, &[]).unwrap().len(), 1);
    }
    fn workspace_id(store: &Store, ws: &Path) -> String {
        store
            .conn
            .query_row(
                "SELECT id FROM workspace WHERE canonical_path=?1",
                [ws.canonicalize().unwrap().as_os_str().as_bytes()],
                |r| r.get(0),
            )
            .unwrap()
    }

    /// Fill the recent window so earlier records need a pin to resurface.
    fn insert_recent_window(store: &Store, ws_ids: &[String]) -> Vec<String> {
        let ids: Vec<_> = (0..LIST_LIMIT).map(|i| format!("recent-{i}")).collect();
        for (i, id) in ids.iter().enumerate() {
            store
                .conn
                .execute(
                    "INSERT INTO invocation(id,workspace_id,started_at_ms) VALUES(?1,?2,?3)",
                    params![id, &ws_ids[i % ws_ids.len()], 2000 + i as i64],
                )
                .unwrap();
        }
        ids
    }

    /// Seed the in-memory cache the way a finished worker leaves it.
    fn cache_diagnostic(core: &Core, ws: &Path, id: &str) {
        core.state
            .lock()
            .unwrap()
            .diagnostics
            .push_back(ProcessDiagnostic {
                id: id.to_string(),
                workspace: ws.to_string_lossy().into_owned(),
                cmd: "build".into(),
                command_arguments: "//:app".into(),
                started_at: 1,
                process_exit_code: Some(9),
                output: "tail".into(),
            });
    }

    #[test]
    fn search_ids_finds_older_repo_records_and_limits_matches_to_the_newest_eight() {
        let (f, sibling) = shared_repo_pair();
        let store = Store::open(&f.data).unwrap();
        let recent = insert_recent_window(&store, &[workspace_id(&store, &f.ws)]);
        drop(store);
        let id = &sibling.stream.invocation_id;
        for query in [id.to_uppercase(), id[4..32].to_owned()] {
            let hits = palette_invocations(&f.data, &f.ws, Some(&query)).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(&hits[0].id, id);
        }
        let hits = palette_invocations(&f.data, &f.ws, Some("recent")).unwrap();
        assert!(hits.iter().map(|r| &r.id).eq(recent.iter().rev().take(8)));
    }

    #[test]
    fn history_limits_matches_after_excluding_queries() {
        let f = Fixture::new();
        f.complete();
        let store = Store::open(&f.data).unwrap();
        let ws = workspace_id(&store, &f.ws);
        let sql = "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<215)
                   INSERT INTO invocation(id,workspace_id,cmd,started_at_ms)
                   SELECT i,?1,CASE WHEN i>120 THEN 'query' WHEN i%3=0 THEN 'test'
                          WHEN i%3=1 THEN 'build' ELSE 'run' END,unixepoch('now')*1000-215+i FROM n";
        store.conn.execute(sql, [ws]).unwrap();
        drop(store);

        let recent = list(&f.data, &f.ws, &[]).unwrap();
        let core = Core::new();
        let ws = f.ws.canonicalize().unwrap();
        // A stored query retires its diagnostic without entering the filtered list.
        cache_diagnostic(&core, &ws, "215");
        let history = crate::load_invocation_history(
            &core,
            &ws,
            None,
            Ok(f.data.clone()),
            Some((Default::default(), "all".into())),
        );
        assert!(history.diagnostics.is_empty());
        let ids =
            |rows: Vec<InvocationRecord>| rows.into_iter().map(|r| r.id.parse::<i32>().unwrap());
        assert!(ids(recent).eq((116..=215).rev()));
        assert!(ids(palette_invocations(&f.data, &ws, None).unwrap()).eq((16..=215).rev()));
        assert!(ids(history.saved.unwrap()).eq((21..=120).rev()));
    }

    #[test]
    fn history_filters_by_root_before_limiting_recent_rows() {
        use crate::store::analytics::Filter;
        let (f, sibling) = shared_repo_pair();
        let store = Store::open(&f.data).unwrap();
        let sibling_id = workspace_id(&store, &sibling.ws);
        store
            .conn
            .execute(
                "UPDATE workspace SET root_relpath='tools' WHERE id=?1",
                [&sibling_id],
            )
            .unwrap();
        insert_recent_window(&store, &[sibling_id]);
        drop(store);

        let history = |root_relpath| {
            let filter = (
                Filter {
                    start: Some("1969-12-31".into()),
                    end: Some("1970-01-02".into()),
                    cmd: Some("*".into()),
                    root_relpath,
                    ..Filter::default()
                },
                "all".into(),
            );
            list_history(&f.data, &f.ws, &[], None, Some(&filter), &[])
                .unwrap()
                .0
        };
        let recent = history(None);
        assert_eq!(recent.len(), LIST_LIMIT);
        assert!(recent.iter().all(|row| row.id.starts_with("recent-")));
        let rows = history(Some(".".into()));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, f.stream.invocation_id);
        assert_eq!(rows[0].root_relpath.as_deref(), Some("."));
    }

    #[test]
    fn history_includes_undated_records_only_with_default_dates() {
        use crate::store::analytics::Filter;
        let f = Fixture::new();
        f.complete();
        Store::open(&f.data)
            .unwrap()
            .conn
            .execute("UPDATE invocation SET started_at_ms=NULL", [])
            .unwrap();
        let count = |start, end| {
            let filter = (
                Filter {
                    start,
                    end,
                    ..Filter::default()
                },
                "all".into(),
            );
            let (rows, _) = list_history(&f.data, &f.ws, &[], None, Some(&filter), &[]).unwrap();
            rows.len()
        };
        assert_eq!(count(None, None), 1);
        assert_eq!(count(Some("2026-01-01".into()), None), 0);
        assert_eq!(count(None, Some("2026-01-01".into())), 0);
    }

    #[test]
    fn list_includes_pinned_records_older_than_its_recent_limit() {
        let (f, sibling) = shared_repo_pair();
        let store = Store::open(&f.data).unwrap();
        let ids = [
            workspace_id(&store, &f.ws),
            workspace_id(&store, &sibling.ws),
        ];
        let recent_ids = insert_recent_window(&store, &ids);
        drop(store);
        let recent = list(&f.data, &f.ws, &[]).unwrap();
        assert!(recent.iter().map(|r| &r.id).eq(recent_ids.iter().rev()));

        let selected_id = &f.stream.invocation_id;
        let live_id = &sibling.stream.invocation_id;
        let pinned = [
            selected_id.clone(),
            live_id.clone(),
            recent_ids.last().unwrap().clone(),
            live_id.clone(),
        ];
        let invocations = list(&f.data, &f.ws, &pinned).unwrap();
        assert_eq!(&invocations[..LIST_LIMIT], recent.as_slice());
        let mut expected = [selected_id, live_id];
        expected.sort();
        assert!(invocations[LIST_LIMIT..].iter().map(|r| &r.id).eq(expected));
    }

    /// Both lists retire a local diagnostic without pulling a saved record
    /// outside their window into the result.
    #[test]
    fn history_list_retires_a_diagnostic_once_its_record_is_persisted() {
        let (f, sibling) = shared_repo_pair();
        let ws = f.ws.canonicalize().unwrap();
        let store = Store::open(&f.data).unwrap();
        let ids = [workspace_id(&store, &ws), workspace_id(&store, &sibling.ws)];
        insert_recent_window(&store, &ids);
        drop(store);

        let core = Core::new();
        let recorded = f.stream.invocation_id.clone();
        cache_diagnostic(&core, &ws, &recorded);

        let history = crate::load_invocation_history(&core, &ws, None, Ok(f.data.clone()), None);
        let saved = history.saved.unwrap();
        assert_eq!(saved.len(), LIST_LIMIT);
        assert!(saved.iter().all(|record| record.id.starts_with("recent-")));
        assert!(history.diagnostics.is_empty());
        assert!(core.state.lock().unwrap().diagnostics.is_empty());

        // The selected pin still surfaces the same record.
        let history = crate::load_invocation_history(
            &core,
            &ws,
            Some(recorded.clone()),
            Ok(f.data.clone()),
            None,
        );
        let saved = history.saved.unwrap();
        assert!(saved.iter().any(|record| record.id == recorded));
        assert!(history.diagnostics.is_empty());

        let history = crate::load_invocation_history(&core, &ws, None, Ok(f.data.clone()), None);
        assert!(history.diagnostics.is_empty());
    }

    /// Repo scope is not ownership: a same-id record owned by a sibling
    /// workspace cannot retire this workspace's diagnostic, and a store
    /// failure keeps the diagnostic while reporting the error itself.
    #[test]
    fn history_list_keeps_diagnostics_without_a_matching_owner() {
        let (f, sibling) = shared_repo_pair();
        let ws = f.ws.canonicalize().unwrap();
        let core = Core::new();
        let sibling_id = sibling.stream.invocation_id.clone();
        cache_diagnostic(&core, &ws, &sibling_id);

        let history = crate::load_invocation_history(&core, &ws, None, Ok(f.data.clone()), None);
        assert!(history.saved.is_ok());
        assert_eq!(history.diagnostics.len(), 1);
        assert_eq!(history.diagnostics[0].id, sibling_id);
        assert_eq!(core.state.lock().unwrap().diagnostics.len(), 1);

        let history = crate::load_invocation_history(
            &core,
            &ws,
            None,
            Err("specific path error".to_string()),
            None,
        );
        assert_eq!(
            history.saved.as_ref().unwrap_err().as_str(),
            "specific path error"
        );
        assert_eq!(history.diagnostics.len(), 1);
        assert_eq!(core.state.lock().unwrap().diagnostics.len(), 1);
    }

    fn shared_repo_pair() -> (Fixture, Fixture) {
        let f = Fixture::new();
        let mut sibling = Fixture::new();
        sibling.data = f.data.clone();
        crate::workspace::test_support::repo(&f.ws, "https://example.com/shared.git");
        crate::workspace::test_support::repo(&sibling.ws, "https://example.com/shared.git");
        f.complete();
        sibling.complete();
        (f, sibling)
    }

    #[test]
    fn existing_store_preserves_missing_and_old_storage() {
        use std::os::unix::fs::PermissionsExt;

        let f = Fixture::new();
        let open_error = || {
            Store::existing(&f.data)
                .err()
                .expect("storage read failed")
                .kind
        };
        assert_eq!(open_error(), ErrorKind::Missing);
        assert!(!f.data.exists());

        drop(released_db(&f, V4));
        let db = f.data.join("zelith.db");
        let before = fs::read(&db).unwrap();
        assert_eq!(open_error(), ErrorKind::UnsupportedSchema);
        assert_eq!(fs::read(&db).unwrap(), before);
        assert!(!f.data.join("zelith.db-wal").exists());
        fs::set_permissions(&f.data, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(open_error(), ErrorKind::Permission);
        assert_eq!(
            fs::metadata(&f.data).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }

    #[test]
    fn existing_store_limits_history_but_counts_all_matches_in_one_workspace() {
        let (f, sibling) = shared_repo_pair();
        let id = &f.stream.invocation_id;
        let other = &sibling.stream.invocation_id;
        let writer = Store::open(&f.data).unwrap();
        let workspace = workspace_id(&writer, &f.ws);
        writer
            .conn
            .execute(
                "UPDATE invocation SET started_at_ms=1728043200000,finished_at_ms=1728043300000",
                [],
            )
            .unwrap();
        for offset in 1..=LIST_LIMIT as i64 {
            writer
                .conn
                .execute(
                    "INSERT INTO invocation(id,workspace_id,cmd,started_at_ms,finished_at_ms)
                 VALUES(?1,?2,'build',1728043200000+?3,1728043200001+?3)",
                    params![uuid::Uuid::new_v4().to_string(), workspace, offset],
                )
                .unwrap();
        }
        drop(writer);

        let store = Store::existing(&f.data).unwrap();
        assert!(store.conn.is_readonly(rusqlite::MAIN_DB).unwrap());
        assert_eq!(store.workspaces().unwrap().len(), 2);
        let day: String = store
            .conn
            .query_row(
                "SELECT date(1728043200,'unixepoch','localtime')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let filter = Filter {
            workspace_id: Some(workspace.clone()),
            start: Some(day.clone()),
            end: Some(day),
            ..Filter::default()
        };
        let history = store.history(&filter).unwrap();
        let analytics = store.analytics(&filter).unwrap();
        assert_eq!(history.len(), LIST_LIMIT);
        assert!(history.iter().all(|row| &row.id != id && &row.id != other));
        assert_eq!(analytics.days[0].count, LIST_LIMIT as i64 + 1);
        assert_eq!(analytics.days[0].workspace_counts.len(), 1);
    }

    #[test]
    fn saved_detail_and_comparison_require_the_left_workspace() {
        let (f, sibling) = shared_repo_pair();
        let id = &f.stream.invocation_id;
        let other = &sibling.stream.invocation_id;
        let store = Store::existing(&f.data).unwrap();
        let workspace = workspace_id(&store, &f.ws);
        let sibling_workspace = workspace_id(&store, &sibling.ws);
        assert_eq!(store.saved(&workspace, id).unwrap().record.id, *id);
        assert_eq!(
            store.saved(&workspace, other).unwrap_err().kind,
            ErrorKind::Missing
        );
        assert_eq!(
            store
                .comparison(&workspace, id, Some(other))
                .unwrap()
                .unwrap()
                .record
                .id,
            *other
        );
        assert_eq!(
            store
                .comparison(&sibling_workspace, id, Some(other))
                .unwrap_err()
                .kind,
            ErrorKind::Missing
        );
    }

    #[test]
    fn raw_reads_current_attempt_with_completion_checks() {
        use std::io::Read as _;

        let f = Fixture::new();
        f.complete();
        let id = &f.stream.invocation_id;
        let writer = Store::open(&f.data).unwrap();
        let workspace = workspace_id(&writer, &f.ws);
        let store = Store::existing(&f.data).unwrap();

        let dir = f.dir().join("attempt/1");
        let bep = dir.join("bep.binpb.zst");
        let execution_log = super::super::events::EXECUTION_LOG;
        let (mut file, complete) = store.raw(&workspace, id, "bep.binpb.zst").unwrap();
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, fs::read(&bep).unwrap());
        assert!(complete);

        fs::write(dir.join(execution_log), b"execution-log bytes").unwrap();
        assert!(store.raw(&workspace, id, execution_log).unwrap().1);
        writer
            .conn
            .execute("UPDATE invocation SET received_complete=0", [])
            .unwrap();
        assert!(!store.raw(&workspace, id, "bep.binpb.zst").unwrap().1);
        assert_eq!(
            store.raw(&workspace, id, execution_log).unwrap_err().kind,
            ErrorKind::Missing
        );
    }

    #[test]
    fn raw_rejects_unsafe_attempt_directories_and_files() {
        use std::os::unix::fs::PermissionsExt;

        let f = Fixture::new();
        f.complete();
        let id = &f.stream.invocation_id;
        let writer = Store::open(&f.data).unwrap();
        let workspace = workspace_id(&writer, &f.ws);
        let store = Store::existing(&f.data).unwrap();
        let dir = f.dir().join("attempt/1");
        let bep = dir.join("bep.binpb.zst");

        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            store.raw(&workspace, id, "bep.binpb.zst").unwrap_err().kind,
            ErrorKind::Permission
        );
        assert_eq!(
            fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
            0o755
        );
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();

        fs::remove_file(&bep).unwrap();
        symlink(f.data.join("zelith.db"), &bep).unwrap();
        assert_eq!(
            store.raw(&workspace, id, "bep.binpb.zst").unwrap_err().kind,
            ErrorKind::Permission
        );
        writer
            .conn
            .execute("UPDATE invocation SET attempt=2", [])
            .unwrap();
        assert_eq!(
            store.raw(&workspace, id, "bep.binpb.zst").unwrap_err().kind,
            ErrorKind::Missing
        );
    }

    #[test]
    fn automatic_comparison_uses_left_root_beyond_recent_history() {
        let (current, left) = shared_repo_pair();
        let mut git = GitMetadata::read(&left.ws);
        git.root_relpath = Some("tools".into());
        refresh_workspace(&current.data, &left.ws, &git).unwrap();
        let left_id = &left.stream.invocation_id;
        let store = Store::open(&current.data).unwrap();
        store
            .conn
            .execute(
                "UPDATE invocation SET cmd='test',target_pattern='//a //b',exit_code=0,
                started_at_ms=CASE WHEN id=?1 THEN 500 ELSE 499 END",
                [left_id],
            )
            .unwrap();
        store
            .conn
            .execute(
                "WITH candidates(id,t,cmd,command_arguments) AS (VALUES
                ('future',501,'test','//a //b'),
                ('same-time',500,'test','//a //b'),
                ('running',498,'test','//a //b'),
                ('reordered',497,'test','//b //a'),
                ('other-command',496,'build','//a //b'),
                ('previous',10,'test','//a //b'),
                ('older',5,'test','//a //b')
             )
             INSERT INTO invocation(id,workspace_id,started_at_ms,cmd,target_pattern,exit_code)
             SELECT c.id,r.workspace_id,c.t,c.cmd,c.command_arguments,0
             FROM candidates c JOIN invocation r ON r.id=?1",
                [left_id],
            )
            .unwrap();
        store
            .conn
            .execute(
                "WITH RECURSIVE n(t) AS (VALUES(100) UNION ALL SELECT t+1 FROM n WHERE t<200)
             INSERT INTO invocation(id,workspace_id,started_at_ms,cmd,target_pattern,exit_code)
             SELECT 'failed-'||t,workspace_id,t,cmd,target_pattern,1 FROM invocation,n WHERE id=?1",
                [left_id],
            )
            .unwrap();
        drop(store);

        let previous = |id: &str| {
            comparison_invocation(&current.data, &current.ws, id, None, &["running".into()])
                .unwrap()
        };
        assert_eq!(previous(left_id).unwrap().record.id, "previous");
        assert!(previous(&current.stream.invocation_id).is_none());
    }

    #[test]
    fn automatic_comparison_ranks_visible_worktrees_together() {
        let (current, left) = shared_repo_pair();
        let left_id = &left.stream.invocation_id;
        let sibling_id = &current.stream.invocation_id;
        let store = Store::open(&current.data).unwrap();
        store
            .conn
            .execute(
                "UPDATE invocation SET cmd='test',target_pattern='//a',exit_code=0,
             started_at_ms=CASE WHEN id=?1 THEN 30 ELSE 20 END",
                [left_id],
            )
            .unwrap();
        store
            .conn
            .execute(
                "INSERT INTO invocation(id,workspace_id,cmd,target_pattern,exit_code,started_at_ms)
             SELECT 'older',workspace_id,cmd,target_pattern,0,10 FROM invocation WHERE id=?1",
                [left_id],
            )
            .unwrap();
        drop(store);

        let previous = |ws: &Path| {
            comparison_invocation(&current.data, ws, left_id, None, &[])
                .unwrap()
                .map(|r| r.record.id)
        };
        assert_eq!(previous(&current.ws).as_ref(), Some(sibling_id));
        assert_eq!(previous(&left.ws).as_ref(), Some(sibling_id));

        let mut git = GitMetadata::read(&left.ws);
        git.root_relpath = None;
        refresh_workspace(&current.data, &left.ws, &git).unwrap();
        assert_eq!(previous(&current.ws).as_deref(), Some("older"));
        refresh_workspace(&current.data, &current.ws, &git).unwrap();
        assert_eq!(previous(&current.ws).as_ref(), Some(sibling_id));

        git.repo_url = Some("https://example.com/other.git".into());
        refresh_workspace(&current.data, &current.ws, &git).unwrap();
        assert_eq!(previous(&left.ws).as_deref(), Some("older"));
        assert_eq!(previous(&current.ws), None);
    }

    #[test]
    fn manual_comparison_rechecks_history_visibility_across_roots() {
        let (current, left) = shared_repo_pair();
        let left_id = &left.stream.invocation_id;
        let right_id = &current.stream.invocation_id;
        let compare = |ws: &Path, right: &str| {
            comparison_invocation(&current.data, ws, left_id, Some(right), &[])
        };
        let mut git = GitMetadata::read(&left.ws);
        git.root_relpath = Some("tools".into());
        refresh_workspace(&current.data, &left.ws, &git).unwrap();
        assert_eq!(
            compare(&current.ws, right_id).unwrap().unwrap().record.id,
            *right_id
        );

        git.root_relpath = None;
        refresh_workspace(&current.data, &left.ws, &git).unwrap();
        assert_eq!(
            compare(&current.ws, right_id).unwrap().unwrap().record.id,
            *right_id
        );

        git.repo_url = None;
        refresh_workspace(&current.data, &left.ws, &git).unwrap();
        assert_eq!(
            compare(&current.ws, right_id).unwrap_err().kind,
            ErrorKind::Missing
        );
        assert_eq!(
            compare(&left.ws, right_id).unwrap_err().kind,
            ErrorKind::Missing
        );
        assert_eq!(
            compare(&left.ws, left_id).unwrap().unwrap().record.id,
            *left_id
        );
    }

    #[test]
    fn same_repo_invocations_are_listed_across_workspaces() {
        let (f, sibling) = shared_repo_pair();
        let own_id = f.stream.invocation_id.clone();
        let sibling_id = sibling.stream.invocation_id.clone();
        let own_path = f.ws.canonicalize().unwrap().to_string_lossy().into_owned();
        let sibling_path = sibling
            .ws
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();

        let from_first = list(&f.data, &f.ws, &[]).unwrap();
        let from_second = list(&f.data, &sibling.ws, &[]).unwrap();
        assert_eq!(from_first, from_second);
        assert_eq!(from_first.len(), 2);
        assert_eq!(
            from_first
                .iter()
                .find(|record| record.id == own_id)
                .unwrap()
                .workspace
                .as_deref(),
            Some(own_path.as_str())
        );
        assert_eq!(
            from_first
                .iter()
                .find(|record| record.id == sibling_id)
                .unwrap()
                .workspace
                .as_deref(),
            Some(sibling_path.as_str())
        );
    }

    #[test]
    fn same_repo_records_artifacts_and_details_cross_workspaces() {
        let (f, sibling) = shared_repo_pair();
        let sibling_id = sibling.stream.invocation_id.clone();
        let sibling_path = sibling
            .ws
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();

        let record = read_record(&f.data, &f.ws, &sibling_id).unwrap();
        assert_eq!(record.workspace.as_deref(), Some(sibling_path.as_str()));
        assert!(artifact(&f.data, &f.ws, &sibling_id, "bep.binpb.zst").is_ok());

        let detail = crate::detail::invocation_detail(&f.data, &f.ws, &sibling_id).unwrap();
        assert!(matches!(detail.bep, crate::detail::Section::Ok { .. }));
    }

    #[test]
    fn cross_repository_reads_require_the_recorded_workspace() {
        let (f, _sibling) = shared_repo_pair();
        let mut other = Fixture::new();
        other.data = f.data.clone();
        crate::workspace::test_support::repo(&other.ws, "https://example.com/other.git");
        other.complete();
        let other_id = other.stream.invocation_id.clone();

        assert_eq!(
            list(&f.data, &f.ws, std::slice::from_ref(&other_id)).unwrap(),
            list(&f.data, &f.ws, &[]).unwrap(),
        );
        assert_eq!(
            read_record(&f.data, &f.ws, &other_id).unwrap_err().kind,
            ErrorKind::Missing
        );
        assert!(
            palette_invocations(&f.data, &f.ws, Some(&other_id))
                .unwrap()
                .is_empty()
        );
        assert!(artifact(&f.data, &f.ws, &other_id, "bep.binpb.zst").is_err());
        assert!(crate::detail::invocation_detail(&f.data, &f.ws, &other_id).is_err());

        let owner = invocation_workspace(&f.data, &f.ws, &other_id).unwrap();
        crate::detail::invocation_detail(&f.data, &owner, &other_id).unwrap();
        artifact(&f.data, &owner, &other_id, "bep.binpb.zst").unwrap();
        let compare = |right| comparison_invocation(&f.data, &owner, &other_id, Some(right), &[]);
        assert!(compare(&other_id).is_ok());
        assert!(compare(&f.stream.invocation_id).is_err());
    }

    #[test]
    fn workspaces_without_repo_url_only_see_themselves() {
        let f = Fixture::new();
        let mut plain = Fixture::new();
        plain.data = f.data.clone();
        let mut other_plain = Fixture::new();
        other_plain.data = f.data.clone();
        crate::workspace::test_support::repo(&f.ws, "https://example.com/shared.git");
        f.complete();
        plain.complete();
        other_plain.complete();

        assert_eq!(list(&f.data, &f.ws, &[]).unwrap().len(), 1);
        let plain_list = list(&f.data, &plain.ws, &[]).unwrap();
        assert_eq!(plain_list.len(), 1);
        assert_eq!(plain_list[0].id, plain.stream.invocation_id);
        assert_eq!(
            read_record(&f.data, &plain.ws, &other_plain.stream.invocation_id)
                .unwrap_err()
                .kind,
            ErrorKind::Missing
        );
    }

    #[test]
    fn concurrent_first_saves_keep_both_invocations() {
        let first = Fixture::new();
        let mut second = Fixture::new();
        second.data = first.data.clone();
        second.ws = first.ws.clone();
        let start = std::sync::Barrier::new(2);
        let save = |f: &Fixture| {
            start.wait();
            f.complete();
        };
        std::thread::scope(|scope| {
            scope.spawn(|| save(&first));
            save(&second);
        });

        for f in [&first, &second] {
            let saved = read_record(&f.data, &f.ws, &f.stream.invocation_id).unwrap();
            assert_eq!(saved.exit_code, Some(0));
        }
    }

    #[test]
    fn history_reads_committed_rows_while_a_writer_is_active() {
        let f = Fixture::new();
        f.complete();
        let (send, receive) = std::sync::mpsc::channel();
        let read = || {
            let _ = send.send(list(&f.data, &f.ws, &[]).unwrap());
        };
        let observed = std::thread::scope(|scope| {
            let mut writer = Store::open(&f.data).unwrap();
            let tx = writer
                .conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .unwrap();
            tx.execute("UPDATE invocation SET exit_code=1", []).unwrap();
            scope.spawn(read);
            let rows = receive.recv_timeout(Duration::from_secs(10));
            tx.commit().unwrap();
            rows
        });
        assert_eq!(observed.unwrap()[0].exit_code, Some(0));
        assert_eq!(list(&f.data, &f.ws, &[]).unwrap()[0].exit_code, Some(1));
    }

    #[test]
    fn first_read_initializes_storage_and_later_reads_use_read_only_connections() {
        let f = Fixture::new();
        let database = f.data.join("zelith.db");
        assert!(!database.exists());
        assert!(list(&f.data, &f.ws, &[]).unwrap().is_empty());
        assert!(database.is_file());
        let reader = Store::read(&f.data).unwrap();
        assert!(reader.conn.is_readonly(rusqlite::MAIN_DB).unwrap());
        drop(reader);
        f.complete();
        let saved = read_invocation(&f.data, &f.ws, &f.stream.invocation_id).unwrap();
        assert_eq!(saved.record.id, f.stream.invocation_id);
        assert!(saved.events.unwrap().1);
    }

    #[test]
    fn read_enables_wal_then_reopens_read_only() -> Result<(), StoreError> {
        let f = Fixture::new();
        let store = Store::open(&f.data)?;
        let mode: String = store
            .conn
            .query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
        assert_eq!(mode, "delete");
        drop(store);

        let first = Store::read(&f.data)?;
        assert!(!first.conn.is_readonly(rusqlite::MAIN_DB)?);
        let mode: String = first
            .conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        assert_eq!(mode, "wal");
        drop(first);

        let second = Store::read(&f.data)?;
        assert!(second.conn.is_readonly(rusqlite::MAIN_DB)?);
        Ok(())
    }

    #[test]
    fn rollback_journal_forces_a_writable_read_in_wal_mode() -> Result<(), StoreError> {
        let f = Fixture::new();
        drop(Store::open(&f.data)?);
        let reader = Store::read(&f.data)?;
        assert!(reader.conn.is_readonly(rusqlite::MAIN_DB)?);
        let mode: String = reader
            .conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        assert_eq!(mode, "wal");
        drop(reader);

        Dir::root(&f.data)?.file("zelith.db-journal", true)?;
        let reader = Store::read(&f.data)?;
        assert!(!reader.conn.is_readonly(rusqlite::MAIN_DB)?);
        Ok(())
    }

    #[test]
    fn independent_readers_keep_sqlite_sidecars_safe() {
        let f = Fixture::new();
        f.complete();
        std::thread::scope(|scope| spawn_history_readers(scope, &f));
    }

    fn spawn_history_readers<'scope>(
        scope: &'scope std::thread::Scope<'scope, '_>,
        f: &'scope Fixture,
    ) {
        for _ in 0..4 {
            scope.spawn(move || read_history_repeatedly(f));
        }
    }

    #[test]
    fn linked_database_sidecars_are_rejected() {
        let f = Fixture::new();
        drop(Store::open(&f.data).unwrap());
        symlink(f.data.join("zelith.db"), f.data.join("zelith.db-wal")).unwrap();
        assert_rejected(&f.data, ErrorKind::Permission);
    }

    fn read_history_repeatedly(f: &Fixture) {
        for _ in 0..10 {
            assert_eq!(list(&f.data, &f.ws, &[]).unwrap().len(), 1);
            super::super::analytics::query(&f.data, &f.ws, Default::default()).unwrap();
        }
    }
}

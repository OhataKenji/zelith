//! Create and upgrade zelith.db from the same sequence of released schemas.

use super::{ErrorKind, StoreError, fail};
use rusqlite::{Connection, TransactionBehavior};

const MIGRATIONS: &[(i64, &str)] = &[
    (3, include_str!("migrations/003.sql")),
    (4, include_str!("migrations/004.sql")),
    (5, include_str!("migrations/005.sql")),
    (6, include_str!("migrations/006.sql")),
];
pub(super) const CURRENT: i64 = MIGRATIONS.last().expect("missing initial migration").0;

pub(super) fn prepare(conn: &mut Connection, fresh: bool) -> Result<(), StoreError> {
    // Setting synchronous can parse DDL that only a newer SQLite understands.
    let found = version(conn, fresh)?;
    conn.execute_batch("PRAGMA synchronous=FULL;")?;
    if found == CURRENT {
        return Ok(());
    }

    // Another process may have finished upgrading while we waited for the writer lock.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let applied = version(&tx, fresh)?;
    if applied == CURRENT {
        return Ok(());
    }
    for &(target, sql) in MIGRATIONS {
        if target <= applied {
            continue;
        }
        match tx.execute_batch(sql) {
            Err(e) if e.sqlite_extended_error_code() == Some(rusqlite::ffi::SQLITE_ERROR) => {
                return Err(fail(ErrorKind::MigrationFailed(target)));
            }
            result => result?,
        }
    }
    tx.pragma_update(None, "user_version", CURRENT)?;
    tx.commit()?;
    Ok(())
}

fn version(conn: &Connection, fresh: bool) -> Result<i64, StoreError> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    match version {
        0 if fresh => Ok(0),
        _ if version > CURRENT => Err(fail(ErrorKind::NewerSchema)),
        _ if MIGRATIONS.iter().any(|&(target, _)| target == version) => Ok(version),
        _ => Err(fail(ErrorKind::UnsupportedSchema)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::events::test_support::Fixture;
    use std::path::Path;
    use std::time::Duration;
    use std::{fs, io};

    #[test]
    fn registered_migrations_match_every_sql_file_in_version_order() -> io::Result<()> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/store/migrations");
        let files = fs::read_dir(&dir)?.collect::<io::Result<Vec<_>>>()?;
        let file_count = files
            .iter()
            .filter(|f| f.path().extension() == Some("sql".as_ref()))
            .count();
        assert_eq!(file_count, MIGRATIONS.len());

        for (expected, &(version, sql)) in (3..).zip(MIGRATIONS) {
            assert_eq!(version, expected);
            let path = dir.join(format!("{version:03}.sql"));
            assert_eq!(fs::read_to_string(&path)?, sql, "{}", path.display());
        }
        Ok(())
    }

    #[test]
    fn busy_commit_keeps_v3_intact_and_allows_retry() -> Result<(), StoreError> {
        let f = Fixture::new();
        let path = f.root.join("zelith.db");
        let mut writer = Connection::open(&path)?;
        writer.busy_timeout(Duration::ZERO)?;
        writer.execute_batch(include_str!("../../tests/fixtures/zelith-v3.sql"))?;
        writer.execute_batch(
            "PRAGMA journal_mode=DELETE;
             INSERT INTO invocation(id,cmd) VALUES('old','test');",
        )?;

        // A reader in rollback journal mode allows BEGIN IMMEDIATE and the ALTERs,
        // but prevents the writer from taking the exclusive lock needed to commit.
        let reader = Connection::open(&path)?;
        reader.execute_batch("BEGIN; SELECT * FROM invocation;")?;
        assert_eq!(
            prepare(&mut writer, false).unwrap_err().kind,
            ErrorKind::Busy
        );
        reader.execute_batch("COMMIT;")?;

        assert_eq!(version(&writer, false)?, 3);
        assert!(!writer.column_exists(None, "invocation", "analysis_ms")?);
        assert!(!writer.column_exists(None, "workspace", "root_relpath")?);
        assert!(!writer.column_exists(None, "invocation", "failed_test_count")?);

        prepare(&mut writer, false)?;
        let cmd: String = writer.query_row(
            "SELECT cmd FROM invocation WHERE id='old' AND analysis_ms IS NULL AND failed_test_count IS NULL",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(cmd, "test");
        Ok(())
    }
}

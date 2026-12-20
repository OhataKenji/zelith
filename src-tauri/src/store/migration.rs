//! Create and upgrade history from the same sequence of released schemas.

use super::{ErrorKind, StoreError, fail};
use rusqlite::types::Value;
use rusqlite::{Connection, ErrorCode, TransactionBehavior};

const BASE: i64 = 3;
const INITIAL: &str = include_str!("migrations/003.sql");
const UPGRADES: &[&str] = &[
    include_str!("migrations/004.sql"),
    include_str!("migrations/005.sql"),
];
pub(super) const CURRENT: i64 = BASE + UPGRADES.len() as i64;

pub(super) fn prepare(conn: &mut Connection, fresh: bool) -> Result<(), StoreError> {
    if version(conn, fresh)? == CURRENT {
        return validate_current(conn);
    }

    // Another process may have finished upgrading while we waited for the writer lock.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let applied = match version(&tx, fresh)? {
        CURRENT => return validate_current(&tx),
        0 => {
            tx.execute_batch(INITIAL)?;
            0
        }
        old => {
            let count = (old - BASE) as usize;
            validate_source(&tx, &UPGRADES[..count])?;
            count
        }
    };
    for sql in &UPGRADES[applied..] {
        tx.execute_batch(sql)?;
    }
    validate_current(&tx)?;
    tx.pragma_update(None, "user_version", CURRENT)?;
    tx.commit()?;
    Ok(())
}

fn version(conn: &Connection, fresh: bool) -> Result<i64, StoreError> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    match version {
        0 if fresh => Ok(0),
        BASE..=CURRENT => Ok(version),
        _ if version > CURRENT => Err(fail(ErrorKind::NewerSchema)),
        _ => Err(fail(ErrorKind::Corrupt)),
    }
}

// Compare metadata rather than CREATE statements. Released v4 put the metrics
// before the attempt columns, whereas ALTER TABLE appends them at the end.
fn validate_source(conn: &Connection, applied: &[&str]) -> Result<(), StoreError> {
    let expected = Connection::open_in_memory()?;
    expected.execute_batch(INITIAL)?;
    for sql in applied {
        expected.execute_batch(sql)?;
    }
    for sql in [
        "SELECT type, name, tbl_name FROM sqlite_schema
         WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
        "SELECT t.name, t.type, c.name, c.type, c.[notnull], c.dflt_value, c.pk, c.hidden
         FROM pragma_table_list t JOIN pragma_table_xinfo(t.name) c
         WHERE t.schema = 'main' AND t.name NOT GLOB 'sqlite_*' ORDER BY t.name, c.name",
        "SELECT i.name, i.[unique], i.partial, c.name, c.[desc], c.coll
         FROM sqlite_schema t JOIN pragma_index_list(t.name) i JOIN pragma_index_xinfo(i.name) c
         WHERE t.type = 'table' ORDER BY i.name, c.seqno",
        "SELECT * FROM pragma_foreign_key_list('invocation')",
    ] {
        if metadata(conn, sql)? != metadata(&expected, sql)? {
            return Err(fail(ErrorKind::Corrupt));
        }
    }
    Ok(())
}

fn metadata(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<Vec<Value>>> {
    let mut stmt = conn.prepare(sql)?;
    let columns = stmt.column_count();
    stmt.query_map([], |row| (0..columns).map(|i| row.get(i)).collect())?
        .collect()
}

fn validate_current(conn: &Connection) -> Result<(), StoreError> {
    for sql in [
        "SELECT id, workspace_id, cmd, target_pattern, started_at_ms, finished_at_ms, exit_code,
                spawn_cache_hits, spawn_total, analysis_ms, execution_ms, attempt, received_complete
         FROM invocation LIMIT 0",
        "SELECT id, canonical_path, repo_url, root_relpath FROM workspace LIMIT 0",
    ] {
        conn.prepare(sql)
            .map_err(|error| match error.sqlite_error_code() {
                Some(ErrorCode::Unknown) => fail(ErrorKind::Corrupt),
                _ => StoreError::from(error),
            })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::events::test_support::Fixture;
    use std::time::Duration;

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

        prepare(&mut writer, false)?;
        let cmd: String = writer.query_row(
            "SELECT cmd FROM invocation WHERE id='old' AND analysis_ms IS NULL",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(cmd, "test");
        Ok(())
    }
}

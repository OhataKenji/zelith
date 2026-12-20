//! Create and upgrade history from the same sequence of released schemas.

use super::{ErrorKind, StoreError, fail};
use rusqlite::{Connection, TransactionBehavior};
use std::sync::OnceLock;

const MIGRATIONS: &[(i64, &str)] = &[
    (3, include_str!("migrations/003.sql")),
    (4, include_str!("migrations/004.sql")),
    (5, include_str!("migrations/005.sql")),
];
pub(super) const CURRENT: i64 = MIGRATIONS.last().expect("missing initial migration").0;

fn pending_migrations(applied: i64) -> impl Iterator<Item = (i64, &'static str)> {
    MIGRATIONS
        .iter()
        .copied()
        .filter(move |&(version, _)| version > applied)
}

pub(super) fn prepare(conn: &mut Connection, fresh: bool) -> Result<(), StoreError> {
    // Setting synchronous can parse DDL that only a newer SQLite understands.
    let found = version(conn, fresh)?;
    conn.execute_batch("PRAGMA synchronous=FULL;")?;
    if found == CURRENT {
        return validate_schema(conn, CURRENT);
    }

    // Another process may have finished upgrading while we waited for the writer lock.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let applied = version(&tx, fresh)?;
    if applied == CURRENT {
        return validate_schema(&tx, CURRENT);
    }
    if applied != 0 {
        validate_schema(&tx, applied)?;
    }
    for (_, sql) in pending_migrations(applied) {
        tx.execute_batch(sql)?;
    }
    validate_schema(&tx, CURRENT)?;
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

// SQLite stores CHECKs, foreign keys and indexes in the original CREATE statements.
type Schema = Vec<String>;

// ADD COLUMN inserts a space after the comma. A comma inside a literal,
// quoted identifier or comment may be data, so compare such statements verbatim.
fn schema_sql(sql: &str) -> String {
    if sql.contains(['\'', '"', '`', '[']) || sql.contains("--") || sql.contains("/*") {
        return sql.to_owned();
    }
    sql.split(',')
        .map(str::trim_ascii)
        .collect::<Vec<_>>()
        .join(",")
}

fn schema(conn: &Connection) -> rusqlite::Result<Schema> {
    conn.prepare(
        "SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
    )?
    .query_map([], |row| Ok(schema_sql(row.get_ref(0)?.as_str()?)))?
    .collect()
}

// A fresh v4 placed metrics before attempt, while upgrades appended them.
// A fresh v5 matches an upgraded v4 after trimming around commas.
fn known_schemas() -> rusqlite::Result<&'static [(i64, Schema)]> {
    static SCHEMAS: OnceLock<Vec<(i64, Schema)>> = OnceLock::new();
    if let Some(schemas) = SCHEMAS.get() {
        return Ok(schemas);
    }

    let mut schemas = Vec::new();
    for (start, ddl) in [
        MIGRATIONS[0],
        (4, include_str!("migrations/baselines/004.sql")),
    ] {
        let db = Connection::open_in_memory()?;
        db.execute_batch(ddl)?;
        schemas.push((start, schema(&db)?));
        for (version, sql) in pending_migrations(start) {
            db.execute_batch(sql)?;
            schemas.push((version, schema(&db)?));
        }
    }
    Ok(SCHEMAS.get_or_init(|| schemas))
}

fn validate_schema(conn: &Connection, version: i64) -> Result<(), StoreError> {
    let actual = schema(conn)?;
    if !known_schemas()?.contains(&(version, actual)) {
        return Err(fail(ErrorKind::UnsupportedSchema));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::events::test_support::Fixture;
    use std::path::Path;
    use std::time::Duration;
    use std::{fs, io};

    #[test]
    fn only_trims_ascii_whitespace_around_unquoted_commas() {
        assert_eq!(schema_sql("a \t,\r\n b,c"), "a,b,c");
        for sql in [
            "'a, b'",
            r#""a, b""#,
            "`a, b`",
            "[a, b]",
            "-- a, b\n",
            "/* a, b */",
            "a,\u{a0}b",
            "INTEGER NOT NULL",
            "CHECK (attempt >= 0)",
        ] {
            assert_eq!(schema_sql(sql), sql);
        }
    }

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

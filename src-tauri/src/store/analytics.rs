//! Read-only projections of Bazel invocation facts.
//! Artifacts and live runner state never participate in counting or filtering.
use super::{ErrorKind, Store, StoreError};
use rusqlite::{Connection, named_params, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::os::unix::ffi::OsStringExt;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filter {
    pub start: Option<String>,
    pub end: Option<String>,
    pub cmd: Option<String>,
    pub outcome: Option<String>,
    /// Exact `target_pattern` match for the daily series and period summary.
    /// The ranking includes all command arguments in the filtered period.
    pub command_arguments: Option<String>,
    /// None selects the current repository, "*" all workspaces, otherwise one ID.
    pub workspace_id: Option<String>,
    /// None includes all paths. An empty string selects unknown paths only.
    pub root_relpath: Option<String>,
}

/// All dated records in the period, independent of the history list window.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub count: i64,
    pub timed: i64,
    pub ok: i64,
    pub failed: i64,
    pub total_ms: i64,
    pub p50_ms: i64,
    pub p95_ms: i64,
}

/// The selected local dates and the same number of calendar days immediately before them.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct PeriodComparison {
    pub current: Summary,
    pub previous: Summary,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    pub day: String,
    pub count: i64,
    pub ok: i64,
    pub failed: i64,
    pub interrupted: i64,
    pub unknown: i64,
    /// Invocations carrying a recorded finish time; the denominator of the
    /// duration series. `count - timed` rows contribute nothing to it.
    pub timed: i64,
    /// Wall-clock total of invocations with a recorded finish time.
    pub total_ms: i64,
    /// Nearest-rank percentiles over the day's recorded durations.
    pub p50_ms: i64,
    pub p95_ms: i64,
    /// Spawn cache hits across invocations with runner counts.
    pub spawn_cache_hits: i64,
    /// Total spawns across invocations with runner counts; 0 when none exist.
    pub spawn_total: i64,
    /// Average analysis phase duration (ms) across invocations with analysis metrics.
    pub analysis_ms: i64,
    /// Average execution phase duration (ms) across invocations with execution metrics.
    pub execution_ms: i64,
    pub workspace_counts: BTreeMap<String, i64>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandArgumentDuration {
    /// A display name, never the Git remote URL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    pub command_arguments: String,
    pub root_relpath: Option<String>,
    pub invocations: i64,
    pub total_ms: i64,
    pub p50_ms: i64,
    pub p95_ms: i64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub path: String,
    pub root_relpath: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analytics {
    pub filter: Filter,
    pub today: String,
    pub summary: PeriodComparison,
    pub days: Vec<Day>,
    pub command_argument_ranking: Vec<CommandArgumentDuration>,
    pub workspaces: Vec<Workspace>,
}

// Local-date, default core command (`build`/`test`/`run`, or `*` for all), and outcome rules.
pub(super) const COMMAND_RESULT: &str = "((:cmd IS NULL AND cmd IN ('build','test','run')) OR :cmd = '*' OR cmd = :cmd)
    AND (:outcome IS NULL OR
        CASE WHEN exit_code IS NULL THEN 'unknown' WHEN exit_code=0 THEN 'ok' WHEN exit_code=8 THEN 'interrupted'
        ELSE 'failed' END = :outcome)";

// Local and UTC dates differ by at most one day. Only the UTC dates
// touching either boundary need per-row conversion to local time.
pub(super) const DATE_RANGE: &str = "started_at_ms >= :start AND started_at_ms < :end
    AND ((started_at_ms >= unixepoch(:first_day,'+1 day')*1000
          AND started_at_ms < unixepoch(:last_day)*1000)
         OR date(started_at_ms / 1000,'unixepoch','localtime') BETWEEN :first_day AND :last_day)";

// History uses the same workspace selection for its results and pinned rows.
pub(super) const FILTERED_INVOCATIONS: &str = "FROM invocation r JOIN workspace w ON w.id=r.workspace_id
    WHERE r.workspace_id IN (
        SELECT candidate.id FROM workspace candidate
        JOIN workspace current ON current.canonical_path=:workspace
        WHERE :selected_workspace='*' OR candidate.id=:selected_workspace
           OR (:selected_workspace IS NULL AND (candidate.id=current.id OR candidate.repo_url=current.repo_url))
    )";
const ROOT: &str = "(:root IS NULL OR root_relpath IS NULLIF(:root,''))";

fn valid_day(conn: &Connection, day: &str) -> Result<(), StoreError> {
    if day.len() != 10
        || !day.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
    {
        return Err(super::fail(ErrorKind::Invalid));
    }
    let normalized: Option<String> =
        conn.query_row("SELECT date(?1,'+0 days')", [day], |r| r.get(0))?;
    if normalized.as_deref() != Some(day) {
        return Err(super::fail(ErrorKind::Invalid));
    }
    Ok(())
}

/// Scan one extra UTC day on each side of the selected dates using the
/// timestamp index. DATE_RANGE handles skipped or repeated local midnights.
pub(super) fn bounds(conn: &Connection, start: &str, end: &str) -> Result<(i64, i64), StoreError> {
    let (start, end): (Option<i64>, Option<i64>) = conn.query_row(
        "SELECT unixepoch(?1,'-1 day')*1000,unixepoch(?2,'+2 days')*1000",
        params![start, end],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    start
        .zip(end)
        .ok_or_else(|| super::fail(ErrorKind::Invalid))
}

pub(super) struct DateRange {
    today: String,
    pub start: String,
    pub end: String,
}

pub(super) fn date_range(conn: &Connection, filter: &Filter) -> Result<DateRange, StoreError> {
    let range = conn.query_row(
        "SELECT today,coalesce(?1,date(today,'-29 days')),coalesce(?2,today)
         FROM (SELECT date('now','localtime') AS today)",
        params![filter.start, filter.end],
        |row| {
            Ok(DateRange {
                today: row.get(0)?,
                start: row.get(1)?,
                end: row.get(2)?,
            })
        },
    )?;
    valid_day(conn, &range.start)?;
    valid_day(conn, &range.end)?;
    Ok(range)
}

/// POSIX timezone state is refreshed when opening a workspace. No TZ env or
/// process-global environment mutation is needed by the app.
pub fn refresh_timezone() {
    // SAFETY: this declaration matches POSIX libc's argument-free `tzset`.
    unsafe extern "C" {
        fn tzset();
    }
    // SAFETY: tzset takes no arguments and initializes libc's timezone tables.
    // SQLite's localtime conversion reads this libc state; Rust has no safe API
    // for refreshing it after the platform timezone configuration changes.
    unsafe {
        tzset();
    }
}

fn validated_selection(
    tx: &Connection,
    path: &[u8],
    filter: &Filter,
) -> Result<(DateRange, Vec<Workspace>), StoreError> {
    let dates = date_range(tx, filter)?;
    let span: f64 = tx.query_row(
        "SELECT julianday(?2)-julianday(?1)+1",
        params![dates.start, dates.end],
        |r| r.get(0),
    )?;
    // Reject oversized requests explicitly; never silently truncate their data.
    if !(1.0..=366.0).contains(&span)
        || filter.cmd.as_deref().is_some_and(|s| {
            s != "*"
                && (s.is_empty()
                    || s.len() > 64
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
        })
        || filter
            .outcome
            .as_deref()
            .is_some_and(|s| !["ok", "failed", "interrupted", "unknown"].contains(&s))
        // Matches the limit on command arguments in store::events.
        || filter.command_arguments.as_deref().is_some_and(|s| s.len() > 64 * 1024)
    {
        return Err(super::fail(ErrorKind::Invalid));
    }
    let workspaces = workspace_candidates(tx, path)?;
    if let Some(selected) = &filter.workspace_id
        && selected != "*"
        && !workspaces.iter().any(|workspace| &workspace.id == selected)
    {
        return Err(super::fail(ErrorKind::Invalid));
    }
    Ok((dates, workspaces))
}

#[tracing::instrument(target = "zelith::operations", name = "analytics.metrics", skip_all)]
pub(crate) fn invocation_metrics(
    data: &Path,
    ws: &Path,
    filter: &Filter,
) -> Result<PeriodComparison, StoreError> {
    let ws = super::database::workspace_path(ws)?;
    let path = ws.as_os_str().as_encoded_bytes();
    let mut store = Store::read(data)?;
    let tx = store.conn.transaction()?;
    let (dates, _) = validated_selection(&tx, path, filter)?;
    comparison(&tx, path, filter, &dates)
}

#[tracing::instrument(target = "zelith::operations", name = "analytics.query", skip_all)]
pub fn query(data: &Path, ws: &Path, mut filter: Filter) -> Result<Analytics, StoreError> {
    let ws = super::database::workspace_path(ws)?;
    let path = ws.as_os_str().as_encoded_bytes();
    let mut store = Store::read(data)?;
    let tx = store.conn.transaction()?;
    let (dates, workspaces) = validated_selection(&tx, path, &filter)?;
    let summary = comparison(&tx, path, &filter, &dates)?;
    let DateRange { today, start, end } = dates;
    let days: Vec<Day> = tx
        .prepare(
            "WITH RECURSIVE calendar(day) AS (
            SELECT ?1 UNION ALL SELECT date(day,'+1 day') FROM calendar WHERE day < ?2
         ) SELECT day,0 FROM calendar ORDER BY day",
        )?
        .query_map(params![start, end], |r| {
            Ok(Day {
                day: r.get(0)?,
                count: 0,
                timed: 0,
                ok: 0,
                failed: 0,
                interrupted: 0,
                unknown: 0,
                total_ms: 0,
                p50_ms: 0,
                p95_ms: 0,
                spawn_cache_hits: 0,
                spawn_total: 0,
                analysis_ms: 0,
                execution_ms: 0,
                workspace_counts: BTreeMap::new(),
            })
        })?
        .collect::<Result<_, _>>()?;
    let (days, command_argument_ranking) = aggregate(&tx, path, &filter, &start, &end, days)?;
    filter.start = Some(start);
    filter.end = Some(end);
    Ok(Analytics {
        filter,
        today,
        summary,
        days,
        command_argument_ranking,
        workspaces,
    })
}

pub(crate) fn invocation_workspaces(data: &Path, ws: &Path) -> Result<Vec<Workspace>, StoreError> {
    let ws = super::database::workspace_path(ws)?;
    let store = Store::read(data)?;
    workspace_candidates(&store.conn, ws.as_os_str().as_encoded_bytes())
}

fn workspace_candidates(tx: &Connection, path: &[u8]) -> Result<Vec<Workspace>, StoreError> {
    let mut statement = tx.prepare(
        "SELECT id,canonical_path,root_relpath FROM workspace
         WHERE EXISTS (SELECT 1 FROM workspace WHERE canonical_path=:workspace)
         ORDER BY canonical_path,id",
    )?;
    let rows = statement.query_map(named_params![":workspace": path], |row| {
        let path: Vec<u8> = row.get(1)?;
        Ok(Workspace {
            id: row.get(0)?,
            root_relpath: row.get(2)?,
            path: PathBuf::from(OsString::from_vec(path))
                .to_string_lossy()
                .into_owned(),
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn matching_invocations_sql() -> String {
    format!(
        "{FILTERED_INVOCATIONS} AND {ROOT} AND {COMMAND_RESULT} AND {DATE_RANGE}
         AND (:command_arguments IS NULL OR target_pattern=:command_arguments)"
    )
}

fn comparison(
    tx: &Connection,
    path: &[u8],
    filter: &Filter,
    dates: &DateRange,
) -> Result<PeriodComparison, StoreError> {
    // Subtract inclusive calendar days before converting to local timestamps.
    let (previous_start, previous_end): (String, String) = tx.query_row(
        "SELECT date(?1,printf('%d days',julianday(?1)-julianday(?2)-1)),date(?1,'-1 day')",
        params![dates.start, dates.end],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    // Rank just the durations for the whole period. Untimed rows still
    // contribute to the result counts, but follow every timed row.
    let mut statement = tx.prepare(&format!(
        "WITH matched AS (
            SELECT exit_code, MAX(finished_at_ms - started_at_ms,0) AS ms
            {}
        ), ranked AS (
            SELECT exit_code,ms,ROW_NUMBER() OVER (ORDER BY ms NULLS LAST) AS rn,
                COUNT(ms) OVER () AS n
            FROM matched
        )
        SELECT COUNT(*) AS count, COUNT(ms) AS timed,
            COUNT(*) FILTER (WHERE exit_code=0) AS ok,
            COUNT(*) FILTER (WHERE exit_code NOT IN (0,8)) AS failed,
            COALESCE(SUM(ms),0) AS total_ms,
            COALESCE(MAX(ms) FILTER (WHERE rn=(n*50+99)/100),0) AS p50,
            COALESCE(MAX(ms) FILTER (WHERE rn=(n*95+99)/100),0) AS p95
        FROM ranked",
        matching_invocations_sql()
    ))?;
    let mut summarize = |start: &str, end: &str| -> Result<Summary, StoreError> {
        let (from, until) = bounds(tx, start, end)?;
        let row = statement.query_row(
            named_params! {
                ":workspace":path, ":start":from, ":end":until,
                ":first_day":start, ":last_day":end,
                ":cmd":filter.cmd, ":outcome":filter.outcome,
                ":command_arguments":filter.command_arguments, ":selected_workspace":filter.workspace_id,
                ":root":filter.root_relpath,
            },
            |r| Ok(Summary {
                count: r.get("count")?,
                timed: r.get("timed")?,
                ok: r.get("ok")?,
                failed: r.get("failed")?,
                total_ms: r.get("total_ms")?,
                p50_ms: r.get("p50")?,
                p95_ms: r.get("p95")?,
            }),
        )?;
        Ok(row)
    };
    Ok(PeriodComparison {
        current: summarize(&dates.start, &dates.end)?,
        previous: summarize(&previous_start, &previous_end)?,
    })
}

/// Runs the aggregate queries and merges the daily rows into the zero-filled
/// calendar. Days absent from the result keep their zero counts.
fn aggregate(
    tx: &Connection,
    path: &[u8],
    filter: &Filter,
    start: &str,
    end: &str,
    mut days: Vec<Day>,
) -> Result<(Vec<Day>, Vec<CommandArgumentDuration>), StoreError> {
    let (from, until) = bounds(tx, start, end)?;
    let mut statement = tx.prepare(&days_sql())?;
    let found = statement.query_map(
        named_params! {
            ":workspace":path, ":start":from, ":end":until,
            ":first_day":start, ":last_day":end,
            ":cmd":filter.cmd, ":outcome":filter.outcome,
            ":command_arguments":filter.command_arguments, ":selected_workspace":filter.workspace_id,
            ":root":filter.root_relpath,
        },
        |r| {
            Ok(Day {
                day: r.get(0)?,
                count: r.get(1)?,
                ok: r.get(2)?,
                failed: r.get(3)?,
                interrupted: r.get(4)?,
                unknown: r.get(5)?,
                timed: r.get(6)?,
                total_ms: r.get(7)?,
                p50_ms: r.get(8)?,
                p95_ms: r.get(9)?,
                spawn_cache_hits: r.get(10)?,
                spawn_total: r.get(11)?,
                analysis_ms: r.get(12)?,
                execution_ms: r.get(13)?,
                workspace_counts: BTreeMap::new(),
            })
        },
    )?;
    for row in found {
        let day = row?;
        let i = days
            .binary_search_by(|d| d.day.cmp(&day.day))
            .map_err(|_| super::fail(ErrorKind::Invalid))?;
        days[i] = day;
    }
    let mut statement = tx.prepare(&format!(
        "SELECT date(started_at_ms / 1000,'unixepoch','localtime') AS day,workspace_id,COUNT(*)
         {}
         GROUP BY day,workspace_id ORDER BY day,workspace_id",
        matching_invocations_sql()
    ))?;
    let rows = statement.query_map(
        named_params! {
            ":workspace":path, ":start":from, ":end":until,
            ":first_day":start, ":last_day":end,
            ":cmd":filter.cmd, ":outcome":filter.outcome,
            ":command_arguments":filter.command_arguments, ":selected_workspace":filter.workspace_id,
            ":root":filter.root_relpath,
        },
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        },
    )?;
    for row in rows {
        let (day, workspace, count) = row?;
        let i = days
            .binary_search_by(|d| d.day.cmp(&day))
            .map_err(|_| super::fail(ErrorKind::Invalid))?;
        days[i].workspace_counts.insert(workspace, count);
    }
    let command_argument_ranking: Vec<CommandArgumentDuration> = tx
        .prepare(&command_argument_ranking_sql())?
        .query_map(
            named_params! {
                ":workspace":path, ":start":from, ":end":until,
                ":first_day":start, ":last_day":end,
                ":cmd":filter.cmd, ":outcome":filter.outcome,
                ":selected_workspace":filter.workspace_id, ":root":filter.root_relpath,
            },
            |r| {
                Ok(CommandArgumentDuration {
                    command_arguments: r.get(0)?,
                    invocations: r.get(1)?,
                    total_ms: r.get(2)?,
                    p50_ms: r.get(3)?,
                    p95_ms: r.get(4)?,
                    root_relpath: r.get(5)?,
                    repository: repository_label(r.get_ref(6)?),
                })
            },
        )?
        .collect::<Result<_, _>>()?;
    Ok((days, command_argument_ranking))
}

const RANKING_LIMIT: usize = 10;

// Aggregation stays inside SQLite so the full invocation set never enters
// memory; the percentile sorts spill to SQLite-managed storage. `matched`
// is referenced twice, so MATERIALIZED keeps it a single scan. Scalar MAX
// returns NULL on a NULL argument, so `ms` is the duration clamped to zero
// for a backwards clock jump and NULL for an unfinished invocation, making
// COUNT(ms) the timed denominator. An overflowing subtraction promotes to
// REAL and still fails closed when a percentile or total is read back as
// i64. The nearest-rank index ceil(n*p/100) is (n*p+99)/100 in integers,
// and comparisons against a NULL exit code yield NULL, which FILTER skips:
// `exit_code NOT IN (0,8)` leaves only the failed residue. The command arguments
// filter narrows the periods and days. The ranking query below always
// includes all command arguments.
fn days_sql() -> String {
    format!(
        "WITH matched AS MATERIALIZED (
            SELECT date(started_at_ms / 1000,'unixepoch','localtime') AS day,exit_code,
                MAX(finished_at_ms - started_at_ms,0) AS ms,
                spawn_cache_hits,spawn_total,analysis_ms,execution_ms
            {}
        ),
        daily AS (
            SELECT day,COUNT(*) AS count,
                COUNT(*) FILTER (WHERE exit_code=0) AS ok,
                COUNT(*) FILTER (WHERE exit_code NOT IN (0,8)) AS failed,
                COUNT(*) FILTER (WHERE exit_code=8) AS interrupted,
                COUNT(*) FILTER (WHERE exit_code IS NULL) AS unknown,
                COUNT(ms) AS timed,COALESCE(SUM(ms),0) AS total_ms,
                COALESCE(SUM(spawn_cache_hits),0) AS spawn_cache_hits,
                COALESCE(SUM(spawn_total),0) AS spawn_total,
                COALESCE(CAST(ROUND(AVG(analysis_ms)) AS INTEGER),0) AS analysis_ms,
                COALESCE(CAST(ROUND(AVG(execution_ms)) AS INTEGER),0) AS execution_ms
            FROM matched GROUP BY day
        ),
        ranked AS (
            SELECT day,
                MAX(CASE WHEN rn=(n*50+99)/100 THEN ms END) AS p50,
                MAX(CASE WHEN rn=(n*95+99)/100 THEN ms END) AS p95
            FROM (
                SELECT day,ms,
                    ROW_NUMBER() OVER (PARTITION BY day ORDER BY ms) AS rn,
                    COUNT(*) OVER (PARTITION BY day) AS n
                FROM matched WHERE ms IS NOT NULL
            ) GROUP BY day
        )
        SELECT daily.day,daily.count,daily.ok,daily.failed,daily.interrupted,
            daily.unknown,daily.timed,daily.total_ms,
            COALESCE(ranked.p50,0) AS p50,COALESCE(ranked.p95,0) AS p95,
            daily.spawn_cache_hits,daily.spawn_total,daily.analysis_ms,daily.execution_ms
        FROM daily LEFT JOIN ranked USING(day)",
        matching_invocations_sql()
    )
}

// SQLite keeps Git origins (TEXT) distinct from local paths (BLOB).
fn repository_label(key: rusqlite::types::ValueRef<'_>) -> Option<String> {
    use rusqlite::types::ValueRef;
    match key {
        ValueRef::Text(bytes) => {
            let origin = String::from_utf8_lossy(bytes);
            let path = url::Url::parse(&origin)
                .map(|url| url.path().to_owned())
                .unwrap_or_else(|_| origin.rsplit(':').next().unwrap().to_owned());
            Some(path.trim_matches('/').trim_end_matches(".git").to_owned())
        }
        ValueRef::Blob(path) => Some(String::from_utf8_lossy(path).into_owned()),
        _ => None,
    }
}

// The ranking ignores :command_arguments. Untimed rows count as invocations but sort
// after all timed rows, so COUNT(ms) keeps them out of both percentiles.
fn command_argument_ranking_sql() -> String {
    format!(
        "WITH matched AS (
            SELECT target_pattern AS command_arguments,root_relpath,
                CASE WHEN :selected_workspace='*' THEN COALESCE(w.repo_url,w.canonical_path) END AS repository,
                MAX(finished_at_ms - started_at_ms,0) AS ms
            {FILTERED_INVOCATIONS} AND {ROOT} AND {COMMAND_RESULT} AND {DATE_RANGE}
                AND target_pattern<>''
        ),
        ranked AS (
            SELECT *,
                ROW_NUMBER() OVER (bucket ORDER BY ms NULLS LAST) AS rn,
                COUNT(ms) OVER bucket AS n
            FROM matched
            WINDOW bucket AS (PARTITION BY repository,command_arguments,root_relpath)
        )
        SELECT command_arguments,COUNT(*),COALESCE(SUM(ms),0) AS total_ms,
            COALESCE(MAX(CASE WHEN rn=(n*50+99)/100 THEN ms END),0),
            COALESCE(MAX(CASE WHEN rn=(n*95+99)/100 THEN ms END),0),
            root_relpath,repository
        FROM ranked GROUP BY repository,command_arguments,root_relpath
        ORDER BY total_ms DESC,command_arguments,root_relpath NULLS LAST,repository
        LIMIT {RANKING_LIMIT}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;
    use std::time::Instant;
    fn total(result: &Analytics) -> i64 {
        let count = result.days.iter().map(|day| day.count).sum::<i64>();
        assert_eq!(result.summary.current.count, count);
        count
    }

    struct Fixture {
        root: PathBuf,
        data: PathBuf,
        ws: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let fixture = Self::empty();
            fixture.register(&fixture.ws);
            fixture
        }
        fn empty() -> Self {
            let root =
                std::env::temp_dir().join(format!("zelith-analytics-{}", uuid::Uuid::new_v4()));
            let data = root.join("data");
            let ws = root.join("workspace");
            fs::create_dir_all(&ws).unwrap();
            Self { root, data, ws }
        }
        fn register(&self, ws: &Path) -> String {
            let store = Store::open(&self.data).unwrap();
            let path = ws.canonicalize().unwrap();
            let proposed = uuid::Uuid::new_v4().to_string();
            store.conn.execute("INSERT INTO workspace(id,canonical_path) VALUES(?1,?2) ON CONFLICT(canonical_path) DO NOTHING",params![proposed,path.as_os_str().as_encoded_bytes()]).unwrap();
            store
                .conn
                .query_row(
                    "SELECT id FROM workspace WHERE canonical_path=?1",
                    [path.as_os_str().as_encoded_bytes()],
                    |r| r.get(0),
                )
                .unwrap()
        }
        fn insert(&self, day: &str, cmd: &str, code: Option<i32>) -> String {
            self.insert_at(day, cmd, code, "//synthetic:target", None)
        }
        fn insert_at(
            &self,
            started: &str,
            cmd: &str,
            code: Option<i32>,
            command_arguments: &str,
            finished: Option<&str>,
        ) -> String {
            let store = Store::open(&self.data).unwrap();
            let ws_id: String = store
                .conn
                .query_row(
                    "SELECT id FROM workspace WHERE canonical_path=?1",
                    [self
                        .ws
                        .canonicalize()
                        .unwrap()
                        .as_os_str()
                        .as_encoded_bytes()],
                    |r| r.get(0),
                )
                .unwrap();
            let id = uuid::Uuid::new_v4().to_string();
            store
                .conn
                .execute(
                    "INSERT INTO invocation(id,workspace_id,cmd,target_pattern,started_at_ms,finished_at_ms,exit_code)
                VALUES(?1,?2,?3,?4,unixepoch(?5,'utc')*1000,unixepoch(?6,'utc')*1000,?7)",
                    params![id, ws_id, cmd, command_arguments, started, finished, code],
                )
                .unwrap();
            id
        }
        fn set_started_at(&self, id: &str, millis: i64) {
            Store::open(&self.data)
                .unwrap()
                .conn
                .execute(
                    "UPDATE invocation SET started_at_ms=?1 WHERE id=?2",
                    params![millis, id],
                )
                .unwrap();
        }
        fn extra(&self, name: &str) -> PathBuf {
            let ws = self.root.join(name);
            fs::create_dir(&ws).unwrap();
            self.register(&ws);
            ws
        }
        fn ws_id(&self, ws: &Path) -> String {
            Store::open(&self.data)
                .unwrap()
                .conn
                .query_row(
                    "SELECT id FROM workspace WHERE canonical_path=?1",
                    [ws.canonicalize().unwrap().as_os_str().as_encoded_bytes()],
                    |r| r.get(0),
                )
                .unwrap()
        }
        fn set_git(&self, ws: &Path, repo_url: &str, root: Option<&str>) {
            Store::open(&self.data)
                .unwrap()
                .conn
                .execute(
                    "UPDATE workspace SET repo_url=?1,root_relpath=?2 WHERE canonical_path=?3",
                    params![
                        repo_url,
                        root,
                        ws.canonicalize().unwrap().as_os_str().as_encoded_bytes()
                    ],
                )
                .unwrap();
        }
        fn insert_ms(
            &self,
            ws: &Path,
            started_ms: i64,
            finished_ms: Option<i64>,
            code: Option<i32>,
            command_arguments: &str,
        ) -> String {
            let ws_id = self.ws_id(ws);
            let store = Store::open(&self.data).unwrap();
            let id = uuid::Uuid::new_v4().to_string();
            store
                .conn
                .execute(
                    "INSERT INTO invocation(id,workspace_id,cmd,target_pattern,started_at_ms,finished_at_ms,exit_code)
                VALUES(?1,?2,'build',?3,?4,?5,?6)",
                    params![id, ws_id, command_arguments, started_ms, finished_ms, code],
                )
                .unwrap();
            id
        }
        fn noon_ms(&self) -> i64 {
            Store::open(&self.data)
                .unwrap()
                .conn
                .query_row(
                    "SELECT unixepoch('2026-03-08 12:00:00','utc')*1000",
                    [],
                    |r| r.get(0),
                )
                .unwrap()
        }

        fn filter(&self) -> Filter {
            Filter {
                start: Some("2026-03-07".into()),
                end: Some("2026-03-09".into()),
                ..Filter::default()
            }
        }
        fn query(&self, filter: Filter) -> Analytics {
            query(&self.data, &self.ws, filter).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn bes_can_save_during_analytics_without_changing_its_snapshot() {
        fn count(conn: &Connection) -> i64 {
            conn.query_row("SELECT count(*) FROM invocation", [], |r| r.get(0))
                .unwrap()
        }

        let f = crate::store::events::test_support::Fixture::new();
        drop(Store::open(&f.data).unwrap());
        let (send, receive) = std::sync::mpsc::channel();
        let save = || {
            f.complete();
            let _ = send.send(());
        };
        let saved = std::thread::scope(|scope| {
            // Drop the reader before joining the writer, even on timeout.
            let mut reader = Store::read(&f.data).unwrap();
            let tx = reader.conn.transaction().unwrap();
            assert_eq!(count(&tx), 0);
            scope.spawn(save);
            let saved = receive.recv_timeout(std::time::Duration::from_secs(10));
            assert_eq!(count(&tx), 0);
            saved
        });
        saved.expect("BES must commit before Analytics releases its snapshot");

        let filter = Filter {
            start: Some("1969-12-31".into()),
            end: Some("1970-01-02".into()),
            ..Filter::default()
        };
        assert_eq!(total(&query(&f.data, &f.ws, filter).unwrap()), 1);
    }

    #[test]
    fn counts_follow_workspace_range_command_and_outcome() {
        let f = Fixture::new();
        f.insert("2026-03-07 00:00:00", "build", Some(0));
        f.insert("2026-03-07 23:59:59", "test", Some(8));
        f.insert("2026-03-09 23:59:59", "build", Some(1));
        f.insert("2026-03-06 23:59:59", "build", Some(0));
        f.insert("2026-03-10 00:00:00", "build", Some(0));
        f.insert("2026-03-07 12:00:00", "build", None);
        let other = f.root.join("other");
        fs::create_dir(&other).unwrap();
        let other_id = f.register(&other);
        Store::open(&f.data).unwrap().conn.execute("INSERT INTO invocation(id,workspace_id,cmd,target_pattern,started_at_ms,exit_code) VALUES(?1,?2,'build','//:other',unixepoch('2026-03-07','utc')*1000,0)",params![uuid::Uuid::new_v4().to_string(),other_id]).unwrap();
        let all = f.query(f.filter());
        assert_eq!(
            all.days.iter().map(|d| d.count).collect::<Vec<_>>(),
            vec![3, 0, 1]
        );
        assert_eq!(total(&all), 4);
        assert_eq!(all.days[0].unknown, 1);
        let selected = f.query(Filter {
            cmd: Some("build".into()),
            outcome: Some("ok".into()),
            ..f.filter()
        });
        assert_eq!(total(&selected), 1);
        let interrupted = f.query(Filter {
            outcome: Some("interrupted".into()),
            ..f.filter()
        });
        assert_eq!(total(&interrupted), 1);
        let failed = f.query(Filter {
            outcome: Some("failed".into()),
            ..f.filter()
        });
        assert_eq!(total(&failed), 1);
    }

    #[test]
    fn default_cmd_is_core_and_star_includes_all_commands() {
        let f = Fixture::new();
        f.insert("2026-03-07 10:00:00", "run", Some(0));
        let pending = f.insert("2026-03-07 11:00:00", "coverage", None);
        f.insert("2026-03-07 12:00:00", "query", Some(0));
        Store::open(&f.data)
            .unwrap()
            .conn
            .execute(
                "UPDATE invocation SET target_pattern=NULL WHERE id=?1",
                [&pending],
            )
            .unwrap();

        let default = f.query(f.filter());
        assert_eq!(
            (
                default.days[0].count,
                default.days[0].ok,
                default.days[0].unknown
            ),
            (1, 1, 0)
        );
        assert_eq!(default.command_argument_ranking.len(), 1);

        let all = f.query(Filter {
            cmd: Some("*".into()),
            ..f.filter()
        });
        assert_eq!(
            (all.days[0].count, all.days[0].ok, all.days[0].unknown),
            (3, 2, 1)
        );
        assert_eq!(all.command_argument_ranking.len(), 1);

        let unknown = f.query(Filter {
            cmd: Some("*".into()),
            outcome: Some("unknown".into()),
            ..f.filter()
        });
        assert_eq!(total(&unknown), 1);
        assert!(unknown.command_argument_ranking.is_empty());
    }

    #[test]
    fn explicit_cmd_and_invalid_wildcard_are_handled() {
        let f = Fixture::new();
        f.insert("2026-03-07 10:00:00", "run", Some(0));
        f.insert("2026-03-07 11:00:00", "coverage", None);
        f.insert("2026-03-07 12:00:00", "query", Some(0));

        let counts: Vec<i64> = ["coverage", "query", "run"]
            .into_iter()
            .map(|cmd| {
                total(&f.query(Filter {
                    cmd: Some(cmd.into()),
                    ..f.filter()
                }))
            })
            .collect();
        assert_eq!(counts, [1, 1, 1]);

        assert!(
            query(
                &f.data,
                &f.ws,
                Filter {
                    cmd: Some("**".into()),
                    ..f.filter()
                }
            )
            .is_err()
        );
    }

    #[test]
    fn command_argument_filter_matches_the_complete_list() {
        let f = Fixture::new();
        f.insert_at(
            "2026-03-07 10:00:00",
            "build",
            Some(0),
            "//a/... //b/...",
            None,
        );
        let partial = f.query(Filter {
            command_arguments: Some("//a/...".into()),
            ..f.filter()
        });
        assert_eq!(total(&partial), 0);
        let whole = f.query(Filter {
            command_arguments: Some("//a/... //b/...".into()),
            ..f.filter()
        });
        assert_eq!(total(&whole), 1);
    }
    #[test]
    fn both_views_compare_all_matching_durations_across_calendar_days() {
        let f = Fixture::new();
        let record = |start, code, end| f.insert_at(start, "build", Some(code), "//a:x", Some(end));
        record("2024-02-27", 0, "2024-02-27 00:00:10");
        record("2024-02-28", 1, "2024-02-28 00:00:01");
        record("2024-02-29", 0, "2024-02-29 00:00:02");
        record("2024-03-01", 8, "2024-03-01 00:00:03");
        record("2024-03-02", 0, "2024-03-02 00:00:04");
        f.insert_at("2024-03-02", "build", None, "//a:x", None);
        f.insert_at("2024-02-28", "build", Some(1), "//other", None);

        let filter = Filter {
            start: Some("2024-03-01".into()),
            end: Some("2024-03-02".into()),
            command_arguments: Some("//a:x".into()),
            ..Filter::default()
        };
        let summary = f.query(filter.clone()).summary;
        let current = &summary.current;
        assert_eq!(
            (current.count, current.timed, current.ok, current.failed),
            (3, 2, 1, 0)
        );
        assert_eq!(
            (current.total_ms, current.p50_ms, current.p95_ms),
            (7000, 3000, 4000)
        );
        let previous = &summary.previous;
        assert_eq!(
            (previous.count, previous.total_ms, previous.failed),
            (2, 3000, 1)
        );

        assert_eq!(
            invocation_metrics(&f.data, &f.ws, &filter).unwrap(),
            summary
        );
    }

    #[test]
    fn period_percentiles_rank_only_finished_invocations() {
        let f = Fixture::new();
        let start = f.noon_ms();
        for ms in 1..=20 {
            f.insert_ms(&f.ws, start, Some(start + ms), Some(0), "//a:x");
        }
        f.insert_ms(&f.ws, start, None, Some(1), "//a:x");
        let result = f.query(Filter {
            start: Some("2026-03-01".into()),
            end: Some("2026-03-31".into()),
            ..Filter::default()
        });
        let current = &result.summary.current;
        assert_eq!((current.count, current.timed, current.failed), (21, 20, 1));
        assert_eq!(
            (current.total_ms, current.p50_ms, current.p95_ms),
            (210, 10, 19)
        );
        assert_eq!(result.summary.previous.count, 0);
    }

    #[test]
    fn daily_duration_statistics_use_only_observed_invocations() {
        let f = Fixture::new();
        f.insert_at(
            "2026-03-07 10:00:00",
            "build",
            Some(0),
            "//a:x",
            Some("2026-03-07 10:00:10"),
        );
        f.insert_at(
            "2026-03-07 11:00:00",
            "build",
            Some(0),
            "//a:x",
            Some("2026-03-07 11:00:30"),
        );
        f.insert_at(
            "2026-03-07 12:00:00",
            "test",
            Some(1),
            "//b:y",
            Some("2026-03-07 12:00:20"),
        );
        f.insert("2026-03-07 13:00:00", "build", None);

        let result = f.query(f.filter());
        let first = &result.days[0];
        assert_eq!(first.count, 4);
        assert_eq!((first.ok, first.failed, first.interrupted), (2, 1, 0));
        assert_eq!(first.unknown, 1);
        assert_eq!(first.timed, 3);
        assert_eq!(first.total_ms, 60_000);
        assert_eq!((first.p50_ms, first.p95_ms), (20_000, 30_000));
    }

    #[test]
    fn untimed_invocations_keep_outcome_counts_without_duration_statistics() {
        let f = Fixture::new();
        f.insert_at("2026-03-08 12:00:00", "build", Some(8), "//a:x", None);

        let result = f.query(f.filter());
        let second = &result.days[1];
        assert_eq!((second.count, second.interrupted), (1, 1));
        assert_eq!((second.timed, second.total_ms), (0, 0));
        assert_eq!((second.p50_ms, second.p95_ms), (0, 0));
    }

    #[test]
    fn command_argument_ranking_aggregates_invocations_across_days() {
        let f = Fixture::new();
        f.insert_at(
            "2026-03-07 10:00:00",
            "build",
            Some(0),
            "//a:x",
            Some("2026-03-07 10:00:10"),
        );
        f.insert_at(
            "2026-03-07 11:00:00",
            "build",
            Some(0),
            "//a:x",
            Some("2026-03-07 11:00:30"),
        );
        f.insert_at("2026-03-08 12:00:00", "build", Some(8), "//a:x", None);
        f.insert_at(
            "2026-03-07 12:00:00",
            "test",
            Some(1),
            "//b:y",
            Some("2026-03-07 12:00:20"),
        );

        f.insert("2026-03-07 13:00:00", "build", None);

        let result = f.query(f.filter());
        assert_eq!(result.command_argument_ranking.len(), 3);
        let first = &result.command_argument_ranking[0];
        assert_eq!(first.command_arguments, "//a:x");
        assert_eq!(first.invocations, 3);
        assert_eq!(first.total_ms, 40_000);
        assert_eq!((first.p50_ms, first.p95_ms), (10_000, 30_000));
        assert_eq!(
            result.command_argument_ranking[1].command_arguments,
            "//b:y"
        );
        assert_eq!(result.command_argument_ranking[1].invocations, 1);
    }

    #[test]
    fn command_argument_filter_narrows_daily_series_but_not_ranking() {
        let f = Fixture::new();
        f.insert_at(
            "2026-03-07 10:00:00",
            "build",
            Some(0),
            "//a:x",
            Some("2026-03-07 10:00:10"),
        );
        f.insert_at(
            "2026-03-07 11:00:00",
            "build",
            Some(0),
            "//a:x",
            Some("2026-03-07 11:00:30"),
        );
        f.insert_at("2026-03-08 12:00:00", "build", Some(8), "//a:x", None);
        f.insert_at("2026-03-07 12:00:00", "test", Some(1), "//b:y", None);

        let scoped = f.query(Filter {
            command_arguments: Some("//a:x".into()),
            ..f.filter()
        });
        assert_eq!(scoped.days[0].count, 2);
        assert_eq!(scoped.days[0].total_ms, 40_000);
        assert_eq!(scoped.days[1].count, 1);
        assert_eq!(scoped.command_argument_ranking.len(), 2);
    }

    #[test]
    fn outcome_filter_narrows_command_argument_ranking() {
        let f = Fixture::new();
        f.insert_at("2026-03-07 10:00:00", "build", Some(0), "//a:x", None);
        f.insert_at("2026-03-08 12:00:00", "build", Some(8), "//a:x", None);
        f.insert_at("2026-03-07 12:00:00", "test", Some(1), "//b:y", None);

        let failed = f.query(Filter {
            outcome: Some("failed".into()),
            ..f.filter()
        });
        assert_eq!(failed.command_argument_ranking.len(), 1);
        assert_eq!(
            failed.command_argument_ranking[0].command_arguments,
            "//b:y"
        );
    }

    #[test]
    fn oversized_command_argument_filter_is_rejected() {
        let f = Fixture::new();
        assert_eq!(
            query(
                &f.data,
                &f.ws,
                Filter {
                    command_arguments: Some("x".repeat(64 * 1024 + 1)),
                    ..f.filter()
                }
            )
            .unwrap_err()
            .kind,
            ErrorKind::Invalid
        );
    }
    #[test]
    fn command_argument_ranking_is_ordered_and_truncated() {
        let f = Fixture::new();
        for i in 0..12 {
            f.insert_at(
                "2026-03-07 12:00:00",
                "build",
                Some(0),
                &format!("//t:{i:02}"),
                Some("2026-03-07 12:00:01"),
            );
        }
        // One heavier invocation and a same-total pair to pin the label
        // tie-break.
        f.insert_at(
            "2026-03-07 12:00:00",
            "build",
            Some(0),
            "//t:heavy",
            Some("2026-03-07 12:00:05"),
        );
        f.insert_at(
            "2026-03-08 12:00:00",
            "build",
            Some(0),
            "//t:extra",
            Some("2026-03-08 12:00:01"),
        );
        let result = f.query(f.filter());
        assert_eq!(result.command_argument_ranking.len(), RANKING_LIMIT);
        assert_eq!(
            result.command_argument_ranking[0].command_arguments,
            "//t:heavy"
        );
        // Every 1s target ties; the byte order of the label breaks the tie.
        let tied: Vec<&str> = result.command_argument_ranking[1..]
            .iter()
            .map(|t| t.command_arguments.as_str())
            .collect();
        assert_eq!(
            tied,
            [
                "//t:00", "//t:01", "//t:02", "//t:03", "//t:04", "//t:05", "//t:06", "//t:07",
                "//t:08"
            ]
        );
    }
    #[test]
    fn missing_finish_and_details_do_not_affect_observed_exit_counts() {
        let f = Fixture::new();
        f.insert("2026-03-07", "build", Some(0));
        assert_eq!(total(&f.query(f.filter())), 1);
        f.insert("2026-03-07", "test", Some(0));
        assert_eq!(total(&f.query(f.filter())), 2);
    }
    #[test]
    fn default_filter_spans_thirty_days_ending_today() {
        let f = Fixture::new();
        let result = f.query(Filter::default());
        assert_eq!(result.days.len(), 30);
        assert_eq!(total(&result), 0);
        assert_eq!(result.filter.end, Some(result.today));
    }
    #[test]
    fn invocation_filters_include_workspaces_without_invocations() {
        let f = Fixture::new();
        let other = f.extra("other");
        f.set_git(&other, SHARED_URL, Some("app"));
        let choices = invocation_workspaces(&f.data, &f.ws).unwrap();
        assert_eq!(choices.len(), 2);
        assert_eq!(choices[0].id, f.ws_id(&other));
        assert_eq!(choices[0].root_relpath.as_deref(), Some("app"));
        assert_eq!(choices[1].id, f.ws_id(&f.ws));
    }

    #[test]
    fn unregistered_workspaces_have_empty_analytics() {
        let f = Fixture::new();
        let other = f.root.join("unregistered");
        fs::create_dir(&other).unwrap();
        assert!(invocation_workspaces(&f.data, &other).unwrap().is_empty());
        assert_eq!(total(&query(&f.data, &other, f.filter()).unwrap()), 0);
    }
    #[test]
    fn workspace_aliases_resolve_to_the_same_history() {
        let f = Fixture::new();
        let alias = f.root.join("alias");
        std::os::unix::fs::symlink(&f.ws, &alias).unwrap();
        f.insert("2026-03-07", "build", Some(0));
        assert_eq!(total(&query(&f.data, &alias, f.filter()).unwrap()), 1);
    }
    #[test]
    fn invalid_bound_values_are_rejected() {
        let f = Fixture::new();
        f.insert("2026-03-07", "build", Some(0));
        for filter in [
            Filter {
                start: Some("2026-02-30".into()),
                ..f.filter()
            },
            Filter {
                end: Some("2026-03-06".into()),
                ..f.filter()
            },
            Filter {
                start: Some("2024-01-01".into()),
                ..f.filter()
            },
            Filter {
                cmd: Some("build' OR 1=1 --".into()),
                ..f.filter()
            },
            Filter {
                outcome: Some("ok' OR 1=1 --".into()),
                ..f.filter()
            },
        ] {
            assert_eq!(
                invocation_metrics(&f.data, &f.ws, &filter)
                    .unwrap_err()
                    .kind,
                ErrorKind::Invalid
            );
            assert_eq!(
                query(&f.data, &f.ws, filter).unwrap_err().kind,
                ErrorKind::Invalid
            );
        }
        assert_eq!(total(&f.query(f.filter())), 1);
    }
    // Each timezone is a separate process. Changing TZ inside a multithreaded
    // Rust test process would be unsafe and contaminate unrelated tests.
    const TZ_CASE_COMPLETED: &str = "zelith timezone assertions passed";

    fn run_timezone_case(zone: &str, case: &str) {
        let test = format!("store::analytics::tests::{case}");
        let output = Command::new(std::env::current_exe().unwrap())
            .args([test.as_str(), "--exact", "--ignored", "--nocapture"])
            .env("TZ", zone)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains(TZ_CASE_COMPLETED),
            "expected one passing {case} test in {zone}: {stdout}{}",
            String::from_utf8_lossy(&output.stderr),
        );
    }

    #[test]
    fn timezone_boundaries_in_isolated_processes() {
        for zone in [
            "America/New_York",
            "Asia/Tokyo",
            "UTC",
            "Asia/Beirut",
            "America/Havana",
            "Pacific/Apia",
            "America/Goose_Bay",
        ] {
            run_timezone_case(zone, "spring_day_boundaries");
        }
        run_timezone_case("America/New_York", "autumn_day_boundaries");
        run_timezone_case("America/Havana", "autumn_day_boundaries");
        run_timezone_case("Asia/Beirut", "midnight_gap_keeps_the_new_day");
        run_timezone_case("Pacific/Apia", "skipped_calendar_day_is_empty");
        run_timezone_case(
            "America/Goose_Bay",
            "repeated_day_keeps_disjoint_occurrences",
        );
    }

    #[test]
    #[ignore = "invoked with an explicit TZ by timezone_boundaries_in_isolated_processes"]
    fn spring_day_boundaries() {
        refresh_timezone();
        let f = Fixture::new();
        let zone = std::env::var("TZ").unwrap();
        let (sql, hours) = match zone.as_str() {
            "America/New_York" | "America/Havana" => (
                "SELECT unixepoch('2026-03-08 05:00:00')*1000,unixepoch('2026-03-09 04:00:00')*1000",
                23,
            ),
            "America/Goose_Bay" => (
                "SELECT unixepoch('2026-03-08','utc')*1000,unixepoch('2026-03-09','utc')*1000",
                23,
            ),
            _ => (
                "SELECT unixepoch('2026-03-08','utc')*1000,unixepoch('2026-03-09','utc')*1000",
                24,
            ),
        };
        let (from, until): (i64, i64) = Store::open(&f.data)
            .unwrap()
            .conn
            .query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(until - from, hours * 3_600_000);

        let first = f.insert("2026-03-08 12:00:00", "build", Some(0));
        let last = f.insert("2026-03-08 23:59:59", "build", Some(0));
        let before = f.insert("2026-03-07", "build", Some(0));
        f.set_started_at(&first, from);
        // One millisecond before each exclusive boundary must stay on that day.
        f.set_started_at(&last, until - 1);
        f.set_started_at(&before, from - 1);
        f.insert("2026-03-09 00:00:00", "build", Some(0));

        let result = f.query(Filter {
            start: Some("2026-03-08".into()),
            end: Some("2026-03-08".into()),
            ..Filter::default()
        });
        assert_eq!(total(&result), 2);
        assert_eq!(result.summary.previous.count, 1);
        let empty = f.query(Filter {
            start: Some("2026-11-01".into()),
            end: Some("2026-11-01".into()),
            ..Filter::default()
        });
        assert_eq!(total(&empty), 0);
        println!("{TZ_CASE_COMPLETED}");
    }

    #[test]
    #[ignore = "invoked with an explicit TZ by timezone_boundaries_in_isolated_processes"]
    fn autumn_day_boundaries() {
        refresh_timezone();
        let f = Fixture::new();
        // Use the 2025 rollback: Havana stayed on daylight time in November 2026.
        let (from, until): (i64, i64) = Store::open(&f.data)
            .unwrap()
            .conn
            .query_row(
                "SELECT unixepoch('2025-11-02 04:00:00')*1000,unixepoch('2025-11-03 05:00:00')*1000",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(until - from, 25 * 3_600_000);
        let first = f.insert("2025-11-02 12:00:00", "build", Some(0));
        let last = f.insert("2025-11-02 12:01:00", "build", Some(0));
        f.set_started_at(&first, from);
        f.set_started_at(&last, until - 1);

        let selected = f.query(Filter {
            start: Some("2025-11-02".into()),
            end: Some("2025-11-02".into()),
            ..Filter::default()
        });
        assert_eq!(total(&selected), 2);
        println!("{TZ_CASE_COMPLETED}");
    }

    #[test]
    #[ignore = "invoked with an explicit TZ by timezone_boundaries_in_isolated_processes"]
    fn midnight_gap_keeps_the_new_day() {
        refresh_timezone();
        let f = Fixture::new();
        f.insert("2026-03-28 23:30:00", "build", Some(0));
        f.insert("2026-03-29 01:00:00", "build", Some(0));
        let result = f.query(Filter {
            start: Some("2026-03-29".into()),
            end: Some("2026-03-29".into()),
            ..Filter::default()
        });
        assert_eq!(total(&result), 1);
        println!("{TZ_CASE_COMPLETED}");
    }

    #[test]
    #[ignore = "invoked with an explicit TZ by timezone_boundaries_in_isolated_processes"]
    fn skipped_calendar_day_is_empty() {
        refresh_timezone();
        let f = Fixture::new();
        // The calendar skipped December 30, 2011 entirely.
        let skipped = f.query(Filter {
            start: Some("2011-12-30".into()),
            end: Some("2011-12-30".into()),
            ..Filter::default()
        });
        assert_eq!(total(&skipped), 0);
        println!("{TZ_CASE_COMPLETED}");
    }

    #[test]
    #[ignore = "invoked with an explicit TZ by timezone_boundaries_in_isolated_processes"]
    fn repeated_day_keeps_disjoint_occurrences() {
        refresh_timezone();
        let f = Fixture::new();
        // In 1988 the clock rolled from Oct 30 00:01 back into Oct 29.
        // Oct 30 is not a contiguous UTC interval. Both its short early
        // occurrence and its later occurrence count, but Oct 29 does not.
        let early = f.insert("1988-10-30 12:00:00", "build", Some(0));
        let previous = f.insert("1988-10-30 12:01:00", "build", Some(0));
        Store::open(&f.data)
            .unwrap()
            .conn
            .execute(
                "UPDATE invocation SET started_at_ms=unixepoch('1988-10-30 02:00:30')*1000 WHERE id=?1",
                [early],
            )
            .unwrap();
        Store::open(&f.data)
            .unwrap()
            .conn
            .execute(
                "UPDATE invocation SET started_at_ms=unixepoch('1988-10-30 03:00:00')*1000 WHERE id=?1",
                [previous],
            )
            .unwrap();
        f.insert("1988-10-30 12:02:00", "build", Some(0));
        let selected = f.query(Filter {
            start: Some("1988-10-30".into()),
            end: Some("1988-10-30".into()),
            ..Filter::default()
        });
        assert_eq!(total(&selected), 2);
        assert_eq!(selected.summary.previous.count, 1);
        println!("{TZ_CASE_COMPLETED}");
    }
    const SHARED_URL: &str = "git@example.com:org/shared.git";
    const OTHER_URL: &str = "git@example.com:org/other.git";

    fn grouped() -> Fixture {
        let f = Fixture::new();
        let second = f.extra("second");
        let third = f.extra("third");
        let other = f.extra("other-repo");
        let plain = f.extra("plain");
        f.set_git(&f.ws, SHARED_URL, Some("app"));
        f.set_git(&second, SHARED_URL, Some("app"));
        f.set_git(&third, SHARED_URL, None);
        f.set_git(&other, OTHER_URL, Some("app"));
        let start = f.noon_ms();
        f.insert_ms(&f.ws, start, Some(start + 100), Some(0), "//a:x");
        f.insert_ms(&second, start, Some(start + 200), Some(1), "//b:y");
        f.insert_ms(&third, start, Some(start + 900), Some(0), "//a:x");
        f.insert_ms(&other, start, Some(start + 5000), Some(0), "//a:x");
        f.insert_ms(&plain, start, Some(start + 7000), Some(0), "//n:x");
        f
    }

    fn assert_invalid_selection(f: &Fixture, workspace_id: String) {
        assert_eq!(
            query(
                &f.data,
                &f.ws,
                Filter {
                    workspace_id: Some(workspace_id),
                    ..f.filter()
                }
            )
            .unwrap_err()
            .kind,
            ErrorKind::Invalid
        );
    }

    #[test]
    fn workspace_choices_include_every_repository_and_unknown_origins() {
        let f = grouped();
        let result = f.query(f.filter());
        let second = f.root.join("second");
        let third = f.root.join("third");
        let other = f.root.join("other-repo");
        let plain = f.root.join("plain");
        let mut expected: Vec<(String, String)> = [&f.ws, &second, &third, &other, &plain]
            .into_iter()
            .map(|ws| {
                (
                    f.ws_id(ws),
                    ws.canonicalize().unwrap().to_string_lossy().into_owned(),
                )
            })
            .collect();
        expected.sort();
        let mut actual: Vec<(String, String)> = result
            .workspaces
            .iter()
            .map(|w| (w.id.clone(), w.path.clone()))
            .collect();
        actual.sort();
        assert_eq!(actual, expected);

        let mut all = f.filter();
        all.workspace_id = Some("*".into());
        let result = f.query(all.clone());
        assert_eq!(total(&result), 5);
        let history = (all, "all".into());
        let (rows, _) =
            crate::store::list_history(&f.data, &f.ws, &[], None, Some(&history), &[]).unwrap();
        assert_eq!(rows.len(), 5);
    }

    #[test]
    fn root_filters_daily_counts_and_rankings_within_the_repository() {
        let f = grouped();
        let filter = Filter {
            root_relpath: Some("app".into()),
            ..f.filter()
        };
        let result = f.query(filter.clone());
        assert_eq!(total(&result), 2);
        let day = result.days.iter().find(|day| day.count > 0).unwrap();
        assert_eq!(day.total_ms, 300);
        assert_eq!(day.workspace_counts.len(), 2);
        assert_eq!(
            result
                .command_argument_ranking
                .iter()
                .map(|p| p.total_ms)
                .sum::<i64>(),
            300
        );
        assert_eq!(
            result
                .workspaces
                .iter()
                .filter(|w| w.root_relpath.as_deref() == Some("app"))
                .count(),
            3
        );

        let selected = f.query(Filter {
            workspace_id: Some(f.ws_id(&f.ws)),
            ..filter.clone()
        });
        assert_eq!(total(&selected), 1);
        let unknown = f.query(Filter {
            workspace_id: Some(f.ws_id(&f.root.join("third"))),
            ..filter
        });
        assert_eq!(total(&unknown), 0);
    }

    #[test]
    fn mismatched_root_and_workspace_leave_history_and_analytics_empty() {
        let f = grouped();
        f.set_git(&f.root.join("third"), SHARED_URL, Some("tools"));
        let filter = Filter {
            root_relpath: Some("tools".into()),
            workspace_id: Some(f.ws_id(&f.root.join("second"))),
            ..f.filter()
        };
        let result = f.query(filter.clone());
        assert_eq!(total(&result), 0);
        assert!(result.command_argument_ranking.is_empty());
        assert_eq!(result.workspaces.len(), 5);

        let history = (filter, "all".into());
        let (rows, _) =
            crate::store::list_history(&f.data, &f.ws, &[], None, Some(&history), &[]).unwrap();
        assert!(rows.is_empty());
    }

    #[test]
    fn repo_url_scopes_daily_aggregates() {
        let f = grouped();
        let result = f.query(f.filter());
        assert_eq!(total(&result), 3);
        let days: Vec<_> = result.days.iter().filter(|day| day.count > 0).collect();
        assert_eq!(days.len(), 1);
        let day = days[0];
        assert_eq!(
            (
                day.count,
                day.timed,
                day.total_ms,
                day.p50_ms,
                day.p95_ms,
                day.ok,
                day.failed,
                day.interrupted,
                day.unknown
            ),
            (3, 3, 1200, 200, 900, 2, 1, 0, 0)
        );
    }

    #[test]
    fn ranking_combines_matching_roots_across_worktrees_and_separates_other_roots() {
        let f = grouped();
        let start = f.noon_ms();
        let second = f.root.join("second");
        f.insert_ms(&second, start, Some(start + 800), Some(0), "//a:x");
        f.set_git(&f.root.join("third"), SHARED_URL, Some("tools"));

        let result = f.query(f.filter());
        let command_argument_ranking = result
            .command_argument_ranking
            .iter()
            .map(|p| {
                (
                    p.command_arguments.as_str(),
                    p.root_relpath.as_deref(),
                    p.invocations,
                    p.total_ms,
                    p.p50_ms,
                    p.p95_ms,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            command_argument_ranking,
            [
                ("//a:x", Some("app"), 2, 900, 100, 800),
                ("//a:x", Some("tools"), 1, 900, 900, 900),
                ("//b:y", Some("app"), 1, 200, 200, 200),
            ]
        );

        let mut all = f.filter();
        all.workspace_id = Some("*".into());
        let result = f.query(all);
        let rows: Vec<_> = result
            .command_argument_ranking
            .iter()
            .filter(|r| r.command_arguments == "//a:x" && r.root_relpath.as_deref() == Some("app"))
            .map(|r| (r.repository.as_deref(), r.total_ms, r.p95_ms))
            .collect();
        assert_eq!(
            rows,
            [
                (Some("org/other"), 5000, 5000),
                (Some("org/shared"), 900, 800)
            ]
        );
    }

    #[test]
    fn unknown_roots_share_a_ranking_row_but_stay_separate_from_the_git_root() {
        let f = grouped();
        f.set_git(&f.ws, SHARED_URL, Some("."));
        let second = f.root.join("second");
        f.set_git(&second, SHARED_URL, None);
        let start = f.noon_ms();
        f.insert_ms(&second, start, Some(start + 300), Some(0), "//a:x");

        let result = f.query(f.filter());
        let first = &result.command_argument_ranking[0];
        assert_eq!(first.command_arguments, "//a:x");
        assert_eq!(first.root_relpath, None);
        assert_eq!((first.invocations, first.total_ms), (2, 1200));
        assert_eq!((first.p50_ms, first.p95_ms), (300, 900));
        assert_eq!(
            result.command_argument_ranking[2].root_relpath.as_deref(),
            Some(".")
        );
    }

    #[test]
    fn unknown_root_drilldown_matches_only_unknown_roots_in_analytics_and_history() {
        let f = grouped();
        let filter = Filter {
            root_relpath: Some(String::new()),
            command_arguments: Some("//a:x".into()),
            ..f.filter()
        };
        let result = f.query(filter.clone());
        assert_eq!(total(&result), 1);
        assert_eq!(result.command_argument_ranking.len(), 1);
        assert_eq!(result.command_argument_ranking[0].root_relpath, None);

        let history = (filter, "all".into());
        let (rows, _) =
            crate::store::list_history(&f.data, &f.ws, &[], None, Some(&history), &[]).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].root_relpath, None);
    }

    #[test]
    fn workspace_counts_split_daily_totals_by_workspace() {
        let f = grouped();
        let second = f.root.join("second");
        let earlier = f.noon_ms() - 86_400_000;
        f.insert_ms(&second, earlier, Some(earlier + 100), Some(0), "//b:y");

        let result = f.query(f.filter());
        let ws = f.ws_id(&f.ws);
        let second = f.ws_id(&second);
        let third = f.ws_id(&f.root.join("third"));
        for day in &result.days {
            assert_eq!(day.workspace_counts.values().sum::<i64>(), day.count);
            assert_eq!(day.workspace_counts.is_empty(), day.count == 0);
        }
        let days: Vec<_> = result.days.iter().filter(|day| day.count > 0).collect();
        assert_eq!(days.len(), 2);
        let noon = days
            .iter()
            .find(|day| day.workspace_counts.len() == 3)
            .unwrap();
        assert_eq!(
            noon.workspace_counts,
            BTreeMap::from([(ws, 1), (second.clone(), 1), (third, 1)])
        );
        let previous = days
            .iter()
            .find(|day| day.workspace_counts.len() == 1)
            .unwrap();
        assert_eq!(previous.workspace_counts, BTreeMap::from([(second, 1)]));
    }

    #[test]
    fn workspace_counts_follow_workspace_command_argument_and_result_filters() {
        let f = grouped();
        let ws = f.ws_id(&f.ws);
        let second = f.ws_id(&f.root.join("second"));
        let third = f.ws_id(&f.root.join("third"));

        let selected = f.query(Filter {
            workspace_id: Some(second.clone()),
            ..f.filter()
        });
        let day = selected.days.iter().find(|day| day.count > 0).unwrap();
        assert_eq!(day.workspace_counts, BTreeMap::from([(second.clone(), 1)]));

        let filtered = f.query(Filter {
            command_arguments: Some("//a:x".into()),
            ..f.filter()
        });
        let day = filtered.days.iter().find(|day| day.count > 0).unwrap();
        assert_eq!(day.workspace_counts, BTreeMap::from([(ws, 1), (third, 1)]));

        let failed = f.query(Filter {
            outcome: Some("failed".into()),
            ..f.filter()
        });
        let day = failed.days.iter().find(|day| day.count > 0).unwrap();
        assert_eq!(day.workspace_counts, BTreeMap::from([(second, 1)]));

        let none = f.query(Filter {
            cmd: Some("nonexistent".into()),
            ..f.filter()
        });
        assert_eq!(total(&none), 0);
        assert!(none.days.iter().all(|day| day.workspace_counts.is_empty()));
    }

    #[test]
    fn selected_workspace_limits_scope_and_rejects_unknown_ids() {
        let f = grouped();
        let id_b = f.ws_id(&f.root.join("second"));

        let selected = f.query(Filter {
            workspace_id: Some(id_b.clone()),
            ..f.filter()
        });
        assert_eq!(total(&selected), 1);
        let day = selected.days.iter().find(|day| day.count > 0).unwrap();
        assert_eq!(
            (day.count, day.timed, day.total_ms, day.p50_ms, day.p95_ms),
            (1, 1, 200, 200, 200)
        );
        assert_eq!(selected.command_argument_ranking.len(), 1);
        assert_eq!(
            selected.command_argument_ranking[0].command_arguments,
            "//b:y"
        );
        let narrow = f.query(Filter {
            cmd: Some("nonexistent".into()),
            workspace_id: Some(id_b),
            ..f.filter()
        });
        assert_eq!(narrow.workspaces.len(), 5);
        assert_eq!(total(&narrow), 0);

        let other = f.query(Filter {
            workspace_id: Some(f.ws_id(&f.root.join("other-repo"))),
            ..f.filter()
        });
        assert_eq!(total(&other), 1);
        assert_invalid_selection(&f, uuid::Uuid::new_v4().to_string());
    }

    #[test]
    fn workspaces_without_repo_url_only_scope_to_themselves() {
        let f = Fixture::new();
        let other = f.extra("other-plain");

        let start = f.noon_ms();
        f.insert_ms(&f.ws, start, Some(start + 100), Some(0), "//a:x");
        f.insert_ms(&other, start, Some(start + 900), Some(0), "//a:x");

        let result = f.query(f.filter());
        assert_eq!(result.workspaces.len(), 2);
        assert_eq!(total(&result), 1);

        let from_other = query(&f.data, &other, f.filter()).unwrap();
        assert_eq!(from_other.workspaces.len(), 2);
        assert_eq!(total(&from_other), 1);
        let day = from_other.days.iter().find(|day| day.count > 0).unwrap();
        assert_eq!(day.total_ms, 900);

        let mut all = f.filter();
        all.workspace_id = Some("*".into());
        assert_eq!(f.query(all).command_argument_ranking.len(), 2);
    }

    #[test]
    fn refresh_workspace_groups_existing_history_without_new_invocations() {
        let f = Fixture::new();
        let other = f.extra("other");
        let start = f.noon_ms();
        f.insert_ms(&f.ws, start, Some(start + 100), Some(0), "//a:x");
        f.insert_ms(&other, start, Some(start + 200), Some(0), "//b:y");
        assert_eq!(total(&f.query(f.filter())), 1);

        crate::workspace::test_support::repo(&f.ws, SHARED_URL);
        crate::workspace::test_support::repo(&other, SHARED_URL);
        crate::workspace_registration(&f.ws, Default::default(), Some(&f.data));
        crate::workspace_registration(&other, Default::default(), Some(&f.data));

        let result = f.query(f.filter());
        assert_eq!(total(&result), 2);
        assert_eq!(result.workspaces.len(), 2);
        let day = result.days.iter().find(|day| day.count > 0).unwrap();
        assert_eq!((day.count, day.timed, day.total_ms), (2, 2, 300));
    }

    #[test]
    #[ignore = "manual synthetic 5,000-record measurement; run with --ignored --nocapture"]
    fn measure_5000_records() {
        let f = Fixture::new();
        let other = f.root.join("other");
        fs::create_dir(&other).unwrap();
        f.register(&other);
        let mut store = Store::open(&f.data).unwrap();
        let ids = [
            store
                .conn
                .query_row(
                    "SELECT id FROM workspace WHERE canonical_path=?1",
                    [f.ws.canonicalize().unwrap().as_os_str().as_encoded_bytes()],
                    |r| r.get::<_, String>(0),
                )
                .unwrap(),
            store
                .conn
                .query_row(
                    "SELECT id FROM workspace WHERE canonical_path=?1",
                    [other.canonicalize().unwrap().as_os_str().as_encoded_bytes()],
                    |r| r.get::<_, String>(0),
                )
                .unwrap(),
        ];
        let tx = store.conn.transaction().unwrap();
        for i in 0..5000 {
            tx.execute("INSERT INTO invocation(id,workspace_id,cmd,target_pattern,started_at_ms,exit_code) VALUES(?1,?2,?3,'//synthetic:target',unixepoch('2026-03-01',?4,'utc')*1000,?5)",
                params![uuid::Uuid::new_v4().to_string(),ids[i%2],["build","build","test","test"][i%4],format!("+{} days",i%30),[0,1,8][i%3]]).unwrap();
        }
        tx.commit().unwrap();
        drop(store);
        let filter = Filter {
            start: Some("2026-03-01".into()),
            end: Some("2026-03-30".into()),
            ..Filter::default()
        };
        for i in 0..10 {
            let at = Instant::now();
            let result = f.query(filter.clone());
            assert_eq!(total(&result), 2500);
            let bytes = serde_json::to_vec(&result).unwrap().len();
            eprintln!("initial[{i}]={:?}, bytes={bytes}", at.elapsed());
            let at = Instant::now();
            let result = f.query(Filter {
                cmd: Some("test".into()),
                outcome: Some("failed".into()),
                ..filter.clone()
            });
            assert_eq!(total(&result), 416);
            eprintln!(
                "refilter[{i}]={:?}, days={}",
                at.elapsed(),
                result.days.len()
            );
        }
    }

    #[test]
    fn daily_aggregates_include_cache_and_phase_metrics() {
        let f = Fixture::new();
        let fast = f.insert_at(
            "2026-03-10 10:00:00",
            "build",
            Some(0),
            "//app:fast",
            Some("2026-03-10 10:00:02"),
        );
        let slow = f.insert_at(
            "2026-03-10 11:00:00",
            "test",
            Some(1),
            "//app:slow",
            Some("2026-03-10 11:00:15"),
        );
        let analysis_only = f.insert_at(
            "2026-03-10 12:00:00",
            "build",
            Some(1),
            "//app:broken",
            Some("2026-03-10 12:00:01"),
        );
        let store = Store::open(&f.data).unwrap();
        for (id, ch, at, an, ex) in [
            (&fast, Some(90), Some(100), Some(300), Some(1200)),
            (&slow, Some(10), Some(50), Some(4000), Some(10000)),
            (&analysis_only, None, None, Some(500), None),
        ] {
            store.conn.execute(
                "UPDATE invocation SET spawn_cache_hits=?1,spawn_total=?2,analysis_ms=?3,execution_ms=?4 WHERE id=?5",
                params![ch, at, an, ex, id],
            ).unwrap();
        }
        drop(store);
        let day = &f
            .query(Filter {
                start: Some("2026-03-10".into()),
                end: Some("2026-03-10".into()),
                ..Filter::default()
            })
            .days[0];
        assert_eq!((day.spawn_cache_hits, day.spawn_total), (100, 150));
        // avg analysis = (300 + 4000 + 500) / 3 = 1600; avg execution = (1200 + 10000) / 2 = 5600
        assert_eq!((day.analysis_ms, day.execution_ms), (1600, 5600));
    }
}

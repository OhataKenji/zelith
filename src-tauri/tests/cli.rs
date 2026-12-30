//! Exercise saved invocation navigation through the installed CLI entry point.
use prost::Message as _;
use rusqlite::{Connection, params};
use serde_json::Value;
use std::fs::{DirBuilder, File, OpenOptions};
use std::io::Write as _;
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _};
use std::path::Path;
use std::process::{Command, Output};
use tempfile::TempDir;
use zelith_lib::build_event_protocol::{BuildEvent, Progress, build_event::Payload};

const WORKSPACE: &str = "204dd5a3-c3fe-4652-8a57-a40d3fca0ef8";
const INVOCATION: &str = "fd147ccb-56b6-4196-8d6b-05465ef0c31c";
const DAY: &str = "2024-10-04";
const LOG: &str = "synthetic failed test\n";

#[test]
fn saved_invocation_links_round_trip_across_cli_processes() {
    let fixture = Fixture::new();
    let workspaces = fixture.json(&["workspaces", "list"]);
    let workspace = workspaces["workspaces"][0]["id"].as_str().unwrap();
    assert_eq!(workspace, WORKSPACE);
    let analytics = fixture.json(&[
        "analytics",
        "view",
        "--workspace",
        workspace,
        "--start",
        DAY,
        "--end",
        DAY,
        "--command",
        "test",
        "--result",
        "failed",
    ]);
    assert_eq!(analytics["days"][0]["count"], 1);
    let day = analytics["days"][0]["invocationsUri"].as_str().unwrap();

    let history = fixture.json(&["invocations", "list", day]);
    let rows = history["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["record"]["id"], INVOCATION);
    let invocation = rows[0]["uri"].as_str().unwrap();

    let logs = fixture.json(&["invocations", "view", invocation, "--tab", "logs"]);
    assert_eq!(logs["log"]["status"], "ok");
    assert_eq!(logs["log"]["data"], LOG);
    let raw = fixture.success(&["invocations", "raw", invocation, "bep"]);
    assert_eq!(raw.stdout, fixture.bep);
}

#[test]
fn direct_id_links_reveal_the_day_and_allow_tab_changes() {
    let fixture = Fixture::new();
    let logs = fixture.json(&[
        "invocations",
        "view",
        INVOCATION,
        "--workspace",
        WORKSPACE,
        "--tab",
        "logs",
    ]);
    let uri = logs["uri"].as_str().unwrap();
    assert!(uri.contains(&format!("start={DAY}&end={DAY}")));
    let details = fixture.json(&["invocations", "view", uri, "--tab", "details"]);
    assert_eq!(details["record"]["id"], INVOCATION);
    assert_eq!(details["record"]["exitCode"], 1);
}

#[test]
fn uri_and_workspace_are_mutually_exclusive() {
    let fixture = Fixture::new();
    let uri = format!("zelith://local/workspaces/{WORKSPACE}/invocations");
    let duplicate = fixture.run(&["invocations", "list", &uri, "--workspace", WORKSPACE]);
    assert!(!duplicate.status.success());
    assert!(duplicate.stdout.is_empty());
    assert!(!duplicate.stderr.is_empty());
}

#[test]
fn invalid_arguments_fail_without_creating_storage() {
    let home = tempfile::tempdir().unwrap();
    let output = run(home.path(), &["invocations", "view", "invalid-id"]);
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(!output.stderr.is_empty());
    assert_eq!(home.path().read_dir().unwrap().count(), 0);
}

struct Fixture {
    home: TempDir,
    bep: Vec<u8>,
}

impl Fixture {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let data = if cfg!(target_os = "macos") {
            home.path().join("Library/Application Support")
        } else {
            home.path().join("share")
        }
        .join("io.github.ohatakenji.zelith");
        let attempt = data.join("invocations").join(INVOCATION).join("attempt/1");
        DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(&attempt)
            .unwrap();
        let database = data.join("zelith.db");
        drop(private_file(&database));
        let conn = Connection::open(database).unwrap();
        conn.execute_batch(include_str!("../src/store/migrations/baselines/005.sql"))
            .unwrap();
        conn.execute_batch("PRAGMA user_version=5; PRAGMA journal_mode=WAL;")
            .unwrap();
        conn.execute(
            "INSERT INTO workspace(id,canonical_path) VALUES (?1,?2)",
            params![
                WORKSPACE,
                home.path().join("workspace").as_os_str().as_encoded_bytes()
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO invocation(id,workspace_id,cmd,target_pattern,started_at_ms,
                                    finished_at_ms,exit_code,attempt,received_complete)
             VALUES (?1,?2,'test','//:example',1728043200000,1728043201000,1,1,1)",
            params![INVOCATION, WORKSPACE],
        )
        .unwrap();
        drop(conn);

        let event = BuildEvent {
            payload: Some(Payload::Progress(Progress {
                stdout: LOG.into(),
                stderr: String::new(),
            })),
            ..Default::default()
        };
        let bep = zstd::encode_all(event.encode_length_delimited_to_vec().as_slice(), 0).unwrap();
        private_file(&attempt.join("bep.binpb.zst"))
            .write_all(&bep)
            .unwrap();
        Self { home, bep }
    }

    fn run(&self, args: &[&str]) -> Output {
        run(self.home.path(), args)
    }

    fn success(&self, args: &[&str]) -> Output {
        let output = self.run(args);
        assert!(
            output.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        output
    }

    fn json(&self, args: &[&str]) -> Value {
        serde_json::from_slice(&self.success(args).stdout).unwrap()
    }
}

fn run(home: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_zelith"))
        .env("HOME", home)
        .env("XDG_DATA_HOME", home.join("share"))
        .env("TZ", "UTC")
        .current_dir(home)
        .args(args)
        .output()
        .unwrap()
}

fn private_file(path: &Path) -> File {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .unwrap()
}

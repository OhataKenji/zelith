//! Bzlmod `bazel mod` views: the resolved graph, extension repositories and
//! MVS explanations. Commands run bounded; `MODULE.bazel` must already exist so
//! Bazel never creates one, and `--lockfile_mode=off` keeps
//! `MODULE.bazel.lock` untouched.

use crate::bazel_output;
use crate::state::Core;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// Module resolution and extension evaluation can fetch dependencies on a
/// cold cache. Keep a deadline that allows large workspaces to finish.
const OPERATION_TIMEOUT: Duration = Duration::from_secs(180);
const JSON_STDOUT_CAP: usize = 16 * 1024 * 1024;
const EXPLAIN_STDOUT_CAP: usize = 2 * 1024 * 1024;
const EXPLAIN_TRUNCATION_NOTE: &str = "\n\n… (output truncated at 2 MiB)";
const MAX_GRAPH_DEPTH: usize = 60;
const MAX_MODULES: usize = 2000;
const MAX_EDGES: usize = 20_000;
const MAX_KEY_LEN: usize = 256;

const GRAPH_ARGS: &[&str] = &[
    "mod",
    "graph",
    "--color=no",
    "--noshow_timestamps",
    "--lockfile_mode=off",
    "--output=json",
    "--depth=2147483647",
    "--from=<root>",
    "--noinclude_unused",
    "--extension_info=all",
];

/// Bazel uses snake_case within each entry of `extensionUsages`.
#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct ExtensionUsage {
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_repos: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unused_repos: Option<Vec<String>>,
}

/// Only expose naming and rule metadata from the Repository proto. Rule
/// attributes may include credentials and must stay out of the IPC response.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleRepo {
    pub canonical_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub apparent_name: Option<String>,
    #[serde(default)]
    pub original_name: String,
    pub repo_rule_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo_rule_bzl_label: Option<String>,
}

/// The fields rendered from bazel mod graph, in Bazel's tree order.
#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleNode {
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub unexpanded: bool,
    #[serde(default)]
    pub dependencies: Vec<ModuleNode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cycles: Vec<ModuleNode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extension_usages: Vec<ExtensionUsage>,
}

#[derive(Debug, Serialize)]
pub struct ModulesSnapshot {
    pub root: ModuleNode,
    pub warning: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ModuleExplanation {
    pub text: String,
    pub warning: Option<String>,
}

/// Fail-fast guard owning one workspace's `bazel mod` operations: the
/// registered path, configured binary, and busy mark are taken under a single
/// state lock. Shutdown cancellation and join are handled by
/// `bazel_output::run_bazel_bounded`. There is no wait queue.
pub struct ModulesOperation {
    core: Arc<Core>,
    bazel: PathBuf,
    workspace: PathBuf,
}

impl ModulesOperation {
    /// Errors when the app is shutting down, `workspace` is not registered,
    /// no bazel is configured, or another modules operation is already
    /// running for it.
    pub fn acquire(core: &Arc<Core>, workspace: &str) -> Result<Self, String> {
        let mut st = core.state.lock().expect("application state lock poisoned");
        if st.shutting_down.load(Ordering::Relaxed) {
            return Err("application is shutting down".to_string());
        }
        let workspace_path = st.workspace_path(workspace)?;
        let bazel = st.bazel.clone().ok_or_else(|| "no bazel".to_string())?;
        if !st.modules_running.insert(workspace_path.clone()) {
            return Err("a modules operation is already running for this workspace".to_string());
        }
        Ok(Self {
            core: core.clone(),
            bazel,
            workspace: workspace_path,
        })
    }

    /// The resolved module graph.
    pub fn snapshot(&self) -> Result<ModulesSnapshot, String> {
        let out = self
            .run(GRAPH_ARGS, JSON_STDOUT_CAP)
            .and_then(allow_partial)?;
        if out.stdout_truncated {
            return Err("bazel mod graph output exceeded 16 MiB".into());
        }
        let mut snapshot = parse_mod_graph(&out.stdout)?;
        snapshot.warning = out.failure();
        Ok(snapshot)
    }

    /// Repositories visible to this module, including their local aliases.
    pub fn repos(&self, module_key: &str) -> Result<Vec<ModuleRepo>, String> {
        if module_key != "<root>" {
            validate_module_key(module_key)?;
        }
        let args = [
            "mod",
            "show_repo",
            "--color=no",
            "--noshow_timestamps",
            "--lockfile_mode=off",
            "--all_visible_repos",
            &format!("--base_module={module_key}"),
            "--output=streamed_jsonproto",
        ];
        let out = self.run(&args, JSON_STDOUT_CAP)?.require_success()?;
        if out.stdout_truncated {
            return Err("bazel mod show_repo output exceeded 16 MiB".into());
        }
        parse_repos(&out.stdout)
    }

    /// `bazel mod explain --verbose` output for one module key.
    pub fn explain(&self, module_key: &str) -> Result<ModuleExplanation, String> {
        validate_module_key(module_key)?;
        // `explain` defaults to a shallow view that hides transitive modules;
        // the depth flag matches `mod graph` so leaves and MVS causes appear.
        let args = [
            "mod",
            "explain",
            "--color=no",
            "--noshow_timestamps",
            "--lockfile_mode=off",
            "--output=text",
            "--from=<root>",
            "--verbose",
            "--noinclude_unused",
            "--depth=2147483647",
            "--",
            module_key,
        ];
        let out = self
            .run(&args, EXPLAIN_STDOUT_CAP)
            .and_then(allow_partial)?;
        Ok(ModuleExplanation {
            text: explain_output(&out.stdout, out.stdout_truncated),
            warning: out.failure(),
        })
    }

    /// One bounded Bazel call. `MODULE.bazel` is re-checked before every
    /// spawn so Bazel can never recreate it.
    fn run(&self, args: &[&str], cap: usize) -> Result<bazel_output::BoundedOutput, String> {
        require_module_bazel(&self.workspace)?;
        bazel_output::run_bazel_bounded(
            &self.core,
            &self.bazel,
            &self.workspace,
            args,
            Instant::now() + OPERATION_TIMEOUT,
            cap,
        )
    }
}

// Graph and explain can display partial results alongside a warning.
fn allow_partial(out: bazel_output::BoundedOutput) -> Result<bazel_output::BoundedOutput, String> {
    let partial = out.status.code() == Some(2)
        && out.stderr().lines().any(|line| {
            line.starts_with("ERROR: Results may be incomplete as ")
                && (line.ends_with(" extension failed.") || line.ends_with(" extensions failed."))
        })
        && !String::from_utf8_lossy(&out.stdout).trim().is_empty();
    if partial {
        Ok(out)
    } else {
        out.require_success()
    }
}

fn parse_repos(stdout: &[u8]) -> Result<Vec<ModuleRepo>, String> {
    let mut repos = Vec::new();
    for row in serde_json::Deserializer::from_slice(stdout).into_iter::<ModuleRepo>() {
        let repo = row.map_err(|e| {
            format!(
                "invalid bazel mod show_repo JSON at line {}, column {}",
                e.line(),
                e.column()
            )
        })?;
        // Only extension-generated repositories carry originalName.
        if !repo.original_name.is_empty() {
            repos.push(repo);
        }
    }
    Ok(repos)
}

impl Drop for ModulesOperation {
    fn drop(&mut self) {
        let mut st = self
            .core
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        st.modules_running.remove(&self.workspace);
    }
}

/// Bazel creates an empty `MODULE.bazel` when a `mod` command runs without
/// one; refuse to launch so workspaces stay untouched.
fn require_module_bazel(ws: &Path) -> Result<(), String> {
    if ws.join("MODULE.bazel").is_file() {
        Ok(())
    } else {
        Err("MODULE.bazel not found in workspace".to_string())
    }
}

/// `mod explain` output as plain text. A capped stream can end mid-codepoint;
/// only complete UTF-8 is kept and the truncation is announced.
fn explain_output(stdout: &[u8], truncated: bool) -> String {
    if !truncated {
        return String::from_utf8_lossy(stdout).into_owned();
    }
    // An incomplete trailing sequence reports `valid_up_to`; other invalid
    // bytes keep the full length so lossy decoding handles them.
    let end = match std::str::from_utf8(stdout) {
        Ok(_) => stdout.len(),
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        Err(_) => stdout.len(),
    };
    let mut text = String::from_utf8_lossy(&stdout[..end]).into_owned();
    text.push_str(EXPLAIN_TRUNCATION_NOTE);
    text
}

fn parse_mod_graph(stdout: &[u8]) -> Result<ModulesSnapshot, String> {
    let root: ModuleNode =
        serde_json::from_slice(stdout).map_err(|e| format!("invalid bazel mod graph JSON: {e}"))?;
    let mut keys = BTreeSet::new();
    let mut edges = 0;
    let mut pending = vec![(&root, 0)];
    while let Some((node, depth)) = pending.pop() {
        if depth > MAX_GRAPH_DEPTH {
            return Err(format!("bazel mod graph exceeds depth {MAX_GRAPH_DEPTH}"));
        }
        if node.key.len() > MAX_KEY_LEN {
            return Err(format!("bazel mod graph key exceeds {MAX_KEY_LEN} bytes"));
        }
        keys.insert(&node.key);
        if keys.len() > MAX_MODULES + 1 {
            return Err(format!("bazel mod graph exceeds {MAX_MODULES} modules"));
        }
        edges += node.dependencies.len() + node.cycles.len();
        if edges > MAX_EDGES {
            return Err(format!("bazel mod graph exceeds {MAX_EDGES} edges"));
        }
        for child in node.dependencies.iter().chain(&node.cycles) {
            pending.push((child, depth + 1));
        }
    }
    Ok(ModulesSnapshot {
        root,
        warning: None,
    })
}

/// Module keys travel in a single argv element to `mod explain` or `show_repo`.
fn validate_module_key(module_key: &str) -> Result<(), String> {
    let valid = !module_key.is_empty()
        && module_key.len() <= MAX_KEY_LEN
        && !module_key.starts_with('-')
        && module_key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '@' | '~' | '-'));
    if valid {
        Ok(())
    } else {
        Err("invalid module key".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::test_support::{TempDir, fake_bazel};

    /// Real `bazel mod graph --output=json` captured with `--noinclude_unused`
    /// from the Bzlmod diamond fixture: `mod_a@_`/`mod_b@_` local overrides
    /// share `mod_c@3.0.0` and the MVS winner `mod_e@2.0.0`.
    const GRAPH_JSON: &[u8] = include_bytes!("../tests/fixtures/modules-graph.json");

    /// The committed real-Bazel capture, parsed fresh per test.
    fn fixture() -> ModulesSnapshot {
        parse_mod_graph(GRAPH_JSON).unwrap()
    }

    /// Core with `ws` registered and `bazel` configured — the single state
    /// owner every acquired-operation test builds on.
    fn core_with(ws: &Path, bazel: &Path) -> Arc<Core> {
        let core = Arc::new(Core::new());
        let mut st = core.state.lock().unwrap();
        st.workspaces.insert(ws.to_path_buf(), Default::default());
        st.bazel = Some(bazel.to_path_buf());
        drop(st);
        core
    }

    #[test]
    fn graph_keeps_the_root_module() {
        let root = fixture().root;
        assert_eq!(root.key, "<root>");
        assert_eq!(root.name, "zelith_bzlmod_fixture");
        assert_eq!(root.version, "0.0.1");
    }

    #[test]
    fn shared_dependencies_keep_their_unexpanded_references() {
        let root = fixture().root;
        let [a, b] = root.dependencies.as_slice() else {
            panic!("expected two dependencies")
        };
        assert_eq!(a.key, "mod_a@_");
        assert_eq!(b.key, "mod_b@_");
        assert_eq!(a.dependencies[0].key, "mod_c@3.0.0");
        assert_eq!(a.dependencies[1].key, "mod_e@2.0.0");
        assert!(!a.dependencies[0].unexpanded);
        assert!(b.dependencies[0].unexpanded);
    }

    #[test]
    fn graph_preserves_dependency_order_and_keeps_cycles_separate() {
        let root = parse_mod_graph(
            br#"{"key":"<root>","dependencies":[
            {"key":"z@1","cycles":[{"key":"<root>"}]},
            {"key":"a@_","version":"_"}
        ]}"#,
        )
        .unwrap()
        .root;
        assert_eq!(root.dependencies[0].key, "z@1");
        assert!(root.dependencies[0].dependencies.is_empty());
        assert_eq!(root.dependencies[0].cycles[0].key, "<root>");
        assert_eq!(root.dependencies[1].version, "_");
    }

    #[test]
    fn graph_keeps_bazel_extension_fields_per_module_across_stubs() {
        let graph = serde_json::json!({
            "key": "<root>",
            "extensionUsages": [{
                "key": "@@build_tools+//:extensions.bzl%tools",
                "unexpanded": true, "used_repos": ["jq_linux_arm64"]
            }],
            "dependencies": [
                {"key": "build_tools@_", "extensionUsages": [{
                    "key": "@@build_tools+//:extensions.bzl%tools",
                    "unexpanded": false, "used_repos": ["jq_linux_amd64"],
                    "unused_repos": ["jq_linux_s390x"]
                }]},
                {"key": "other@1", "dependencies": [
                    {"key": "build_tools@_", "unexpanded": true, "extensionUsages": [
                        {"key": "@@build_tools+//:extensions.bzl%tools"}
                    ]}
                ]}
            ]
        });
        let snapshot = parse_mod_graph(&serde_json::to_vec(&graph).unwrap()).unwrap();
        let json = serde_json::to_value(snapshot).unwrap();
        let root_usage = &json["root"]["extensionUsages"][0];
        assert_eq!(root_usage["key"], "@@build_tools+//:extensions.bzl%tools");
        assert_eq!(root_usage["used_repos"][0], "jq_linux_arm64");
        let usage = &json["root"]["dependencies"][0]["extensionUsages"][0];
        assert_eq!(usage["used_repos"][0], "jq_linux_amd64");
        assert_eq!(usage["unused_repos"][0], "jq_linux_s390x");
        assert!(
            json["root"]["dependencies"][1]
                .get("extensionUsages")
                .is_none()
        );
    }

    #[test]
    fn repos_only_return_extension_names_and_rule_metadata() {
        let rows = br#"{"canonicalName":"build_tools+","repoRuleName":"local_repository"}
            {"canonicalName":"build_tools++tools+jq_linux_arm64","repoRuleName":"http_file",
             "repoRuleBzlLabel":"@@bazel_tools//tools/build_defs/repo:http.bzl",
             "apparentName":"@jq","originalName":"jq_linux_arm64","attribute":[{"name":"url"}]}"#;
        let json = serde_json::to_value(parse_repos(rows).unwrap()).unwrap();
        assert_eq!(
            json,
            serde_json::json!([{
                "canonicalName":"build_tools++tools+jq_linux_arm64",
                "repoRuleName":"http_file",
                "repoRuleBzlLabel":"@@bazel_tools//tools/build_defs/repo:http.bzl",
                "apparentName":"@jq", "originalName":"jq_linux_arm64"
            }])
        );
    }

    #[test]
    fn repos_reject_an_invalid_stream_without_echoing_data() {
        let rows = br#"{"canonicalName":"x","repoRuleName":"rule","originalName":"x"}
            "private data""#;
        let err = parse_repos(rows).unwrap_err();
        assert!(err.contains("line 2"), "{err}");
        assert!(!err.contains("private data"));
    }

    #[test]
    fn parse_mod_graph_rejects_invalid_json() {
        for input in [b"".as_slice(), b"not json", b"{", b"{\"dependencies\":[]}"] {
            assert!(parse_mod_graph(input).is_err(), "{input:?}");
        }
    }

    #[test]
    fn parse_mod_graph_rejects_oversized_keys() {
        let key = format!("k{}@1", "x".repeat(MAX_KEY_LEN));
        let json = format!(
            "{{\"key\":\"<root>\",\"dependencies\":[{{\"key\":\"{key}\",\"dependencies\":[]}}]}}"
        );
        assert!(parse_mod_graph(json.as_bytes()).is_err());
        // The root key is guarded too.
        let json = format!("{{\"key\":\"{key}\",\"dependencies\":[]}}");
        assert!(parse_mod_graph(json.as_bytes()).is_err());
    }

    fn deep_graph(levels: usize) -> String {
        let mut json = String::from("{\"key\":\"<root>\",\"dependencies\":[");
        for i in (1..=levels).rev() {
            json.push_str(&format!("{{\"key\":\"n{i}@1\",\"dependencies\":["));
        }
        json.push_str("{\"key\":\"leaf@1\",\"dependencies\":[]}");
        for _ in 0..=levels {
            json.push_str("]}");
        }
        json
    }

    #[test]
    fn parse_mod_graph_enforces_depth_node_and_edge_caps() {
        // leaf sits at depth `levels + 1`; 59 stays inside the cap of 60.
        assert!(parse_mod_graph(deep_graph(59).as_bytes()).is_ok());
        assert!(parse_mod_graph(deep_graph(60).as_bytes()).is_err());

        let children: Vec<serde_json::Value> = (0..=MAX_MODULES)
            .map(|i| serde_json::json!({"key": format!("m{i}@1"), "dependencies": []}))
            .collect();
        let json = serde_json::json!({"key": "<root>", "dependencies": children});
        assert!(parse_mod_graph(&serde_json::to_vec(&json).unwrap()).is_err());

        // 100 parents x 200 shared stubs = 20 100 recorded edges.
        let stubs: Vec<serde_json::Value> = (0..200)
            .map(|i| serde_json::json!({"key": format!("s{i}@1"), "unexpanded": true}))
            .collect();
        let parents: Vec<serde_json::Value> = (0..100)
            .map(|i| serde_json::json!({"key": format!("p{i}@1"), "dependencies": stubs}))
            .collect();
        let json = serde_json::json!({"key": "<root>", "dependencies": parents});
        assert!(parse_mod_graph(&serde_json::to_vec(&json).unwrap()).is_err());
    }

    #[test]
    fn explain_output_marks_truncation_at_a_utf8_boundary() {
        assert_eq!(explain_output(b"plain text", false), "plain text");
        // The capped stream ends with the first two bytes of '€' (3 bytes).
        let mut bytes = vec![b'a'; EXPLAIN_STDOUT_CAP - 2];
        bytes.extend_from_slice(&[0xE2, 0x82]);
        let text = explain_output(&bytes, true);
        assert!(text.ends_with(EXPLAIN_TRUNCATION_NOTE));
        let kept = text.strip_suffix(EXPLAIN_TRUNCATION_NOTE).unwrap();
        assert!(kept.chars().all(|c| c == 'a'), "split UTF-8 leaked");
        assert_eq!(kept.len(), EXPLAIN_STDOUT_CAP - 2);
    }

    #[test]
    fn validate_module_key_accepts_real_keys() {
        let longest = "x".repeat(256);
        for key in [
            "rules_cc@0.0.17",
            "name@_",
            "a.b+c~d-e_f@g",
            longest.as_str(),
        ] {
            assert!(validate_module_key(key).is_ok(), "{key}");
        }
    }

    #[test]
    fn validate_module_key_rejects_unsafe_keys() {
        let longest = "x".repeat(257);
        for key in [
            "",
            "-flag",
            "has space",
            "has\nnewline",
            "has/slash",
            "has:colon",
            "unicodé",
            longest.as_str(),
        ] {
            assert!(validate_module_key(key).is_err(), "{key:?}");
        }
    }

    /// Poll until `path` exists or `within` elapses; fails the test
    /// otherwise. Used to prove a fake bazel subprocess is genuinely running.
    fn wait_for_file(path: &Path, within: Duration) {
        let give_up = Instant::now() + within;
        while !path.exists() {
            assert!(
                Instant::now() < give_up,
                "{} never appeared",
                path.display()
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    mod process {
        use super::*;
        use std::fs;
        use std::time::Duration;

        /// An acquired operation with `dir` itself as the workspace: an
        /// empty `MODULE.bazel` exists and `bazel` is the fake script, whose
        /// cwd is the workspace so relative paths land beside it.
        fn operation(dir: &TempDir, script: &str) -> ModulesOperation {
            fs::write(dir.path().join("MODULE.bazel"), "").unwrap();
            let bazel = fake_bazel(dir.path(), "bazel", script);
            ModulesOperation::acquire(&core_with(dir.path(), &bazel), dir.path().to_str().unwrap())
                .unwrap()
        }

        #[test]
        fn snapshot_runs_only_mod_graph() {
            let dir = TempDir::new();
            fs::write(dir.path().join("graph.json"), GRAPH_JSON).unwrap();
            let op = operation(
                &dir,
                "#!/bin/sh\necho \"$2\" >> calls\ncase \" $* \" in *' --extension_info=all '*) cat graph.json ;; esac\n",
            );
            let snapshot = op.snapshot().unwrap();
            assert_eq!(snapshot.root.key, "<root>");
            assert_eq!(snapshot.root.dependencies.len(), 2);
            assert_eq!(
                fs::read_to_string(dir.path().join("calls")).unwrap(),
                "graph\n"
            );
        }

        #[test]
        fn repos_scope_the_stream_to_the_requested_module() {
            let dir = TempDir::new();
            let op = operation(&dir, "#!/bin/sh\nprintf '%s\\n' \"$@\" >> args\n");
            assert!(op.repos("<root> --bad").is_err());
            assert!(!dir.path().join("args").exists());
            assert!(op.repos("<root>").unwrap().is_empty());
            assert!(op.repos("build_tools@_").unwrap().is_empty());
            let args = fs::read_to_string(dir.path().join("args")).unwrap();
            let lines: Vec<_> = args.lines().collect();
            assert_eq!(lines[..2], ["mod", "show_repo"]);
            let expected = [
                "--all_visible_repos",
                "--output=streamed_jsonproto",
                "--lockfile_mode=off",
                "--base_module=<root>",
                "--base_module=build_tools@_",
            ];
            assert!(expected.iter().all(|arg| lines.contains(arg)), "{args}");
        }

        #[test]
        fn snapshot_fails_when_graph_fails() {
            let dir = TempDir::new();
            let op = operation(&dir, "#!/bin/sh\nexit 1\n");
            let err = op.snapshot().unwrap_err();
            assert!(err.contains("mod graph"), "{err}");
        }

        #[test]
        fn snapshot_keeps_bazels_partial_graph_with_the_extension_error() {
            let dir = TempDir::new();
            fs::write(dir.path().join("graph.json"), GRAPH_JSON).unwrap();
            // A workspace `.bazelrc` with `common --show_timestamps` prefixes
            // stderr event lines like `(14:32:05) ERROR: ...`; the flag keeps
            // them bare so the partial-graph notice is still recognized.
            let op = operation(
                &dir,
                "#!/bin/sh\ncase \" $* \" in *\" --noshow_timestamps \"*) ;; *) ts='(14:32:05) ' ;; esac\n\
                 cat graph.json\n\
                 echo \"${ts}ERROR: missing generated repository\" >&2\n\
                 echo \"${ts}ERROR: Results may be incomplete as 1 extension failed.\" >&2\nexit 2\n",
            );
            let snapshot = op.snapshot().unwrap();
            assert_eq!(snapshot.root, fixture().root);
            assert!(
                snapshot
                    .warning
                    .unwrap()
                    .contains("missing generated repository")
            );
        }

        #[test]
        fn snapshot_rejects_other_failed_commands_even_if_they_emit_graph_json() {
            let dir = TempDir::new();
            fs::write(dir.path().join("graph.json"), GRAPH_JSON).unwrap();
            let op = operation(
                &dir,
                "#!/bin/sh\ncat graph.json\necho 'ERROR: invalid argument' >&2\nexit 2\n",
            );
            assert!(op.snapshot().unwrap_err().contains("invalid argument"));
        }

        #[test]
        fn modules_commands_refuse_workspaces_without_module_bazel() {
            let dir = TempDir::new();
            let ws = dir.path().join("ws");
            fs::create_dir_all(&ws).unwrap();
            let bazel = fake_bazel(dir.path(), "bazel", "#!/bin/sh\ntouch invoked\n");
            let core = core_with(&ws, &bazel);
            let op = ModulesOperation::acquire(&core, ws.to_str().unwrap()).unwrap();
            assert_eq!(
                op.snapshot().unwrap_err(),
                "MODULE.bazel not found in workspace"
            );
            assert_eq!(
                op.explain("mod_a@_").unwrap_err(),
                "MODULE.bazel not found in workspace"
            );
            assert_eq!(
                op.repos("<root>").unwrap_err(),
                "MODULE.bazel not found in workspace"
            );
            assert!(!ws.join("invoked").exists(), "bazel must not be spawned");
        }

        #[test]
        fn explain_returns_text_and_rejects_bad_keys_first() {
            let dir = TempDir::new();
            let op = operation(
                &dir,
                "#!/bin/sh\nprintf '%s\\n' \"$@\" > args\necho 'mod_a@_ was selected'\n",
            );
            let explanation = op.explain("mod_a@_").unwrap();
            assert_eq!(explanation.text, "mod_a@_ was selected\n");
            assert_eq!(explanation.warning, None);
            let args = fs::read_to_string(dir.path().join("args")).unwrap();
            let lines: Vec<&str> = args.lines().collect();
            assert!(lines.contains(&"--color=no") && lines.contains(&"--noshow_timestamps"));
            assert!(
                ["--depth=2147483647", "--noinclude_unused", "--verbose"]
                    .iter()
                    .all(|flag| lines.contains(flag)),
                "{args}"
            );
            // The module key is the last argv element, after `--`.
            assert_eq!(lines.last(), Some(&"mod_a@_"), "{args}");
            // Validation happens before bazel is even spawned.
            let err = op.explain("-bad").unwrap_err();
            assert!(err.contains("module key"), "{err}");
        }

        #[test]
        fn explain_keeps_bazels_partial_output_with_the_extension_error() {
            let dir = TempDir::new();
            let op = operation(
                &dir,
                "#!/bin/sh\necho 'mod_a@_ was selected'\n\
                 echo 'ERROR: missing generated repository' >&2\n\
                 echo 'ERROR: Results may be incomplete as 2 extensions failed.' >&2\nexit 2\n",
            );
            let explanation = op.explain("mod_a@_").unwrap();
            assert_eq!(explanation.text, "mod_a@_ was selected\n");
            assert!(
                explanation
                    .warning
                    .unwrap()
                    .contains("missing generated repository")
            );
        }

        #[test]
        fn explain_rejects_extension_failure_without_an_explanation() {
            let dir = TempDir::new();
            let op = operation(
                &dir,
                "#!/bin/sh\necho '  '\n\
                 echo 'ERROR: Results may be incomplete as 1 extension failed.' >&2\nexit 2\n",
            );
            let error = op.explain("mod_a@_").unwrap_err();
            assert!(error.contains("1 extension failed"), "{error}");
        }

        #[test]
        fn exit_stop_cancels_an_in_flight_modules_operation() {
            let dir = TempDir::new();
            let op = operation(&dir, "#!/bin/sh\ntouch started\nsleep 30\n");
            // The worker needs the core for exit_stop; clone it before moving op.
            let core = op.core.clone();
            let worker = std::thread::spawn(move || op.snapshot());
            // Wait until the subprocess is actually running before exit.
            wait_for_file(&dir.path().join("started"), Duration::from_secs(10));
            let started = Instant::now();
            crate::runner::exit_stop(&core);
            assert!(started.elapsed() < Duration::from_secs(5));
            assert_eq!(core.state.lock().unwrap().bounded_running, 0);
            let err = worker.join().unwrap().unwrap_err();
            assert!(err.contains("shutting down"), "{err}");
            assert!(core.state.lock().unwrap().modules_running.is_empty());
        }
    }

    mod guard {
        use super::*;

        #[test]
        fn acquire_fails_fast_per_workspace_and_releases_on_drop() {
            let ws = PathBuf::from("/ws/modules-test");
            let bazel = PathBuf::from("/bin/true");
            let core = core_with(&ws, &bazel);
            let other = PathBuf::from("/ws/other");
            let mut st = core.state.lock().unwrap();
            st.workspaces.insert(other.clone(), Default::default());
            drop(st);
            let op = ModulesOperation::acquire(&core, ws.to_str().unwrap()).unwrap();
            assert_eq!(op.workspace, ws);
            assert_eq!(op.bazel, bazel);
            // Same workspace fails fast; a different one is unaffected.
            assert!(ModulesOperation::acquire(&core, ws.to_str().unwrap()).is_err());
            let other_op = ModulesOperation::acquire(&core, other.to_str().unwrap());
            assert!(other_op.is_ok());
            drop(other_op);
            // Releasing the guard frees the workspace again.
            drop(op);
            assert!(ModulesOperation::acquire(&core, ws.to_str().unwrap()).is_ok());
        }

        #[test]
        fn acquire_rejects_unregistered_workspace_and_missing_bazel() {
            let ws = PathBuf::from("/ws/modules-test");
            let core = core_with(&ws, Path::new("/bin/true"));
            assert!(ModulesOperation::acquire(&core, "/ws/nope").is_err());
            let mut st = core.state.lock().unwrap();
            st.bazel = None;
            drop(st);
            assert!(ModulesOperation::acquire(&core, ws.to_str().unwrap()).is_err());
        }

        #[test]
        fn acquire_rejects_new_operations_once_shutdown_begins() {
            let ws = PathBuf::from("/ws/modules-test");
            let core = core_with(&ws, Path::new("/bin/true"));
            crate::runner::exit_stop(&core);
            let err = ModulesOperation::acquire(&core, ws.to_str().unwrap())
                .err()
                .unwrap();
            assert_eq!(err, "application is shutting down");
        }
    }
}

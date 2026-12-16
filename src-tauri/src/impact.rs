//! Project a scoped loading graph onto local rules and their source files.
use crate::label;
use crate::query_proto::{ParsedQuery, parse_query};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::Path;
use std::process::Command;

#[derive(Serialize)]
pub struct Impact {
    pub changes: Option<Vec<String>>,
    pub rules: Vec<Rule>,
    pub warning: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    label: String,
    rule_class: String,
    deps: BTreeSet<String>,
    files: BTreeSet<String>,
}

/// Porcelain paths are relative to the Git root, even from a nested workspace.
/// Report both sides of renames and preserve spaces and newlines via NUL framing.
pub fn changes(ws: &Path) -> Option<Vec<String>> {
    let git = |args: &[&str]| {
        let result = Command::new("git")
            .current_dir(ws)
            .arg("--no-optional-locks")
            .args(args)
            .output()
            .ok()?;
        if !result.status.success() {
            return None;
        }
        String::from_utf8(result.stdout).ok()
    };
    let prefix = git(&["rev-parse", "--show-prefix"])?;
    let prefix = prefix.strip_suffix('\n')?;
    let status = git(&[
        "status",
        "--porcelain=v1",
        "--no-renames",
        "--untracked-files=all",
        "-z",
        "--",
        ".",
    ])?;
    status
        .split_terminator('\0')
        .map(|row| Some(row.get(3..)?.strip_prefix(prefix)?.to_owned()))
        .collect()
}

pub fn query_args(scope: &crate::scope::Scope) -> [String; 5] {
    let query = format!(
        r#"let rules = {} in $rules union kind("source file", deps($rules, 1))"#,
        scope.rules_query(),
    );
    [
        query,
        "--output=proto".into(),
        "--noimplicit_deps".into(),
        "--keep_going".into(),
        "--order_output=no".into(),
    ]
}

pub fn parse(mut input: impl Read) -> Result<Vec<Rule>, String> {
    // Drain excess bytes so Bazel can exit and release the workspace lock.
    const LIMIT: u64 = 64 * 1024 * 1024;
    let mut limited = input.by_ref().take(LIMIT + 1);
    let result = parse_query(&mut limited);
    if limited.limit() == 0 {
        std::io::copy(&mut input, &mut std::io::sink()).map_err(|e| e.to_string())?;
        return Err("Impact graph exceeds 64 MiB. Narrow the workspace target patterns.".into());
    }
    result.map(project)
}

fn project(query: ParsedQuery) -> Vec<Rule> {
    let sources: BTreeSet<_> = query
        .source_files
        .iter()
        .map(|s| label::normalize(s))
        .collect();
    // A dependency on a generated file leads back to its producing rule.
    let mut owners = BTreeMap::new();
    for rule in &query.rules {
        let name = label::normalize(&rule.label);
        owners.insert(name.clone(), name.clone());
        for output in &rule.outputs {
            owners.insert(label::normalize(output), name.clone());
        }
    }
    query
        .rules
        .into_iter()
        .map(|rule| project_rule(rule, &sources, &owners))
        .collect()
}

fn project_rule(
    rule: crate::query_proto::RawRule,
    sources: &BTreeSet<String>,
    owners: &BTreeMap<String, String>,
) -> Rule {
    let mut files = BTreeSet::new();
    let mut deps = BTreeSet::new();
    for (attr, raw) in rule.label_attrs {
        if !label::is_dep_attr(&attr) {
            continue;
        }
        let input = label::normalize(&raw);
        if label::is_external(&input) {
            continue;
        }
        if sources.contains(&input) {
            files.insert(label::label_to_path(&input));
        } else if let Some(owner) = owners.get(&input) {
            deps.insert(owner.clone());
        }
    }
    Rule {
        label: label::normalize(&rule.label),
        rule_class: rule.rule_class,
        deps,
        files,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query_proto::RawRule;
    use crate::workspace::test_support::{TempDir, git, init};
    use std::fs;

    #[test]
    #[ignore = "set ZELITH_TEST_BAZEL to an installed Bazel 8.x binary"]
    fn real_bazel_finds_direct_sources_and_generated_file_users() {
        let dir = TempDir::new();
        let ws = dir.path();
        fs::write(ws.join("WORKSPACE"), "").unwrap();
        fs::write(ws.join("seed.txt"), "seed").unwrap();
        fs::write(
            ws.join("BUILD"),
            r#"
genrule(name = "generate", srcs = ["seed.txt"], outs = ["out.txt"], cmd = "cp $< $@")
filegroup(name = "consumer", srcs = ["out.txt"])
        "#,
        )
        .unwrap();
        let output = Command::new(std::env::var("ZELITH_TEST_BAZEL").unwrap())
            .current_dir(ws)
            .args(["--batch", "--ignore_all_rc_files"])
            .arg(format!("--output_user_root={}", ws.join("cache").display()))
            .args([
                "query",
                "--enable_bzlmod=false",
                "--enable_workspace=true",
                "--incompatible_autoload_externally=",
            ])
            .args(query_args(&crate::scope::Scope {
                include: vec!["//:all".into()],
            }))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let rules = parse(output.stdout.as_slice()).unwrap();
        assert!(
            rules
                .iter()
                .any(|r| r.label == "//:generate" && r.files.contains("seed.txt"))
        );
        assert!(
            rules
                .iter()
                .any(|r| r.label == "//:consumer" && r.deps.contains("//:generate"))
        );
    }

    #[test]
    fn nested_workspace_changes_are_relative_and_include_both_sides_of_a_rename() {
        let dir = TempDir::new();
        let root = dir.path();
        init(root);
        let ws = root.join("sub");
        fs::create_dir(&ws).unwrap();
        fs::write(ws.join("old"), "a").unwrap();
        git(root, &["add", "sub"]);
        git(
            root,
            &[
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "base",
            ],
        );
        assert_eq!(changes(&ws), Some(vec![]));
        git(&ws, &["mv", "old", "new name"]);
        fs::write(ws.join("more\nfiles"), "b").unwrap();
        fs::write(root.join("outside"), "ignored").unwrap();
        let mut found = changes(&ws).unwrap();
        found.sort();
        assert_eq!(found, ["more\nfiles", "new name", "old"]);
    }

    #[test]
    fn follows_generated_files_and_ignores_external_or_out_of_scope_labels() {
        let rules = project(ParsedQuery {
            source_files: vec!["//:lib/a.cc".into(), "@other//:foreign".into()],
            rules: vec![
                RawRule {
                    label: "//gen".into(),
                    outputs: vec!["//gen:output".into()],
                    ..Default::default()
                },
                RawRule {
                    label: "//:consumer".into(),
                    label_attrs: [
                        "@@//:lib/a.cc",
                        "@other//:foreign",
                        "//gen:output",
                        "//:missing",
                    ]
                    .map(|s| ("srcs".into(), s.into()))
                    .into(),
                    ..Default::default()
                },
            ],
        });
        assert_eq!(rules[1].files, BTreeSet::from(["lib/a.cc".into()]));
        assert_eq!(rules[1].deps, BTreeSet::from(["//gen:gen".into()]));
    }
}

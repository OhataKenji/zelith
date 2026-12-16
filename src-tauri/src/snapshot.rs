//! The target index and the relationships fetched for one selected target.
//!
//! The index has labels and rule classes. A detail query groups the selected
//! rule's inputs and documentation by attribute and lists its outputs.

use crate::label;
use crate::label::LabelParts;
use crate::protocol::generated::stardoc_output::AttributeType;
use crate::query_proto::ParsedQuery;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::BufRead;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetLocation {
    /// Absolute path of the BUILD (or .bzl) file.
    pub file: String,
    pub line: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub label: String,
    pub pkg: String,
    pub name: String,
    pub rule_class: String,
    pub location: Option<TargetLocation>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Attribute {
    pub labels: BTreeSet<String>,
    pub files: BTreeSet<String>,
    pub r#type: Option<String>,
    pub doc: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Ok,
    /// exit != 0 but at least one rule was accepted (`--keep_going`).
    Partial,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    /// Milliseconds since the UNIX epoch.
    pub fetched_at: u64,
    pub status: Status,
}

/// The small workspace-wide index sent to the tree and search UI.
#[derive(Clone, Debug, Serialize)]
pub struct TargetIndex {
    pub meta: Meta,
    pub targets: Vec<Target>,
}

/// Attributes and files for one selected target, derived from its own query.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetDetail {
    pub target: Target,
    pub rule_doc: Option<String>,
    pub attributes: BTreeMap<String, Attribute>,
    pub outputs: BTreeSet<String>,
    pub status: Status,
}

/// Parse Bazel's `<rule class> rule <label>` lines.
#[tracing::instrument(
    target = "zelith::operations",
    name = "query.label_kind_parse",
    skip_all
)]
pub fn parse_label_kind(input: impl BufRead) -> Result<Vec<Target>, String> {
    let mut targets = Vec::new();
    for line in input.lines() {
        let line = line.map_err(|_| "could not read target list".to_string())?;
        let (rule_class, label) = line
            .rsplit_once(" rule ")
            .ok_or_else(|| "invalid target list output".to_string())?;
        if rule_class.is_empty() || !label.starts_with("//") {
            return Err("invalid target list output".to_string());
        }
        let label = label::normalize(label);
        let LabelParts { package, name } = label::split(&label);
        targets.push(Target {
            label,
            pkg: package,
            name,
            rule_class: rule_class.to_string(),
            location: None,
        });
    }
    Ok(targets)
}

/// Build the list generation held by the core until refresh.
#[tracing::instrument(target = "zelith::operations", name = "snapshot.index_build", skip_all)]
#[must_use]
pub fn build_index(mut targets: Vec<Target>, status: Status) -> TargetIndex {
    targets.sort_by(|a, b| a.label.cmp(&b.label));
    targets.dedup_by(|a, b| a.label == b.label);
    TargetIndex {
        meta: Meta {
            fetched_at: fetched_at(),
            status,
        },
        targets,
    }
}

/// Keep only facts visible in the selected target's details pane.
#[tracing::instrument(target = "zelith::operations", name = "snapshot.build", skip_all)]
#[must_use]
pub fn select_detail(query: ParsedQuery, status: Status, label: &str) -> Option<TargetDetail> {
    // target_query adds only source files to the selected rule. Bazel can
    // print its apparent name even when queried by canonical name.
    let single_external = query.rules.len() == 1 && label::is_external(label);
    let rule = query.rules.into_iter().find(|rule| {
        let actual = label::normalize(&rule.label);
        actual == label
            || (single_external
                && label::is_external(&actual)
                && actual.starts_with("@@") != label.starts_with("@@")
                && label::split(&actual) == label::split(label))
    })?;
    let LabelParts { package, name } = label::split(label);
    let mut attributes = group_attributes(rule.label_attrs, &query.source_files);
    let nonblank = |doc: String| (!doc.trim().is_empty()).then_some(doc);
    for attr in rule.info.attribute {
        if let Some(row) = attributes.get_mut(&attr.name) {
            let kind = attr.r#type();
            row.r#type =
                (kind != AttributeType::Unknown).then(|| kind.as_str_name().to_ascii_lowercase());
            row.doc = nonblank(attr.doc_string);
        }
    }
    Some(TargetDetail {
        rule_doc: nonblank(rule.info.doc_string),
        target: Target {
            label: label.into(),
            pkg: package,
            name,
            rule_class: rule.rule_class,
            location: rule
                .location
                .map(|(file, line)| TargetLocation { file, line }),
        },
        attributes,
        outputs: rule
            .outputs
            .iter()
            .map(|out| label::label_to_path(out))
            .collect(),
        status,
    })
}

fn group_attributes(
    label_attrs: Vec<(String, String)>,
    source_files: &[String],
) -> BTreeMap<String, Attribute> {
    let sources: HashSet<String> = source_files
        .iter()
        .map(|source| label::normalize(source))
        .collect();
    let mut attributes = BTreeMap::<String, Attribute>::new();
    for (attr, raw) in label_attrs {
        let Some(to) = dep_label(&attr, &raw) else {
            continue;
        };
        let row = attributes.entry(attr).or_default();
        if sources.contains(&to) {
            row.files.insert(source_path(to));
        } else {
            row.labels.insert(to);
        }
    }
    for name in ["srcs", "data", "deps"] {
        attributes.entry(name.into()).or_default();
    }
    attributes
}

// External files have no workspace-relative path. Keep their repository visible.
fn source_path(label: String) -> String {
    if label::is_external(&label) {
        label
    } else {
        label::label_to_path(&label)
    }
}

fn fetched_at() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// The normalized label a dep-ish attribute points at, or `None` for attrs and
/// select() branch keys that never become relationships.
fn dep_label(attr: &str, raw: &str) -> Option<String> {
    if !label::is_dep_attr(attr) {
        return None;
    }
    let to = label::normalize(raw);
    if label::is_select_key(&to) {
        return None;
    }
    Some(to)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query_proto::RawRule;
    use std::io::Cursor;

    fn rule(label: &str, attrs: &[(&str, &str)], outputs: &[&str]) -> RawRule {
        RawRule {
            label: label.into(),
            rule_class: "r".into(),
            label_attrs: attrs
                .iter()
                .map(|(name, value)| ((*name).into(), (*value).into()))
                .collect(),
            outputs: outputs.iter().map(|output| (*output).into()).collect(),
            ..Default::default()
        }
    }

    fn detail(query: ParsedQuery, label: &str) -> TargetDetail {
        select_detail(query, Status::Ok, label).unwrap()
    }

    fn fixture_rules() -> ParsedQuery {
        ParsedQuery {
            rules: vec![
                rule(
                    "//app/lib:parser",
                    &[
                        ("srcs", "//app/lib:Parser.java"),
                        ("srcs", "//app/lib:Parser.java"),
                        ("deps", "//app/lib:parser_proto"),
                        ("deps", "//app/lib:parser_proto"),
                        ("deps", "@@maven+//:com_google_guava_guava"),
                        ("data", "//app:grammars"),
                        ("data", "//app/lib:grammars.txt"),
                        ("visibility", "//visibility:public"),
                        ("$cc_toolchain", "//tools:cc"),
                        ("deps_opt", "//conditions:default"),
                    ],
                    &["//app/lib:libparser.jar"],
                ),
                rule(
                    "//app/lib:parser_test",
                    &[
                        ("srcs", "//app/lib:Parser.java"),
                        ("deps", "//app/lib:parser"),
                    ],
                    &[],
                ),
                rule(
                    "//app",
                    &[("data", "//app:server.cfg"), ("tools", "//tools:launcher")],
                    &[],
                ),
                rule("//tools:launcher", &[], &["//tools:launcher.sh"]),
            ],
            source_files: [
                "//app/lib:Parser.java",
                "//app/lib:grammars.txt",
                "//app:server.cfg",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect(),
        }
    }

    #[test]
    fn label_kind_parses_rules_into_sorted_targets() {
        let targets = parse_label_kind(Cursor::new(
            "cc_test rule //app:test\njava_library rule //app/lib\n",
        ))
        .unwrap();
        let index = build_index(targets, Status::Ok);
        assert_eq!(index.targets.len(), 2);
        assert_eq!(index.targets[0].label, "//app/lib:lib");
        assert_eq!(index.targets[0].rule_class, "java_library");
        assert_eq!(index.targets[1].label, "//app:test");
        assert!(index.targets.iter().all(|target| target.location.is_none()));
    }

    #[test]
    fn target_index_json_omits_detail_fields() {
        let targets = parse_label_kind(Cursor::new("cc_test rule //app:test\n")).unwrap();
        let json = serde_json::to_value(build_index(targets, Status::Ok)).unwrap();
        assert!(json.get("attributes").is_none());
        assert!(json.get("outputs").is_none());
    }

    #[test]
    fn label_kind_rejects_lines_without_rule_marker() {
        assert!(parse_label_kind(Cursor::new("not a rule\n")).is_err());
    }

    #[test]
    fn selected_detail_excludes_other_targets_relationships() {
        let query = ParsedQuery {
            rules: vec![
                rule(
                    "//app:chosen",
                    &[("deps", "//app:dep"), ("srcs", "//app:input.txt")],
                    &["//app:out.txt"],
                ),
                rule("//app:user", &[("deps", "//app:chosen")], &[]),
                rule(
                    "//app:other",
                    &[("deps", "//app:else"), ("srcs", "//app:other.txt")],
                    &[],
                ),
            ],
            source_files: vec!["//app:input.txt".into(), "//app:other.txt".into()],
        };
        let detail = detail(query, "//app:chosen");
        assert_eq!(
            detail.attributes["deps"].labels,
            BTreeSet::from(["//app:dep".into()])
        );
        assert_eq!(
            detail.attributes["srcs"].files,
            BTreeSet::from(["app/input.txt".into()])
        );
        assert_eq!(detail.outputs, BTreeSet::from(["app/out.txt".into()]));
        assert_eq!(detail.target.label, "//app:chosen");
    }

    #[test]
    fn conditions_packages_keep_rule_and_file_inputs() {
        let rules = ParsedQuery {
            rules: vec![
                rule(
                    "//app:direct",
                    &[
                        ("srcs", "//conditions:inputs"),
                        ("srcs", "//conditions:input.txt"),
                        ("srcs", "//tools/conditions:input.txt"),
                    ],
                    &[],
                ),
                rule("//conditions:inputs", &[], &[]),
            ],
            source_files: vec![
                "//conditions:input.txt".into(),
                "//tools/conditions:input.txt".into(),
            ],
        };
        let selected = detail(rules, "//app:direct");
        let srcs = &selected.attributes["srcs"];
        assert!(srcs.labels.contains("//conditions:inputs"));
        for path in ["conditions/input.txt", "tools/conditions/input.txt"] {
            assert!(srcs.files.contains(path));
        }
    }

    #[test]
    fn external_detail_keeps_selected_label_and_distinguishes_source_files() {
        let query = ParsedQuery {
            rules: vec![rule(
                "@other//:lib",
                &[("srcs", "@other//:a.txt"), ("deps", "@other//:dep")],
                &[],
            )],
            source_files: vec!["@other//:a.txt".into()],
        };
        let snap = detail(query, "@@other+//:lib");
        assert_eq!(snap.target.label, "@@other+//:lib");
        assert_eq!(
            snap.attributes["srcs"].files,
            BTreeSet::from(["@other//:a.txt".into()])
        );
        assert!(snap.attributes["srcs"].labels.is_empty());
        assert!(snap.attributes["deps"].labels.contains("@other//:dep"));
    }

    #[test]
    fn detail_normalizes_bare_labels() {
        let query = ParsedQuery {
            rules: vec![RawRule {
                label: "//app".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let snap = detail(query, "//app:app");
        // `//app` normalizes to `//app:app`.
        assert_eq!(snap.target.label, "//app:app");
    }

    #[test]
    fn groups_unique_labels_and_files_under_their_attributes() {
        let parser = detail(fixture_rules(), "//app/lib:parser");
        let attrs = &parser.attributes;
        // Exclude visibility, implicit attributes and select() keys.
        assert_eq!(attrs.len(), 3);
        assert_eq!(
            attrs["deps"].labels,
            BTreeSet::from([
                "//app/lib:parser_proto".into(),
                "@@maven+//:com_google_guava_guava".into(),
            ])
        );
        assert_eq!(
            attrs["srcs"].files,
            BTreeSet::from(["app/lib/Parser.java".into()])
        );
        assert!(attrs["data"].labels.contains("//app:grammars"));
        assert!(attrs["data"].files.contains("app/lib/grammars.txt"));
        assert!(parser.outputs.contains("app/lib/libparser.jar"));
    }

    #[test]
    fn keeps_custom_attributes_and_shared_inputs_on_each_target() {
        let app = detail(fixture_rules(), "//app:app");
        assert!(app.attributes["tools"].labels.contains("//tools:launcher"));
        assert!(app.attributes["data"].files.contains("app/server.cfg"));
        let test = detail(fixture_rules(), "//app/lib:parser_test");
        assert!(test.attributes["deps"].labels.contains("//app/lib:parser"));
        assert!(
            test.attributes["srcs"]
                .files
                .contains("app/lib/Parser.java")
        );
        assert!(
            detail(fixture_rules(), "//tools:launcher")
                .outputs
                .contains("tools/launcher.sh")
        );
    }

    #[test]
    fn references_outside_scope_are_not_assumed_to_be_files() {
        let query = ParsedQuery {
            rules: vec![rule(
                "//app:main",
                &[("srcs", "//other:generated"), ("srcs", "//app:main.rs")],
                &[],
            )],
            source_files: vec!["//app:main.rs".into()],
        };
        let snap = detail(query, "//app:main");
        let srcs = &snap.attributes["srcs"];
        assert!(srcs.labels.contains("//other:generated"));
        assert_eq!(srcs.files, BTreeSet::from(["app/main.rs".into()]));
    }
}

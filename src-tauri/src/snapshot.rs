//! The target index and the relationships fetched for one selected target.
//!
//! The index has labels and rule classes. A detail query groups the selected
//! rule's inputs and documentation by attribute.

use crate::label;
use crate::label::LabelParts;
use crate::protocol::generated::stardoc_output::{AttributeType, RuleInfo};
use crate::protocol::query::{self as proto, attribute::Discriminator as Kind};
use crate::query_proto::ParsedQuery;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attribute {
    pub explicitly_specified: bool,
    pub name: String,
    #[serde(flatten)]
    pub value: AttributeValue,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleAttribute {
    pub name: String,
    pub r#type: Option<String>,
    pub doc: Option<String>,
    pub mandatory: bool,
    pub default_value: String,
    pub values: Vec<String>,
    pub required_providers: Vec<Vec<String>>,
    pub natively_defined: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleClassInfo {
    pub doc: Option<String>,
    pub file: Option<String>,
    pub test: bool,
    pub executable: bool,
    pub advertised_providers: Vec<String>,
    pub attributes: Vec<RuleAttribute>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AttributeValue {
    Inputs(Vec<Input>),
    Value(Value),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Input {
    Label(String),
    File(String),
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
    pub rule_class_info: Option<RuleClassInfo>,
    pub attributes: Vec<Attribute>,
    pub rule_output: Vec<String>,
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
    let sources: HashSet<_> = query
        .source_files
        .iter()
        .map(|s| label::normalize(s))
        .collect();
    Some(TargetDetail {
        rule_class_info: rule.info.map(rule_class_info),
        target: Target {
            label: label.into(),
            pkg: package,
            name,
            rule_class: rule.rule_class,
            location: rule
                .location
                .map(|(file, line)| TargetLocation { file, line }),
        },
        attributes: rule_attributes(rule.attributes, &sources),
        rule_output: rule.rule_output,
        status,
    })
}

fn nonblank(doc: String) -> Option<String> {
    (!doc.trim().is_empty()).then_some(doc)
}

fn rule_class_info(info: RuleInfo) -> RuleClassInfo {
    let attributes = info
        .attribute
        .into_iter()
        .map(|attr| {
            let kind = attr.r#type();
            RuleAttribute {
                name: attr.name,
                r#type: (kind != AttributeType::Unknown)
                    .then(|| kind.as_str_name().to_ascii_lowercase()),
                doc: nonblank(attr.doc_string),
                mandatory: attr.mandatory,
                default_value: attr.default_value,
                values: attr.values,
                required_providers: attr
                    .provider_name_group
                    .into_iter()
                    .map(|g| g.provider_name)
                    .collect(),
                natively_defined: attr.natively_defined,
            }
        })
        .collect();
    RuleClassInfo {
        doc: nonblank(info.doc_string),
        file: info.origin_key.and_then(|key| nonblank(key.file)),
        test: info.test,
        executable: info.executable,
        advertised_providers: info
            .advertised_providers
            .map(|g| g.provider_name)
            .unwrap_or_default(),
        attributes,
    }
}

pub(crate) fn rule_attributes(
    attributes: Vec<proto::Attribute>,
    sources: &HashSet<String>,
) -> Vec<Attribute> {
    attributes
        .into_iter()
        .map(|mut attr| {
            let name = std::mem::take(&mut attr.name);
            Attribute {
                name,
                explicitly_specified: attr.explicitly_specified(),
                value: attribute_value(attr, sources),
            }
        })
        .collect()
}

fn attribute_value(attr: proto::Attribute, sources: &HashSet<String>) -> AttributeValue {
    let input = |raw: String| {
        let label = label::normalize(&raw);
        if sources.contains(&label) {
            Input::File(source_path(label))
        } else {
            Input::Label(label)
        }
    };
    let value = match attr.r#type() {
        Kind::Label => {
            if let Some(label) = attr.string_value {
                return AttributeValue::Inputs(vec![input(label)]);
            }
            Value::Null
        }
        Kind::LabelList => {
            return AttributeValue::Inputs(attr.string_list_value.into_iter().map(input).collect());
        }
        Kind::Integer => json!(attr.int_value),
        Kind::Boolean => json!(
            attr.boolean_value
                .or_else(|| attr.int_value.map(|n| n != 0))
        ),
        Kind::Tristate => json!(
            attr.int_value
                .or_else(|| attr.tristate_value.map(|v| if v == 2 { -1 } else { v }))
        ),
        Kind::String | Kind::Output => json!(attr.string_value),
        Kind::StringList | Kind::OutputList | Kind::DistributionSet => {
            json!(attr.string_list_value)
        }
        Kind::IntegerList => json!(attr.int_list_value),
        Kind::StringDict => attr
            .string_dict_value
            .into_iter()
            .map(|e| (e.key, json!(e.value)))
            .collect(),
        Kind::StringListDict => attr
            .string_list_dict_value
            .into_iter()
            .map(|e| (e.key, json!(e.value)))
            .collect(),
        Kind::LabelDictUnary => attr
            .label_dict_unary_value
            .into_iter()
            .map(|e| (e.key, json!(e.value)))
            .collect(),
        Kind::LabelListDict => attr
            .label_list_dict_value
            .into_iter()
            .map(|e| (e.key, json!(e.value)))
            .collect(),
        Kind::LabelKeyedStringDict => attr
            .label_keyed_string_dict_value
            .into_iter()
            .map(|e| (e.key, json!(e.value)))
            .collect(),
        Kind::License => json!(attr.license),
        Kind::FilesetEntryList => json!(attr.fileset_list_value),
        Kind::SelectorList => json!(attr.selector_list),
        Kind::DeprecatedStringDictUnary => json!(attr.deprecated_string_dict_unary_value),
        Kind::Unknown => json!(attr),
    };
    AttributeValue::Value(value)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query_proto::RawRule;
    use std::collections::BTreeMap;
    use std::io::Cursor;

    fn rule(label: &str, attrs: &[(&str, &str)]) -> RawRule {
        let mut attributes = BTreeMap::new();
        for &(name, value) in attrs {
            attributes
                .entry(name)
                .or_insert_with(|| proto::Attribute {
                    name: name.into(),
                    r#type: Kind::LabelList as i32,
                    ..Default::default()
                })
                .string_list_value
                .push(value.into());
        }
        RawRule {
            label: label.into(),
            rule_class: "r".into(),
            attributes: attributes.into_values().collect(),
            ..Default::default()
        }
    }

    fn detail(query: ParsedQuery, label: &str) -> TargetDetail {
        select_detail(query, Status::Ok, label).unwrap()
    }

    fn inputs<'a>(detail: &'a TargetDetail, name: &str) -> &'a [Input] {
        let attr = detail
            .attributes
            .iter()
            .find(|attr| attr.name == name)
            .unwrap();
        let AttributeValue::Inputs(values) = &attr.value else {
            panic!("expected input labels")
        };
        values
    }
    use Input::{File, Label};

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
                ),
                rule(
                    "//app/lib:parser_test",
                    &[
                        ("srcs", "//app/lib:Parser.java"),
                        ("deps", "//app/lib:parser"),
                    ],
                ),
                rule(
                    "//app",
                    &[("data", "//app:server.cfg"), ("tools", "//tools:launcher")],
                ),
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
                ),
                rule("//app:user", &[("deps", "//app:chosen")]),
                rule(
                    "//app:other",
                    &[("deps", "//app:else"), ("srcs", "//app:other.txt")],
                ),
            ],
            source_files: vec!["//app:input.txt".into(), "//app:other.txt".into()],
        };
        let detail = detail(query, "//app:chosen");
        assert_eq!(inputs(&detail, "deps"), [Label("//app:dep".into())]);
        assert_eq!(inputs(&detail, "srcs"), [File("app/input.txt".into())]);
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
                ),
                rule("//conditions:inputs", &[]),
            ],
            source_files: vec![
                "//conditions:input.txt".into(),
                "//tools/conditions:input.txt".into(),
            ],
        };
        let selected = detail(rules, "//app:direct");
        assert_eq!(
            inputs(&selected, "srcs"),
            [
                Label("//conditions:inputs".into()),
                File("conditions/input.txt".into()),
                File("tools/conditions/input.txt".into())
            ]
        );
    }

    #[test]
    fn external_detail_keeps_selected_label_and_distinguishes_source_files() {
        let query = ParsedQuery {
            rules: vec![rule(
                "@other//:lib",
                &[("srcs", "@other//:a.txt"), ("deps", "@other//:dep")],
            )],
            source_files: vec!["@other//:a.txt".into()],
        };
        let snap = detail(query, "@@other+//:lib");
        assert_eq!(snap.target.label, "@@other+//:lib");
        assert_eq!(inputs(&snap, "srcs"), [File("@other//:a.txt".into())]);
        assert_eq!(inputs(&snap, "deps"), [Label("@other//:dep".into())]);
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
    fn preserves_implicit_attributes_visibility_order_and_duplicates() {
        let parser = detail(fixture_rules(), "//app/lib:parser");
        assert_eq!(parser.attributes.len(), 6);
        assert_eq!(
            inputs(&parser, "visibility"),
            [Label("//visibility:public".into())]
        );
        assert_eq!(
            inputs(&parser, "$cc_toolchain"),
            [Label("//tools:cc".into())]
        );
        assert_eq!(
            inputs(&parser, "deps_opt"),
            [Label("//conditions:default".into())]
        );
        assert_eq!(
            inputs(&parser, "deps"),
            [
                Label("//app/lib:parser_proto".into()),
                Label("//app/lib:parser_proto".into()),
                Label("@@maven+//:com_google_guava_guava".into())
            ]
        );
        assert_eq!(
            inputs(&parser, "data"),
            [
                Label("//app:grammars".into()),
                File("app/lib/grammars.txt".into())
            ]
        );
    }

    #[test]
    fn keeps_custom_attributes_and_shared_inputs_on_each_target() {
        let app = detail(fixture_rules(), "//app:app");
        assert_eq!(inputs(&app, "tools"), [Label("//tools:launcher".into())]);
        assert_eq!(inputs(&app, "data"), [File("app/server.cfg".into())]);
        let test = detail(fixture_rules(), "//app/lib:parser_test");
        assert_eq!(inputs(&test, "deps"), [Label("//app/lib:parser".into())]);
        assert_eq!(inputs(&test, "srcs"), [File("app/lib/Parser.java".into())]);
    }

    #[test]
    fn references_outside_scope_are_not_assumed_to_be_files() {
        let query = ParsedQuery {
            rules: vec![rule(
                "//app:main",
                &[("srcs", "//other:generated"), ("srcs", "//app:main.rs")],
            )],
            source_files: vec!["//app:main.rs".into()],
        };
        let snap = detail(query, "//app:main");
        assert_eq!(
            inputs(&snap, "srcs"),
            [
                Label("//other:generated".into()),
                File("app/main.rs".into())
            ]
        );
    }
}

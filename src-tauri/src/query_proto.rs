//! Parse of `bazel query --output=proto` output.
//!
//! The query schema is Bazel's vendored `build.proto` (`blaze_query`
//! package). Keep the original attributes, including non-label values.
//! Corrupt bytes are an error; a `--keep_going` partial result is intact
//! protobuf and parses normally.

use crate::protocol::generated::stardoc_output::RuleInfo;
use crate::protocol::query as proto;
use crate::protocol::query::attribute::Discriminator as AttributeType;
use crate::protocol::query::target::Discriminator as TargetType;
use prost::Message;
use std::io::Read;

/// One `Rule` message as decoded from the query stream.
#[derive(Debug, Default)]
pub struct RawRule {
    /// The rule's absolute label (the proto `name` field).
    pub label: String,
    /// Rule class (the proto `rule_class` field), e.g. `java_library`.
    pub rule_class: String,
    /// BUILD/bzl file path and 1-based line, from the proto `location`
    /// field's `<path>:<line>:<column>`.
    pub location: Option<(String, u32)>,
    pub attributes: Vec<proto::Attribute>,
    pub rule_output: Vec<String>,
    pub info: Option<RuleInfo>,
}

#[derive(Debug, Default)]
pub struct ParsedQuery {
    pub rules: Vec<RawRule>,
    pub source_files: Vec<String>,
}

#[tracing::instrument(target = "zelith::operations", name = "query.proto_parse", skip_all)]
fn decode_query(mut input: impl Read) -> Result<proto::QueryResult, String> {
    let mut bytes = Vec::new();
    input
        .read_to_end(&mut bytes)
        .map_err(|e| format!("failed to read query output: {e}"))?;
    let result = proto::QueryResult::decode(bytes.as_slice())
        .map_err(|e| format!("invalid query protobuf: {e}"))?;
    for target in &result.target {
        let kind = TargetType::try_from(target.r#type)
            .map_err(|_| "unknown query target type".to_string())?;
        if target
            .source_file
            .as_ref()
            .is_some_and(|source| source.name.is_empty())
        {
            return Err("query source file has no name".into());
        }
        let payloads = [
            target.rule.is_some(),
            target.source_file.is_some(),
            target.generated_file.is_some(),
            target.package_group.is_some(),
            target.environment_group.is_some(),
        ];
        let matching = match kind {
            TargetType::Rule => target.rule.is_some(),
            TargetType::SourceFile => target.source_file.is_some(),
            TargetType::GeneratedFile => target.generated_file.is_some(),
            TargetType::PackageGroup => target.package_group.is_some(),
            TargetType::EnvironmentGroup => target.environment_group.is_some(),
        };
        if !matching || payloads.into_iter().filter(|present| *present).count() != 1 {
            return Err("query target type does not match its payload".into());
        }
    }
    Ok(result)
}

pub fn parse_query(input: impl Read) -> Result<ParsedQuery, String> {
    let mut parsed = ParsedQuery::default();
    for target in decode_query(input)?.target {
        if let Some(rule) = target.rule {
            parsed.rules.push(parse_rule(rule)?);
        } else if let Some(source) = target.source_file {
            parsed.source_files.push(source.name);
        }
    }
    Ok(parsed)
}

/// Rule details have their own reader. Keep the other four payloads intact.
#[derive(serde::Serialize)]
#[serde(tag = "type", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PackageTarget {
    Rule { name: String, rule_class: String },
    SourceFile(proto::SourceFile),
    GeneratedFile(proto::GeneratedFile),
    PackageGroup(proto::PackageGroup),
    EnvironmentGroup(proto::EnvironmentGroup),
}

pub fn package_targets(input: impl Read) -> Result<Vec<PackageTarget>, String> {
    decode_query(input)?
        .target
        .into_iter()
        .map(|target| {
            let row = match target.r#type() {
                TargetType::Rule => target.rule.map(|rule| PackageTarget::Rule {
                    name: rule.name,
                    rule_class: rule.rule_class,
                }),
                TargetType::SourceFile => target.source_file.map(PackageTarget::SourceFile),
                TargetType::GeneratedFile => {
                    target.generated_file.map(PackageTarget::GeneratedFile)
                }
                TargetType::PackageGroup => target.package_group.map(PackageTarget::PackageGroup),
                TargetType::EnvironmentGroup => target
                    .environment_group
                    .map(PackageTarget::EnvironmentGroup),
            };
            row.ok_or_else(|| "missing query target payload".to_string())
        })
        .collect()
}

pub(crate) fn parse_rule(rule: proto::Rule) -> Result<RawRule, String> {
    if rule.name.is_empty() || rule.rule_class.is_empty() {
        return Err("query rule has no name or class".into());
    }
    for attr in &rule.attribute {
        let kind = AttributeType::try_from(attr.r#type)
            .map_err(|_| format!("unknown query attribute type: {}", attr.name))?;
        if attr.name.is_empty()
            || (kind == AttributeType::Label && attr.string_value.as_deref() == Some(""))
            || (kind == AttributeType::LabelList
                && attr.string_list_value.iter().any(String::is_empty))
        {
            return Err("query attribute has an empty name or label".into());
        }
    }
    Ok(RawRule {
        label: rule.name,
        rule_class: rule.rule_class,
        location: rule.location.as_deref().and_then(parse_location),
        attributes: rule.attribute,
        rule_output: rule.rule_output,
        info: rule.rule_class_info,
    })
}

/// `location` is `path:line:column`; keep file and line.
fn parse_location(raw: &str) -> Option<(String, u32)> {
    let (head, _col) = raw.rsplit_once(':')?;
    let (file, line) = head.rsplit_once(':')?;
    Some((file.to_string(), line.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use prost::Message;

    fn wrap_rule(rule: proto::Rule) -> Vec<u8> {
        proto::QueryResult {
            target: vec![proto::Target {
                r#type: TargetType::Rule as i32,
                rule: Some(rule),
                ..Default::default()
            }],
        }
        .encode_to_vec()
    }

    fn rule(name: &str) -> proto::Rule {
        proto::Rule {
            name: name.to_string(),
            rule_class: "cc_library".to_string(),
            ..Default::default()
        }
    }

    fn attr(name: &str, kind: AttributeType) -> proto::Attribute {
        proto::Attribute {
            name: name.to_string(),
            r#type: kind as i32,
            ..Default::default()
        }
    }

    #[test]
    fn serializes_rule_class_info_as_proto_json() {
        use crate::protocol::generated::stardoc_output::{AttributeInfo, AttributeType as DocType};

        let mut selected = rule("//app:chosen");
        let text = "Use <filename>.\n  Keep this line.";
        selected.attribute = vec![attr("srcs", AttributeType::LabelList)];
        selected.rule_class_info = Some(RuleInfo {
            rule_name: "cc_library".into(),
            doc_string: text.into(),
            attribute: vec![
                AttributeInfo {
                    name: "srcs".into(),
                    doc_string: text.into(),
                    r#type: 999,
                    ..Default::default()
                },
                AttributeInfo {
                    name: "deps".into(),
                    nonconfigurable: true,
                    r#type: DocType::LabelList as i32,
                    default_value: "[]".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        });
        let query = parse_query(&wrap_rule(selected)[..]).unwrap();
        let detail =
            crate::snapshot::select_detail(query, crate::snapshot::Status::Ok, "//app:chosen")
                .unwrap();
        let json = serde_json::to_value(&detail).unwrap();
        assert_eq!(
            json["ruleClassInfo"],
            serde_json::json!({
                "ruleName": "cc_library",
                "docString": text,
                "attribute": [
                    {"name": "srcs", "docString": text, "type": 999},
                    {"name": "deps", "type": "LABEL_LIST", "defaultValue": "[]", "nonconfigurable": true}
                ]
            })
        );
        assert_eq!(detail.attributes.len(), 1);
    }

    #[test]
    fn collects_label_values_under_their_attribute_names() {
        let mut label = attr("label_attr", AttributeType::Label);
        label.string_value = Some("//app:one".into());
        let mut list = attr("list_attr", AttributeType::LabelList);
        list.string_list_value = vec!["//app:two".into(), "//app:three".into()];
        let mut dict_unary = attr("dict_unary", AttributeType::LabelDictUnary);
        dict_unary.label_dict_unary_value = vec![proto::LabelDictUnaryEntry {
            key: "not-a-label".into(),
            value: "//app:val".into(),
        }];
        let mut list_dict = attr("list_dict", AttributeType::LabelListDict);
        list_dict.label_list_dict_value = vec![
            proto::LabelListDictEntry {
                key: "//app:k1".into(),
                value: vec!["//app:a".into()],
            },
            proto::LabelListDictEntry {
                key: "//app:k2".into(),
                value: vec!["//app:b".into()],
            },
        ];
        let mut keyed = attr("keyed", AttributeType::LabelKeyedStringDict);
        keyed.label_keyed_string_dict_value = vec![proto::LabelKeyedStringDictEntry {
            key: "//app:key".into(),
            value: "not-a-label".into(),
        }];
        let mut string = attr("string_attr", AttributeType::String);
        string.string_value = Some("//app:not_a_label".into());
        let mut output = attr("output_attr", AttributeType::Output);
        output.string_value = Some("//app:out1".into());

        let mut r = rule("//app:main");
        r.rule_input = vec!["//app:flattened_input".into()];
        r.attribute = vec![label, list, dict_unary, list_dict, keyed, string, output];
        let parsed = parse_query(&wrap_rule(r)[..]).unwrap();
        let detail =
            crate::snapshot::select_detail(parsed, crate::snapshot::Status::Ok, "//app:main")
                .unwrap();
        let rows = serde_json::to_value(detail.attributes).unwrap();
        assert_eq!(rows[0]["inputs"][0]["label"], "//app:one");
        assert_eq!(rows[1]["inputs"][1]["label"], "//app:three");
        assert_eq!(rows[2]["value"]["not-a-label"], "//app:val");
        assert_eq!(rows[3]["value"]["//app:k2"][0], "//app:b");
        assert_eq!(rows[4]["value"]["//app:key"], "not-a-label");
        assert_eq!(rows[5]["value"], "//app:not_a_label");
        assert_eq!(rows[6]["value"], "//app:out1");
    }

    #[test]
    fn distinguishes_explicit_false_from_an_implicit_value() {
        let mut r = rule("//app:main");
        let mut flag = attr("testonly", AttributeType::Boolean);
        flag.boolean_value = Some(false);
        flag.explicitly_specified = Some(true);
        r.attribute = vec![attr("tags", AttributeType::StringList), flag];
        let parsed = parse_query(&wrap_rule(r)[..]).unwrap();
        let detail =
            crate::snapshot::select_detail(parsed, crate::snapshot::Status::Ok, "//app:main")
                .unwrap();
        let rows = serde_json::to_value(detail.attributes).unwrap();
        assert_eq!(rows[0]["explicitlySpecified"], false);
        assert_eq!(rows[1]["explicitlySpecified"], true);
        assert_eq!(rows[1]["value"], false);
    }

    #[test]
    fn keeps_non_dependency_attributes_without_rule_class_info() {
        let mut r = rule("//app:main");
        let mut stamp = attr("stamp", AttributeType::Integer);
        stamp.int_value = Some(-1);
        let mut nodep = attr("visibility", AttributeType::Label);
        nodep.nodep = Some(true);
        nodep.string_value = Some("//visibility:public".into());
        let mut flag = attr("testonly", AttributeType::Boolean);
        flag.boolean_value = Some(false);
        r.attribute = vec![
            stamp,
            nodep,
            flag,
            attr("tags", AttributeType::StringList),
            attr("unset", AttributeType::Label),
        ];
        let parsed = parse_query(&wrap_rule(r)[..]).unwrap();
        let detail =
            crate::snapshot::select_detail(parsed, crate::snapshot::Status::Ok, "//app:main")
                .unwrap();
        let rows = serde_json::to_value(detail.attributes).unwrap();
        assert_eq!(rows[0]["name"], "stamp");
        assert_eq!(rows[0]["value"], -1);
        assert!(detail.rule_class_info.is_none());
        assert_eq!(rows[1]["inputs"][0]["label"], "//visibility:public");
        assert_eq!(rows[2]["value"], false);
        assert_eq!(rows[3]["value"], serde_json::json!([]));
        assert_eq!(rows[4]["value"], serde_json::Value::Null);
    }

    #[test]
    fn keeps_rule_class_location_outputs_and_source_files() {
        let mut r = rule("//app:é");
        r.rule_class = "cc_テスト".to_string();
        r.location = Some("/ws/app/BUILD:b:12:5".to_string());
        r.rule_output = vec!["//app:out.txt".to_string()];
        let bytes = proto::QueryResult {
            target: vec![
                proto::Target {
                    r#type: TargetType::Rule as i32,
                    rule: Some(r),
                    ..Default::default()
                },
                proto::Target {
                    r#type: TargetType::SourceFile as i32,
                    source_file: Some(proto::SourceFile {
                        name: "//app:input.txt".to_string(),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            ],
        }
        .encode_to_vec();
        let parsed = parse_query(&bytes[..]).unwrap();
        assert_eq!(parsed.rules.len(), 1);
        let rule = &parsed.rules[0];
        assert_eq!(rule.label, "//app:é");
        assert_eq!(rule.rule_class, "cc_テスト");
        assert_eq!(rule.location, Some(("/ws/app/BUILD:b".to_string(), 12)));
        assert!(rule.attributes.is_empty());
        assert_eq!(parsed.source_files, ["//app:input.txt"]);
        let detail =
            crate::snapshot::select_detail(parsed, crate::snapshot::Status::Ok, "//app:é").unwrap();
        assert_eq!(detail.rule_output, ["//app:out.txt"]);
    }

    #[test]
    fn package_rows_keep_the_discriminator_and_non_rule_fields() {
        use serde_json::json;
        let bytes = proto::QueryResult {
            target: vec![
                proto::Target {
                    r#type: TargetType::Rule as i32,
                    rule: Some(rule("//p:lib")),
                    ..Default::default()
                },
                proto::Target {
                    r#type: TargetType::SourceFile as i32,
                    source_file: Some(proto::SourceFile {
                        name: "//p:BUILD".into(),
                        package_contains_errors: Some(false),
                        subinclude: vec!["//:defs.bzl".into()],
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                proto::Target {
                    r#type: TargetType::GeneratedFile as i32,
                    generated_file: Some(proto::GeneratedFile {
                        name: "//p:out".into(),
                        generating_rule: "//p:lib".into(),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                proto::Target {
                    r#type: TargetType::PackageGroup as i32,
                    package_group: Some(proto::PackageGroup {
                        name: "//p:friends".into(),
                        contained_package: vec!["//a".into()],
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                proto::Target {
                    r#type: TargetType::EnvironmentGroup as i32,
                    environment_group: Some(proto::EnvironmentGroup {
                        name: "//p:envs".into(),
                        environment: vec!["//p:env".into()],
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            ],
        }
        .encode_to_vec();
        assert_eq!(
            serde_json::to_value(package_targets(&bytes[..]).unwrap()).unwrap(),
            json!([
                {"type":"RULE", "name":"//p:lib", "rule_class":"cc_library"},
                {"type":"SOURCE_FILE","name":"//p:BUILD","package_contains_errors":false,"subinclude":["//:defs.bzl"]},
                {"type":"GENERATED_FILE","name":"//p:out","generating_rule":"//p:lib"},
                {"type":"PACKAGE_GROUP","name":"//p:friends","contained_package":["//a"]},
                {"type":"ENVIRONMENT_GROUP","name":"//p:envs","environment":["//p:env"]},
            ])
        );
    }

    #[test]
    fn rejects_malformed_and_truncated_bytes() {
        assert!(parse_query(&[0x0a, 0x80][..]).is_err());
        let bytes = wrap_rule(rule("//app:main"));
        assert!(parse_query(&bytes[..bytes.len() - 1][..]).is_err());
    }

    #[test]
    fn rejects_unknown_and_inconsistent_target_types() {
        let unknown = proto::QueryResult {
            target: vec![proto::Target {
                r#type: 999,
                ..Default::default()
            }],
        }
        .encode_to_vec();
        assert!(parse_query(&unknown[..]).is_err());

        let mismatched = proto::QueryResult {
            target: vec![proto::Target {
                r#type: TargetType::Rule as i32,
                source_file: Some(proto::SourceFile {
                    name: "//app:f".to_string(),
                    ..Default::default()
                }),
                ..Default::default()
            }],
        }
        .encode_to_vec();
        assert!(parse_query(&mismatched[..]).is_err());

        let missing = proto::QueryResult {
            target: vec![proto::Target {
                r#type: TargetType::Rule as i32,
                ..Default::default()
            }],
        }
        .encode_to_vec();
        assert!(parse_query(&missing[..]).is_err());
    }

    #[test]
    fn rejects_empty_rule_fields_and_unknown_attribute_types() {
        assert!(parse_query(&wrap_rule(rule(""))[..]).is_err());

        let mut classless = rule("//app:main");
        classless.rule_class = String::new();
        assert!(parse_query(&wrap_rule(classless)[..]).is_err());

        let mut r = rule("//app:main");
        r.attribute = vec![proto::Attribute {
            r#type: 999,
            ..attr("bad", AttributeType::Label)
        }];
        assert!(parse_query(&wrap_rule(r)[..]).is_err());

        let mut empty_name = attr("", AttributeType::Label);
        empty_name.string_value = Some("//app:x".to_string());
        let mut r = rule("//app:main");
        r.attribute = vec![empty_name];
        assert!(parse_query(&wrap_rule(r)[..]).is_err());

        let mut empty_label = attr("empty_label", AttributeType::Label);
        empty_label.string_value = Some(String::new());
        let mut r = rule("//app:main");
        r.attribute = vec![empty_label];
        assert!(parse_query(&wrap_rule(r)[..]).is_err());
    }

    #[test]
    fn keeps_selector_list_attributes() {
        let mut r = rule("//app:main");
        r.attribute = vec![attr("select_attr", AttributeType::SelectorList)];
        assert_eq!(
            parse_query(&wrap_rule(r)[..]).unwrap().rules[0].attributes[0].name,
            "select_attr"
        );
    }

    struct Failing;

    impl Read for Failing {
        fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::from(std::io::ErrorKind::BrokenPipe))
        }
    }

    #[test]
    fn read_errors_surface() {
        assert!(parse_query(Failing).is_err());
    }
}

//! Configured-target Bazel reads for the inspector's Configured tab.
//!
//! `config("label", target)` names the target's own configuration under the
//! applied build flags; the same expression feeds the protobuf result,
//! the lite transitions report, and the files list, so retained copies of
//! the same label under other configurations cannot leak in. Each read is
//! one Bazel process — Bazel's default output-base lock applies per process
//! and no workspace lock is held across them.

use crate::protocol::generated::analysis::{Configuration, CqueryResult};
use crate::{query_proto, snapshot};
use prost::Message;
use serde::Serialize;
use std::io::{BufRead, Read};

#[derive(Debug, Serialize)]
pub struct ConfiguredRule {
    pub configuration: Option<Configuration>,
    pub attributes: Vec<snapshot::Attribute>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ConfiguredDep {
    pub attribute: String,
    pub label: String,
    pub transition: String,
    // Split transitions can list multiple destination configurations.
    pub destination: String,
}

#[tracing::instrument(target = "zelith::operations", name = "cquery.outputs_parse", skip_all)]
pub(crate) fn parse_output_paths(input: impl BufRead) -> Result<Vec<String>, String> {
    input
        .lines()
        .filter(|line| !matches!(line, Ok(s) if s.trim().is_empty()))
        .collect::<Result<_, _>>()
        .map_err(|_| "could not read cquery output".to_string())
}

/// Parse the lite transitions report for the single `config()` result:
/// exactly one column-0 header followed by its indented
/// `attr#label#transition` rows. A missing header, a second column-0 line,
/// a row before the header, or a malformed row rejects the whole report;
/// stdout is always drained — dropping the pipe early can fail Bazel.
#[tracing::instrument(
    target = "zelith::operations",
    name = "cquery.transitions_parse",
    skip_all
)]
pub(crate) fn parse_transitions(mut input: impl BufRead) -> Result<Vec<ConfiguredDep>, String> {
    let parsed = parse_transition_section(&mut input);
    if parsed.is_err() {
        std::io::copy(&mut input, &mut std::io::sink())
            .map_err(|_| "could not read cquery output".to_string())?;
    }
    parsed
}

/// Fold the report's non-blank lines: the first must be the column-0
/// header, every later line an indented dependency row.
fn parse_transition_section(input: impl BufRead) -> Result<Vec<ConfiguredDep>, String> {
    const INVALID: &str = "unexpected cquery transitions output for a single target";
    let mut lines = input
        .lines()
        .map(|line| line.map_err(|_| "could not read cquery output".to_string()))
        .filter(|line| !matches!(line, Ok(s) if s.trim().is_empty()));
    let header = lines
        .next()
        .ok_or("cquery transitions output had no target header")??;
    if header.starts_with(char::is_whitespace) || !is_transitions_header(&header) {
        return Err(INVALID.into());
    }
    let mut deps = Vec::new();
    for line in lines {
        let line = line?;
        if !line.starts_with(char::is_whitespace) {
            return Err(INVALID.into());
        }
        deps.push(parse_transition_row(&line).ok_or(INVALID)?);
    }
    Ok(deps)
}

/// A column-0 transitions header ends with the configuration id in
/// parentheses, e.g. `NoTransition -> //app:t (9e6b91e)`. The label and
/// checksum are Bazel's to report; the parser never matches on them.
fn is_transitions_header(line: &str) -> bool {
    line.ends_with(')') && line.contains(" (")
}

/// Keep each edge as printed, including compound transitions and split destinations.
fn parse_transition_row(line: &str) -> Option<ConfiguredDep> {
    let (head, destination) = line.rsplit_once("->")?;
    let (attribute, rest) = head.trim().split_once('#')?;
    let (label, transition) = split_label_transition(rest)?;
    if label.trim().is_empty() {
        return None;
    }
    Some(ConfiguredDep {
        attribute: attribute.to_owned(),
        label: crate::label::normalize(label.trim()),
        transition: transition.trim().to_owned(),
        destination: destination.trim().to_owned(),
    })
}

/// Split `label#transition` where the transition may itself contain `#`
/// inside a Starlark `.bzl` path. The Starlark boundary markers win over
/// the generic last-`#` split so `#` stays intact inside labels.
fn split_label_transition(rest: &str) -> Option<(&str, &str)> {
    for marker in ["#(Starlark transition:", "#Starlark transition:"] {
        if let Some(index) = rest.find(marker) {
            return Some((&rest[..index], &rest[index + 1..]));
        }
    }
    rest.rsplit_once('#')
}

/// Resolve the result's configuration by id, never by position in the dump.
#[tracing::instrument(
    target = "zelith::operations",
    name = "cquery.configuration_parse",
    skip_all
)]
pub(crate) fn parse_configuration(mut input: impl Read) -> Result<ConfiguredRule, String> {
    let mut bytes = Vec::new();
    input
        .read_to_end(&mut bytes)
        .map_err(|e| format!("could not read cquery output: {e}"))?;
    let query = CqueryResult::decode(bytes.as_slice())
        .map_err(|e| format!("could not parse cquery configuration output: {e}"))?;
    let [result] = query
        .results
        .try_into()
        .map_err(|results: Vec<_>| format!("cquery config() returned {} results", results.len()))?;
    let id = result.configuration_id;
    let configuration = if id == 0 {
        None
    } else {
        Some(
            query
                .configurations
                .into_iter()
                .find(|config| config.id == id)
                .ok_or_else(|| format!("cquery config() referenced unknown configuration {id}"))?,
        )
    };
    let target = result.target.ok_or("cquery returned no target")?;
    let attributes = match target.rule {
        Some(rule) => {
            let rule = query_proto::parse_rule(rule)?;
            snapshot::rule_attributes(rule.attributes, rule.info.attribute, &Default::default())
        }
        None => Vec::new(),
    };
    Ok(ConfiguredRule {
        configuration,
        attributes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One `config(label, target)` lite-transitions section in the shape
    /// Bazel reports: a single header plus the target's own dependency
    /// rows.
    const ROOT_TRANSITIONS: &str = "\
NoTransition -> //app:chosen (9e6b91e)
  srcs#//app:input.txt#(null transition) ->
  tools#//app:tool#(exec + (TestTrimmingTransition + ConfigFeatureFlagTaggedTrimmingTransition)) -> f50cc19
  $genrule_setup#@bazel_tools//tools/genrule:genrule-setup.sh#(null transition) ->
";

    #[test]
    fn output_paths_preserve_all_names_in_order() {
        let paths: Vec<_> = (0..25)
            .map(|i| format!("bazel-out/k8/bin/app/out {i}"))
            .collect();
        assert_eq!(
            parse_output_paths(paths.join("\n\n").as_bytes()).unwrap(),
            paths
        );
    }

    #[test]
    fn transitions_keep_attribute_name_and_destination() {
        let deps = parse_transitions(ROOT_TRANSITIONS.as_bytes()).unwrap();
        assert_eq!(deps.len(), 3);
        assert_eq!(deps[0].transition, "(null transition)");
        assert_eq!(deps[1].attribute, "tools");
        assert_eq!(deps[1].destination, "f50cc19");
        assert_eq!(
            deps[1].transition,
            "(exec + (TestTrimmingTransition + ConfigFeatureFlagTaggedTrimmingTransition))"
        );
        assert_eq!(deps[2].attribute, "$genrule_setup");
        assert_eq!(
            deps[2].label,
            "@bazel_tools//tools/genrule:genrule-setup.sh"
        );
    }

    #[test]
    fn transitions_keep_label_hashes_and_split_destinations() {
        let row = parse_transition_row("  deps#@@//pkg:x#y#(Starlark transition:/ws/rules#v2.bzl:4:40 + (TestTrimmingTransition)) -> aaa, bbb").unwrap();
        assert_eq!(row.label, "//pkg:x#y");
        assert_eq!(row.destination, "aaa, bbb");
        assert_eq!(
            row.transition,
            "(Starlark transition:/ws/rules#v2.bzl:4:40 + (TestTrimmingTransition))"
        );
    }

    #[test]
    fn transitions_keep_repeated_rows_and_distinct_attributes() {
        let input = format!(
            "NoTransition -> //app:a (aaa1111)\n  srcs#//app:shared#NoTransition ->\n\n{}",
            "  tools#//app:shared#NoTransition ->\n".repeat(205)
        );
        let deps = parse_transitions(input.as_bytes()).unwrap();
        assert_eq!(deps.len(), 206);
        assert_eq!(deps[0].attribute, "srcs");
        assert_eq!(deps[1].attribute, "tools");
        assert_eq!(deps[1].transition, "NoTransition");
    }

    #[test]
    fn transitions_reject_malformed_or_ambiguous_output() {
        // A second column-0 section, a row before the header, a malformed
        // row, and a non-header first line all reject the report; the
        // diagnostic is fixed and never echoes Bazel's line.
        for input in [
            "NoTransition -> //app:a (aaa1111)\n  deps#//app:x#NoTransition ->\nNoTransition -> //app:b (bbb2222)\n",
            "  deps#//app:x#NoTransition ->\nNoTransition -> //app:a (aaa1111)\n",
            "NoTransition -> //app:a (aaa1111)\n  this is not a row\n",
            "some unexpected output\n  deps#//app:x#NoTransition ->\n",
        ] {
            let error = parse_transitions(input.as_bytes()).unwrap_err();
            assert_eq!(
                error, "unexpected cquery transitions output for a single target",
                "{input:?}"
            );
        }
        // Empty output has no header at all.
        assert_eq!(
            parse_transitions("".as_bytes()).unwrap_err(),
            "cquery transitions output had no target header"
        );
        // A header with no rows is a valid empty dependency list.
        let parsed = parse_transitions("NoTransition -> //app:a (aaa1111)\n".as_bytes()).unwrap();
        assert!(parsed.is_empty());
    }

    #[test]
    fn configuration_keeps_resolved_attributes_and_matches_by_id() {
        use crate::protocol::{generated::analysis::ConfiguredTarget, query};
        let result = ConfiguredTarget {
            configuration_id: 2,
            target: Some(query::Target {
                r#type: query::target::Discriminator::Rule as i32,
                rule: Some(query::Rule {
                    name: "//app:bin".into(),
                    rule_class: "py_binary".into(),
                    attribute: vec![query::Attribute {
                        name: "stamp".into(),
                        r#type: query::attribute::Discriminator::Integer as i32,
                        int_value: Some(-1),
                        ..Default::default()
                    }],
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        let query = CqueryResult {
            results: vec![result],
            configurations: vec![
                Configuration {
                    id: 1,
                    ..Default::default()
                },
                Configuration {
                    id: 2,
                    platform_name: "arm64".into(),
                    mnemonic: "arm64-opt".into(),
                    checksum: "abc".into(),
                    ..Default::default()
                },
            ],
        };
        let data = parse_configuration(query.encode_to_vec().as_slice()).unwrap();
        let config = data.configuration.unwrap();
        assert_eq!(config.platform_name, "arm64");
        assert_eq!(config.mnemonic, "arm64-opt");
        assert_eq!(config.checksum, "abc");
        assert_eq!(data.attributes[0].name, "stamp");
        assert_eq!(
            serde_json::to_value(&data.attributes[0]).unwrap()["value"],
            -1
        );
    }

    #[test]
    fn configuration_handles_null_and_rejects_ambiguity() {
        use crate::protocol::{generated::analysis::ConfiguredTarget, query};
        let mut query = CqueryResult::default();
        let read = |q: &CqueryResult| parse_configuration(q.encode_to_vec().as_slice());
        assert!(read(&query).is_err());
        query.results.push(ConfiguredTarget {
            target: Some(query::Target {
                r#type: query::target::Discriminator::SourceFile as i32,
                ..Default::default()
            }),
            ..Default::default()
        });
        assert!(read(&query).unwrap().configuration.is_none());
        query.results[0].configuration_id = 9;
        assert!(read(&query).is_err());
        query.results.push(ConfiguredTarget::default());
        assert!(read(&query).is_err());
        assert!(parse_configuration(&[0xff][..]).is_err());
    }
}

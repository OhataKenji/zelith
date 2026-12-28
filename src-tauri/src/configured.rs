//! Read a target and its direct dependencies from one cquery protobuf dump.

use crate::protocol::generated::analysis::{Configuration, CqueryResult};
use crate::{query_proto, snapshot};
use prost::Message;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigurationSummary {
    checksum: String,
    mnemonic: String,
    is_tool: bool,
}

impl From<&Configuration> for ConfigurationSummary {
    fn from(config: &Configuration) -> Self {
        Self {
            checksum: config.checksum.clone(),
            mnemonic: config.mnemonic.clone(),
            is_tool: config.is_tool,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ConfiguredInput {
    label: String,
    #[serde(flatten)]
    configuration: ConfigurationSummary,
}

#[derive(Debug, Serialize)]
pub struct ConfiguredTarget {
    pub configuration: Option<Configuration>,
    pub inputs: Vec<ConfiguredInput>,
    pub attributes: Vec<snapshot::Attribute>,
}

/// Resolve the selected target and its inputs by their dump-local configuration IDs.
#[tracing::instrument(target = "zelith::operations", name = "configured.parse", skip_all)]
pub(crate) fn parse_configuration(mut input: impl Read) -> Result<ConfiguredTarget, String> {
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
    let mut configs: HashMap<_, _> = query
        .configurations
        .into_iter()
        .map(|c| (c.id, c))
        .collect();
    let target = result.target.ok_or("cquery returned no target")?;
    let (inputs, attributes) = match target.rule {
        Some(rule) => resolved_rule(rule, &configs)?,
        None => (vec![], vec![]),
    };
    let configuration = match result.configuration_id {
        0 => None,
        id => Some(
            configs
                .remove(&id)
                .ok_or_else(|| format!("cquery config() referenced unknown configuration {id}"))?,
        ),
    };
    Ok(ConfiguredTarget {
        configuration,
        inputs,
        attributes,
    })
}

fn resolved_rule(
    mut rule: crate::protocol::query::Rule,
    configs: &HashMap<u32, Configuration>,
) -> Result<(Vec<ConfiguredInput>, Vec<snapshot::Attribute>), String> {
    let mut inputs = Vec::new();
    let mut sources = HashSet::new();
    for input in std::mem::take(&mut rule.configured_rule_input) {
        let label = crate::label::normalize(input.label());
        if let Some(id) = input.configuration_id {
            let config = configs.get(&id).ok_or("Unknown input configuration")?;
            inputs.push(ConfiguredInput {
                label,
                configuration: config.into(),
            });
        } else {
            sources.insert(label);
        }
    }
    let rule = query_proto::parse_rule(rule)?;
    let attributes = snapshot::rule_attributes(rule.attributes, &sources);
    Ok((inputs, attributes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{generated::analysis, query};

    #[test]
    fn configuration_keeps_resolved_attributes_and_matches_by_id() {
        let result = analysis::ConfiguredTarget {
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
    fn direct_inputs_keep_distinct_configurations_for_the_same_label() {
        let input = |id| query::ConfiguredRuleInput {
            label: Some("@@//:tool".into()),
            configuration_id: id,
            ..Default::default()
        };
        let selected = query::Rule {
            name: "//:app".into(),
            rule_class: "genrule".into(),
            configured_rule_input: vec![input(Some(3)), input(Some(2)), input(None)],
            ..Default::default()
        };
        let instance = analysis::ConfiguredTarget {
            configuration_id: 2,
            target: Some(query::Target {
                rule: Some(selected),
                ..Default::default()
            }),
            ..Default::default()
        };
        let config = |id, checksum: &str| Configuration {
            id,
            checksum: checksum.into(),
            ..Default::default()
        };
        let data = CqueryResult {
            results: vec![instance],
            configurations: vec![config(2, "chosen"), config(3, "tool")],
        }
        .encode_to_vec();

        let rule = parse_configuration(&data[..]).unwrap();
        assert_eq!(rule.configuration.unwrap().checksum, "chosen");
        let inputs: Vec<_> = rule
            .inputs
            .iter()
            .map(|input| (input.label.as_str(), input.configuration.checksum.as_str()))
            .collect();
        assert_eq!(inputs, [("//:tool", "tool"), ("//:tool", "chosen")]);
    }

    #[test]
    fn configuration_handles_null_and_rejects_ambiguity() {
        let mut query = CqueryResult::default();
        let read = |q: &CqueryResult| parse_configuration(q.encode_to_vec().as_slice());
        assert!(read(&query).is_err());
        query.results.push(analysis::ConfiguredTarget {
            target: Some(query::Target {
                r#type: query::target::Discriminator::SourceFile as i32,
                ..Default::default()
            }),
            ..Default::default()
        });
        assert!(read(&query).unwrap().configuration.is_none());
        query.results[0].configuration_id = 9;
        assert!(read(&query).is_err());
        query.results[0].configuration_id = 0;
        query.results.push(query.results[0].clone());
        assert!(read(&query).is_err());
        assert!(parse_configuration(&[0xff][..]).is_err());
    }
}

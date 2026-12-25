//! Redact the Bazel option reports before observing or storing an event.
use super::StoreError;
use super::frame::Frame;
use crate::protocol::bep::{
    BuildEvent, ExecRequestConstructed, OptionsParsed, build_event::Payload, build_event_id::Id,
};
use crate::protocol::generated::blaze::invocation_policy::{
    FlagPolicy, allow_values, disallow_values, flag_policy::Operation,
};
use crate::protocol::generated::command_line::{
    ChunkList, CommandLine, CommandLineSection, Option as Flag, command_line_section::SectionType,
};

const REDACTED: &str = "<REDACTED>";

pub(super) fn redact(frame: Frame<'_>) -> Result<Frame<'_>, StoreError> {
    if matches!(
        frame.message().payload,
        Some(
            Payload::Started(_)
                | Payload::UnstructuredCommandLine(_)
                | Payload::StructuredCommandLine(_)
                | Payload::OptionsParsed(_)
                | Payload::ExecRequest(_)
                | Payload::BuildMetadata(_)
                | Payload::WorkspaceStatus(_)
        )
    ) {
        frame.rewrite(mask_payload)
    } else {
        Ok(frame)
    }
}

fn mask_payload(event: &mut BuildEvent) {
    match &mut event.payload {
        Some(Payload::Started(started)) => {
            if !started.options_description.is_empty() {
                started.options_description = REDACTED.into();
            }
        }
        Some(Payload::UnstructuredCommandLine(line)) => mask_raw_line(&mut line.args),
        Some(Payload::StructuredCommandLine(line)) => {
            command_line(line, event.id.as_ref().and_then(|id| id.id.as_ref()));
        }
        Some(Payload::OptionsParsed(options)) => parsed(options),
        Some(Payload::ExecRequest(request)) => exec_request(request),
        Some(Payload::BuildMetadata(metadata)) => {
            for (key, value) in &mut metadata.metadata {
                redact_metadata(key, value);
            }
        }
        Some(Payload::WorkspaceStatus(status)) => {
            for item in &mut status.item {
                redact_metadata(&item.key, &mut item.value);
            }
        }
        _ => {}
    }
}

fn exec_request(request: &mut ExecRequestConstructed) {
    for variable in &mut request.environment_variable {
        variable.value = REDACTED.as_bytes().to_vec();
    }
    // --run_env==NAME=value also reaches the list of names to unset.
    for name in &mut request.environment_variable_to_clear {
        if name.contains(&b'=') {
            *name = REDACTED.as_bytes().to_vec();
        }
    }
}

fn mask_raw_line(args: &mut Vec<String>) {
    if !args.is_empty() {
        *args = vec![REDACTED.into()];
    }
}

fn is_tool(line: &CommandLine, id: Option<&Id>) -> bool {
    // Bazel uses the "tool" event ID even when a wrapper supplies its own
    // label and sections in a base64-encoded --experimental_tool_command_line.
    line.command_line_label == "tool"
        || matches!(id, Some(Id::StructuredCommandLine(id)) if id.command_line_label == "tool")
}

fn mask_tool(line: &mut CommandLine) {
    line.command_line_label = "tool".into();
    if !line.sections.is_empty() {
        line.sections = vec![CommandLineSection {
            section_type: Some(SectionType::ChunkList(ChunkList {
                chunk: vec![REDACTED.into()],
            })),
            ..Default::default()
        }];
    }
}

fn command_line(line: &mut CommandLine, id: Option<&Id>) {
    if is_tool(line, id) {
        mask_tool(line);
        return;
    }
    for section in &mut line.sections {
        if let Some(SectionType::OptionList(list)) = &mut section.section_type {
            list.option.iter_mut().for_each(redact_flag);
        }
    }
}

fn split_flag(arg: &str) -> Option<(&str, Option<&str>)> {
    let flag = arg.strip_prefix("--")?;
    let Some(end) = flag.find(['=', ' ', '\t']) else {
        return Some((flag, None));
    };
    let (name, rest) = flag.split_at(end);
    let value = rest
        .strip_prefix('=')
        .unwrap_or_else(|| rest.trim_start_matches([' ', '\t']));
    Some((name, Some(value)))
}

fn redact_flag(flag: &mut Flag) {
    // Bazel may use an alias or supply only combined_form for startup options.
    let (spelling, inline) = split_flag(&flag.combined_form).unwrap_or_default();
    let masked = [flag.option_name.as_str(), spelling]
        .into_iter()
        .find_map(|name| {
            let value = masked_value(name, &flag.option_value)
                .or_else(|| inline.and_then(|value| masked_value(name, value)))?;
            Some((name, value))
        });
    if let Some((name, value)) = masked {
        flag.combined_form = format!("--{name}={value}");
        flag.option_value = value;
    }
}

fn parsed(options: &mut OptionsParsed) {
    arguments(&mut options.startup_options);
    arguments(&mut options.explicit_startup_options);
    arguments(&mut options.cmd_line);
    arguments(&mut options.explicit_cmd_line);
    if let Some(policy) = &mut options.invocation_policy {
        policy.flag_policies.iter_mut().for_each(flag_policy);
    }
}

fn arguments(args: &mut Vec<String>) {
    let mut tokens = std::mem::take(args).into_iter().peekable();
    args.reserve(tokens.len());
    while let Some(arg) = tokens.next() {
        let Some((name, inline)) = split_flag(&arg) else {
            args.push(arg);
            continue;
        };
        let value = inline.or_else(|| tokens.peek().map(String::as_str));
        let Some(masked) = value.and_then(|value| masked_value(name, value)) else {
            args.push(arg);
            continue;
        };
        // Store both spellings as --name=value.
        if inline.is_none() {
            tokens.next();
        }
        args.push(format!("--{name}={masked}"));
    }
}

fn flag_policy(policy: &mut FlagPolicy) {
    let Some(name) = &policy.flag_name else {
        return;
    };
    let mask = |value: &mut String| {
        if let Some(masked) = masked_value(name, value) {
            *value = masked;
        }
    };
    match &mut policy.operation {
        Some(Operation::SetValue(set)) => set.flag_value.iter_mut().for_each(mask),
        Some(Operation::AllowValues(allow)) => {
            allow.allowed_values.iter_mut().for_each(mask);
            if let Some(allow_values::ReplacementValue::NewValue(value)) =
                &mut allow.replacement_value
            {
                mask(value);
            }
        }
        Some(Operation::DisallowValues(disallow)) => {
            disallow.disallowed_values.iter_mut().for_each(mask);
            if let Some(disallow_values::ReplacementValue::NewValue(value)) =
                &mut disallow.replacement_value
            {
                mask(value);
            }
        }
        Some(Operation::UseDefault(_)) | None => {}
    }
}

fn masked_value(name: &str, value: &str) -> Option<String> {
    match name {
        "client_env" | "action_env" | "host_action_env" | "repo_env" | "test_env" | "run_env" => {
            let (key, rest) = value.split_once('=')?;
            // =NAME unsets a variable, but =NAME=value may be a mistyped assignment.
            if key.is_empty() {
                return (rest.is_empty() || rest.contains('=')).then(|| REDACTED.into());
            }
            Some(format!("{key}={REDACTED}"))
        }
        "default_override"
        | "invocation_policy"
        | "experimental_tool_command_line"
        // The legacy platform flag is one opaque textproto, not key=value.
        | "remote_default_platform_properties"
        | "google_credentials"
        | "auth_credentials"
        | "tls_client_key"
        | "remote_header"
        | "remote_cache_header"
        | "remote_exec_header"
        | "remote_downloader_header"
        | "bes_header" => Some(REDACTED.into()),
        "remote_default_exec_properties" => {
            let (key, _) = value.split_once('=')?;
            // BuildBuddy matches platform property names case-insensitively.
            let name = key.trim();
            (name.eq_ignore_ascii_case("container-registry-username")
                || name.eq_ignore_ascii_case("container-registry-password"))
                .then(|| format!("{key}={REDACTED}"))
        }
        "host_jvm_args" => {
            let (key, _) = value.split_once('=')?;
            matches!(
                key,
                "-Dhttp.proxyPassword"
                    | "-Dhttps.proxyPassword"
                    | "-Djava.net.socks.password"
                    | "-Djavax.net.ssl.keyStorePassword"
                    | "-Djavax.net.ssl.trustStorePassword"
            )
            .then(|| format!("{key}={REDACTED}"))
        }
        "build_metadata" => {
            let (key, value) = value.split_once('=')?;
            metadata_value(key, value).map(|masked| format!("{key}={masked}"))
        }
        _ => None,
    }
}

fn redact_metadata(key: &str, value: &mut String) {
    if let Some(masked) = metadata_value(key, value) {
        *value = masked;
    }
}

fn metadata_value(key: &str, _value: &str) -> Option<String> {
    (key == "EXPLICIT_COMMAND_LINE").then(|| REDACTED.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::bep;
    use crate::protocol::generated::blaze::invocation_policy::{InvocationPolicy, SetValue};
    use crate::protocol::generated::command_line::OptionList;
    use prost::Message;

    fn redact_event(event: BuildEvent) -> BuildEvent {
        let bytes = event.encode_to_vec();
        let frame = Frame::decode(&bytes).unwrap();
        redact(frame).unwrap().message().clone()
    }

    fn redacted(payload: Payload) -> Payload {
        let event = BuildEvent {
            payload: Some(payload),
            ..Default::default()
        };
        redact_event(event).payload.unwrap()
    }

    #[test]
    fn masks_assignments_in_all_four_option_lists_but_keeps_inherited_names() {
        let mut options = OptionsParsed {
            startup_options: vec!["--client_env=EMPTY=".into()],
            explicit_startup_options: vec!["--invocation_policy=opaque".into()],
            cmd_line: vec![
                "--incompatible_strict_action_env".into(),
                "--repo_env=BOOL=true".into(),
                "--host_action_env=NUMBER=0".into(),
                "--default_override=1:build=--define=OS=mac".into(),
            ],
            explicit_cmd_line: vec![
                "--action_env".into(),
                "TEXT='a=b c'\nnext line".into(),
                "--action_env=INHERIT".into(),
                "--test_env==UNSET".into(),
                "--test_env TEST=1".into(),
                "--run_env=MODE=demo".into(),
                "--experimental_tool_command_line".into(),
                "wrapper --run_env=MODE=demo".into(),
                "--define=OS=mac".into(),
                "--test_arg=--password=demo".into(),
                "--build_metadata=EXPLICIT_COMMAND_LINE=raw=command".into(),
            ],
            ..Default::default()
        };
        parsed(&mut options);
        assert_eq!(options.startup_options, ["--client_env=EMPTY=<REDACTED>"]);
        assert_eq!(
            options.explicit_startup_options,
            ["--invocation_policy=<REDACTED>"]
        );
        assert_eq!(
            options.cmd_line,
            [
                "--incompatible_strict_action_env",
                "--repo_env=BOOL=<REDACTED>",
                "--host_action_env=NUMBER=<REDACTED>",
                "--default_override=<REDACTED>",
            ]
        );
        assert_eq!(
            options.explicit_cmd_line,
            [
                "--action_env=TEXT=<REDACTED>",
                "--action_env=INHERIT",
                "--test_env==UNSET",
                "--test_env=TEST=<REDACTED>",
                "--run_env=MODE=<REDACTED>",
                "--experimental_tool_command_line=<REDACTED>",
                "--define=OS=mac",
                "--test_arg=--password=demo",
                "--build_metadata=EXPLICIT_COMMAND_LINE=<REDACTED>",
            ]
        );
    }

    #[test]
    fn only_plain_names_are_preserved_as_unsets() {
        let mut args = vec![
            "--test_env==KEEP_UNSET".into(),
            "--test_env==TOKEN=demo".into(),
            "--run_env".into(),
            "=TOKEN=demo".into(),
        ];
        arguments(&mut args);
        assert_eq!(
            args,
            [
                "--test_env==KEEP_UNSET",
                "--test_env=<REDACTED>",
                "--run_env=<REDACTED>"
            ]
        );

        let request = Payload::ExecRequest(bep::ExecRequestConstructed {
            environment_variable_to_clear: vec![b"KEEP_UNSET".to_vec(), b"TOKEN=demo".to_vec()],
            ..Default::default()
        });
        let Payload::ExecRequest(request) = redacted(request) else {
            unreachable!()
        };
        assert_eq!(
            request.environment_variable_to_clear,
            [b"KEEP_UNSET".as_slice(), REDACTED.as_bytes()]
        );
    }

    #[test]
    fn separates_flags_from_values_without_trimming_after_equals() {
        let mut args = vec![
            "--build_metadata \t EXPLICIT_COMMAND_LINE=demo".into(),
            "--action_env= LEADING=demo".into(),
        ];
        arguments(&mut args);
        assert_eq!(
            args,
            [
                "--build_metadata=EXPLICIT_COMMAND_LINE=<REDACTED>",
                "--action_env= LEADING=<REDACTED>"
            ]
        );
    }

    #[test]
    fn masks_an_alias_with_a_value_only_in_combined_form() {
        let mut flag = Flag {
            option_name: "action_env".into(),
            combined_form: "--alias  KEY=demo".into(),
            ..Default::default()
        };
        redact_flag(&mut flag);
        assert_eq!(flag.option_value, "KEY=<REDACTED>");
        assert_eq!(flag.combined_form, "--action_env=KEY=<REDACTED>");
    }

    #[test]
    fn masks_both_forms_of_an_option_and_preserves_run_arguments() {
        let mut line = CommandLine {
            command_line_label: "original".into(),
            sections: vec![
                CommandLineSection {
                    section_label: "command options".into(),
                    section_type: Some(SectionType::OptionList(OptionList {
                        option: vec![
                            Flag {
                                option_name: "action_env".into(),
                                option_value: "MODE=demo".into(),
                                combined_form: "--action_env MODE=demo".into(),
                                source: "sample.rc".into(),
                                ..Default::default()
                            },
                            Flag {
                                combined_form: "--invocation_policy=raw-policy".into(),
                                ..Default::default()
                            },
                            Flag {
                                option_name: "google_credentials".into(),
                                combined_form: "--auth_credentials=/tmp/account.json".into(),
                                option_value: "/tmp/account.json".into(),
                                ..Default::default()
                            },
                        ],
                    })),
                },
                CommandLineSection {
                    section_label: "residual".into(),
                    section_type: Some(SectionType::ChunkList(ChunkList {
                        chunk: vec!["//:app".into(), "--action_env=MODE=app".into()],
                    })),
                },
            ],
        };
        let residual = line.sections[1].clone();
        command_line(&mut line, None);
        let Some(SectionType::OptionList(list)) = &line.sections[0].section_type else {
            unreachable!()
        };
        assert_eq!(list.option[0].option_value, "MODE=<REDACTED>");
        assert_eq!(list.option[0].combined_form, "--action_env=MODE=<REDACTED>");
        assert_eq!(list.option[0].source, "sample.rc");
        assert_eq!(
            list.option[1].combined_form,
            "--invocation_policy=<REDACTED>"
        );
        assert_eq!(list.option[2].option_value, REDACTED);
        assert_eq!(
            list.option[2].combined_form,
            "--google_credentials=<REDACTED>"
        );
        assert_eq!(line.sections[1], residual);
    }

    #[test]
    fn tool_event_id_covers_custom_labels_chunks_and_options() {
        let event = BuildEvent {
            id: Some(bep::BuildEventId {
                id: Some(Id::StructuredCommandLine(
                    bep::build_event_id::StructuredCommandLineId {
                        command_line_label: "tool".into(),
                    },
                )),
            }),
            payload: Some(Payload::StructuredCommandLine(CommandLine {
                command_line_label: "wrapper".into(),
                sections: vec![
                    CommandLineSection {
                        section_label: "args".into(),
                        section_type: Some(SectionType::ChunkList(ChunkList {
                            chunk: vec!["--run_env=MODE=demo".into()],
                        })),
                    },
                    CommandLineSection {
                        section_label: "wrapper flags".into(),
                        section_type: Some(SectionType::OptionList(OptionList {
                            option: vec![Flag {
                                option_name: "wrapper_option".into(),
                                option_value: "opaque".into(),
                                ..Default::default()
                            }],
                        })),
                    },
                ],
            })),
            ..Default::default()
        };
        let event = redact_event(event);
        let Some(Payload::StructuredCommandLine(line)) = event.payload else {
            unreachable!()
        };
        assert_eq!(line.command_line_label, "tool");
        assert_eq!(line.sections.len(), 1);
        assert_eq!(
            line.sections[0].section_type,
            Some(SectionType::ChunkList(ChunkList {
                chunk: vec![REDACTED.into()],
            }))
        );
    }

    #[test]
    fn masks_flag_policy_values_without_discarding_other_settings() {
        let set = |name: &str, value: &str| FlagPolicy {
            flag_name: Some(name.into()),
            operation: Some(Operation::SetValue(SetValue {
                flag_value: vec![value.into()],
                ..Default::default()
            })),
            ..Default::default()
        };
        let mut options = OptionsParsed {
            invocation_policy: Some(InvocationPolicy {
                flag_policies: vec![
                    set("test_env", "MODE=local"),
                    set("auth_credentials", "/tmp/account.json"),
                    set("jobs", "8"),
                ],
                ..Default::default()
            }),
            ..Default::default()
        };
        parsed(&mut options);
        assert_eq!(
            options.invocation_policy.unwrap().flag_policies,
            [
                set("test_env", "MODE=<REDACTED>"),
                set("auth_credentials", REDACTED),
                set("jobs", "8"),
            ]
        );
    }

    #[test]
    fn hides_entire_headers_and_only_registry_login_properties() {
        let mut options = OptionsParsed {
            cmd_line: vec![
                "--remote_header=Authorization=Bearer demo".into(),
                "--remote_cache_header=X-Custom=a=b".into(),
                "--remote_exec_header".into(),
                "X-Other=demo".into(),
                "--remote_downloader_header=X-Download=demo".into(),
                "--bes_header X-Build=demo".into(),
                "--remote_default_exec_properties=container-registry-username=alice".into(),
                "--remote_default_exec_properties=container-registry-password=a=b".into(),
                "--remote_default_exec_properties=Container-Registry-Username=demo".into(),
                "--remote_default_exec_properties=CONTAINER-REGISTRY-PASSWORD=demo".into(),
                "--remote_default_exec_properties=Arch=arm64".into(),
            ],
            ..Default::default()
        };
        parsed(&mut options);
        assert_eq!(
            options.cmd_line,
            [
                "--remote_header=<REDACTED>",
                "--remote_cache_header=<REDACTED>",
                "--remote_exec_header=<REDACTED>",
                "--remote_downloader_header=<REDACTED>",
                "--bes_header=<REDACTED>",
                "--remote_default_exec_properties=container-registry-username=<REDACTED>",
                "--remote_default_exec_properties=container-registry-password=<REDACTED>",
                "--remote_default_exec_properties=Container-Registry-Username=<REDACTED>",
                "--remote_default_exec_properties=CONTAINER-REGISTRY-PASSWORD=<REDACTED>",
                "--remote_default_exec_properties=Arch=arm64",
            ]
        );
    }

    #[test]
    fn protects_known_startup_passwords_and_opaque_platform_properties() {
        let mut options = OptionsParsed {
            startup_options: vec![
                "--host_jvm_args=-Dhttp.proxyPassword=demo".into(),
                "--host_jvm_args=-Dhttps.proxyPassword=demo".into(),
                "--host_jvm_args=-Djava.net.socks.password=demo".into(),
                "--host_jvm_args=-Djavax.net.ssl.keyStorePassword=a=b".into(),
                "--host_jvm_args=-Djavax.net.ssl.trustStorePassword=demo".into(),
                "--host_jvm_args=-Duser.language=en".into(),
            ],
            cmd_line: vec![
                "--remote_default_platform_properties=properties:{name:'x' value:'demo'}".into(),
                "--remote_default_exec_properties \t container-registry-password=demo".into(),
            ],
            ..Default::default()
        };
        parsed(&mut options);
        assert_eq!(
            options.startup_options,
            [
                "--host_jvm_args=-Dhttp.proxyPassword=<REDACTED>",
                "--host_jvm_args=-Dhttps.proxyPassword=<REDACTED>",
                "--host_jvm_args=-Djava.net.socks.password=<REDACTED>",
                "--host_jvm_args=-Djavax.net.ssl.keyStorePassword=<REDACTED>",
                "--host_jvm_args=-Djavax.net.ssl.trustStorePassword=<REDACTED>",
                "--host_jvm_args=-Duser.language=en",
            ]
        );
        assert_eq!(
            options.cmd_line,
            [
                "--remote_default_platform_properties=<REDACTED>",
                "--remote_default_exec_properties=container-registry-password=<REDACTED>",
            ]
        );
    }

    #[test]
    fn masks_opaque_command_lines_without_classifying_their_contents() {
        let raw = Payload::UnstructuredCommandLine(bep::UnstructuredCommandLine {
            args: vec!["build".into(), "opaque".into()],
        });
        let Payload::UnstructuredCommandLine(line) = redacted(raw) else {
            unreachable!()
        };
        assert_eq!(line.args, [REDACTED]);

        let report = Payload::BuildMetadata(bep::BuildMetadata {
            metadata: [
                ("EXPLICIT_COMMAND_LINE".into(), "opaque".into()),
                ("BRANCH_NAME".into(), "main".into()),
            ]
            .into(),
        });
        let Payload::BuildMetadata(info) = redacted(report) else {
            unreachable!()
        };
        assert_eq!(info.metadata["EXPLICIT_COMMAND_LINE"], REDACTED);
        assert_eq!(info.metadata["BRANCH_NAME"], "main");
    }

    #[test]
    fn exec_request_preserves_names_and_argv_but_never_environment_bytes() {
        let report = Payload::ExecRequest(bep::ExecRequestConstructed {
            environment_variable: vec![bep::EnvironmentVariable {
                name: b"DATA".to_vec(),
                value: b"binary\xff".to_vec(),
            }],
            argv: vec![b"run".to_vec()],
            ..Default::default()
        });
        let Payload::ExecRequest(request) = redacted(report) else {
            unreachable!()
        };
        assert_eq!(request.environment_variable[0].name, b"DATA");
        assert_eq!(request.environment_variable[0].value, REDACTED.as_bytes());
        assert_eq!(request.argv, [b"run"]);
    }
}

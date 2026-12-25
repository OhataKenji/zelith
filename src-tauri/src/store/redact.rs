//! Redact Bazel reports before observing or storing an event.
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
use std::hash::{BuildHasher, RandomState};
use url::Url;

const REDACTED: &str = "<REDACTED>";

/// One per receipt so parent and child fetch IDs use the same key.
pub(super) struct Redactor {
    fetch_ids: RandomState,
}

impl Redactor {
    pub(super) fn new() -> Self {
        Self {
            fetch_ids: RandomState::new(),
        }
    }

    pub(super) fn redact<'a>(&self, frame: Frame<'a>) -> Result<Frame<'a>, StoreError> {
        if !is_target(frame.message()) {
            return Ok(frame);
        }
        frame.rewrite(|event| {
            mask_fetch_ids(event, &self.fetch_ids);
            mask_payload(event);
        })
    }
}

fn mask_fetch_ids(event: &mut BuildEvent, fetch_ids: &RandomState) {
    for id in event.id.iter_mut().chain(&mut event.children) {
        let Some(Id::Fetch(fetch)) = &mut id.id else {
            continue;
        };
        // Match the parent's reference without merging distinct signed downloads.
        // Insert the tag at the redaction site, never into a literal path component.
        let tag = format!("<REDACTED:{:016x}>", fetch_ids.hash_one(&fetch.url));
        if let Some(masked) = masked_url(&fetch.url, UrlKind::Endpoint, &tag) {
            fetch.url = masked;
        }
    }
}

fn is_target(event: &BuildEvent) -> bool {
    matches!(
        event.payload,
        Some(
            Payload::Started(_)
                | Payload::UnstructuredCommandLine(_)
                | Payload::StructuredCommandLine(_)
                | Payload::OptionsParsed(_)
                | Payload::ExecRequest(_)
                | Payload::BuildMetadata(_)
                | Payload::WorkspaceStatus(_)
        )
    ) || event
        .id
        .iter()
        .chain(&event.children)
        .any(|id| matches!(id.id, Some(Id::Fetch(_))))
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
        "remote_cache"
        | "remote_http_cache"
        | "remote_rest_cache"
        | "remote_bytestream_uri_prefix"
        | "registry"
        | "remote_executor"
        | "experimental_remote_downloader"
        | "remote_downloader"
        | "experimental_remote_output_service"
        | "remote_proxy"
        | "remote_cache_proxy"
        | "bes_backend"
        | "bes_proxy"
        | "bes_results_url" => masked_url(value, UrlKind::Endpoint, REDACTED),
        "module_mirrors" => masked_mirrors(value),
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

fn metadata_value(key: &str, value: &str) -> Option<String> {
    let key = key.trim().to_ascii_uppercase();
    match key
        .strip_prefix("STABLE_")
        .or_else(|| key.strip_prefix("VOLATILE_"))
        .unwrap_or(&key)
    {
        "EXPLICIT_COMMAND_LINE" => Some(REDACTED.into()),
        "REPO_URL"
        | "GIT_URL"
        | "GIT_REPOSITORY_URL"
        | "CI_REPOSITORY_URL"
        | "CIRCLE_REPOSITORY_URL"
        | "BUILDKITE_REPO"
        | "GITHUB_REPOSITORY"
        | "TRAVIS_REPO_SLUG" => masked_url(value, UrlKind::Repository, REDACTED),
        _ => None,
    }
}

enum UrlKind {
    Endpoint,
    Repository,
}

// Bazel splits [registry=]mirror[,mirror...] at the first '=' before
// splitting the list. A delimiter inside credentials must not expose a piece.
fn masked_mirrors(value: &str) -> Option<String> {
    let mut masked = String::with_capacity(value.len());
    let mut mirrors = value;
    if let Some((registry, list)) = value.split_once('=') {
        if registry.contains([',', '?', '#']) {
            return Some(REDACTED.into());
        }
        let url = masked_url(registry, UrlKind::Endpoint, REDACTED);
        masked.push_str(url.as_deref().unwrap_or(registry));
        masked.push('=');
        mirrors = list;
    }
    for (index, mirror) in mirrors.split(',').enumerate() {
        if !mirror.contains("://") && !mirrors.is_empty() {
            return Some(REDACTED.into());
        }
        if index > 0 {
            masked.push(',');
        }
        let url = masked_url(mirror, UrlKind::Endpoint, REDACTED);
        masked.push_str(url.as_deref().unwrap_or(mirror));
    }
    (masked != value || value.contains(REDACTED)).then_some(masked)
}

fn masked_url(value: &str, kind: UrlKind, marker: &str) -> Option<String> {
    if value.is_empty() {
        return None;
    }
    let (endpoint, suffix) = value.split_at(value.find(['?', '#']).unwrap_or(value.len()));
    // An unescaped '?' or '#' in a login makes the apparent host ambiguous.
    if suffix.contains('@') {
        return Some(marker.into());
    }
    let Some(mut masked) = endpoint_without_credentials(endpoint, kind, marker) else {
        return Some(marker.into());
    };
    // A fetch ID needs only one tag, even if several components are hidden.
    let mut next = if masked == endpoint { marker } else { REDACTED };
    if suffix.starts_with('?') {
        masked.push('?');
        masked.push_str(next);
        next = REDACTED;
    }
    if suffix.contains('#') {
        masked.push('#');
        masked.push_str(next);
    }
    // Even an already masked two-token option needs to be stored as one unit.
    (masked != value || value.contains(REDACTED)).then_some(masked)
}

fn bare_authority(endpoint: &str, kind: UrlKind) -> Option<&str> {
    let address = endpoint.strip_prefix("//").unwrap_or(endpoint);
    let (mut authority, path) = address.split_once('/').unwrap_or((address, ""));
    // Only a bare Git address can be user@host:path. Never split a URL
    // at the ':' inside userinfo, or accept two possible logins.
    if matches!(kind, UrlKind::Repository)
        && address == endpoint
        && let Some((user, host_path)) = authority.split_once('@')
    {
        if user.contains(':') || host_path.contains('@') {
            return None;
        }
        authority = authority
            .split_once(':')
            .map_or(authority, |(login, _)| login);
    }
    if path.starts_with('/') {
        return None;
    }
    Url::parse(&format!("https://{authority}")).ok()?;
    Some(authority)
}

// Validate URLs with a scheme, but slice the original so explicit default
// ports, host spelling and escaped paths don't change in Compare.
fn endpoint_without_credentials(endpoint: &str, kind: UrlKind, marker: &str) -> Option<String> {
    if endpoint.contains('\\') || endpoint.contains(char::is_control) {
        return None;
    }
    let (address, authority) = if let Some((scheme, address)) = endpoint.split_once("://") {
        let url = Url::parse(endpoint).ok()?;
        if !url.scheme().eq_ignore_ascii_case(scheme) {
            return None;
        }
        match url.scheme() {
            "file" | "unix" => {}
            "dns" if !address.contains('@') => {}
            "http" | "https" | "grpc" | "grpcs" | "ssh" | "git" | "git+ssh" | "bytestream"
                if url.has_host() && !address.starts_with('/') => {}
            _ => return None,
        }
        (address, address.split('/').next()?)
    } else if endpoint.starts_with("file:/") || endpoint.starts_with("unix:/") {
        return Some(endpoint.into());
    } else {
        (
            endpoint.strip_prefix("//").unwrap_or(endpoint),
            bare_authority(endpoint, kind)?,
        )
    };
    if authority.ends_with(':') {
        return None;
    }
    let Some((userinfo, host)) = authority.rsplit_once('@') else {
        return Some(endpoint.into());
    };
    if host.is_empty() {
        return None;
    }
    let start = endpoint.len() - address.len();
    let mut masked = endpoint.to_owned();
    masked.replace_range(start..start + userinfo.len(), marker);
    Some(masked)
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
        Redactor::new().redact(frame).unwrap().message().clone()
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
    fn masks_both_the_payload_and_child_fetch_urls_in_one_frame() {
        let event = redact_event(BuildEvent {
            children: vec![bep::BuildEventId {
                id: Some(Id::Fetch(bep::build_event_id::FetchId {
                    url: "https://host.example/file?sig=demo".into(),
                    ..Default::default()
                })),
            }],
            payload: Some(Payload::Started(bep::BuildStarted {
                options_description: "--test_env=MODE=demo".into(),
                ..Default::default()
            })),
            ..Default::default()
        });
        let Some(Payload::Started(started)) = event.payload else {
            unreachable!()
        };
        assert_eq!(started.options_description, REDACTED);
        let Some(Id::Fetch(fetch)) = &event.children[0].id else {
            unreachable!()
        };
        assert!(
            fetch
                .url
                .starts_with("https://host.example/file?<REDACTED:")
        );
        assert!(!fetch.url.contains("demo"));
    }

    #[test]
    fn fetch_tags_do_not_replace_literal_markers_in_paths() {
        let fetch = |url: &str| bep::BuildEventId {
            id: Some(Id::Fetch(bep::build_event_id::FetchId {
                url: url.into(),
                ..Default::default()
            })),
        };
        let plain = fetch("https://host.example/<REDACTED>/plain");
        let signed = fetch("https://host.example/<REDACTED>/file?sig=demo#fragment");
        let event = BuildEvent {
            id: Some(signed),
            children: vec![plain.clone()],
            ..Default::default()
        };
        let event = redact_event(event);
        assert_eq!(event.children, [plain]);
        let Some(Id::Fetch(saved)) = event.id.unwrap().id else {
            unreachable!()
        };
        assert!(
            saved
                .url
                .starts_with("https://host.example/<REDACTED>/file?<REDACTED:")
        );
        assert!(saved.url.ends_with(">#<REDACTED>"));
        assert!(!saved.url.contains("demo"));
    }

    #[test]
    fn joins_masked_pairs_even_when_the_url_already_contains_the_marker() {
        let mut args = vec![
            "--registry".into(),
            "https://user@example.org/registry?token=demo".into(),
            "--remote_bytestream_uri_prefix=alice@cache.example/instance".into(),
            "--remote_rest_cache=http://user@example.org".into(),
            "--remote_cache".into(),
            "https://<REDACTED>@cache.example".into(),
            "--jobs=4".into(),
        ];
        arguments(&mut args);
        assert_eq!(
            args,
            [
                "--registry=https://<REDACTED>@example.org/registry?<REDACTED>",
                "--remote_bytestream_uri_prefix=<REDACTED>@cache.example/instance",
                "--remote_rest_cache=http://<REDACTED>@example.org",
                "--remote_cache=https://<REDACTED>@cache.example",
                "--jobs=4",
            ]
        );
    }

    #[test]
    fn preserves_endpoint_spelling_without_leaving_a_second_copy_of_credentials() {
        let mut flag = Flag {
            option_name: "remote_cache".into(),
            option_value: "https://alice:p%40ss@Cache.example:443/a%2Fb?sig=1#part".into(),
            combined_form:
                "--remote_http_cache=https://alice:p%40ss@Cache.example:443/a%2Fb?sig=1#part".into(),
            ..Default::default()
        };
        redact_flag(&mut flag);
        assert_eq!(
            flag.option_value,
            "https://<REDACTED>@Cache.example:443/a%2Fb?<REDACTED>#<REDACTED>"
        );
        assert_eq!(
            flag.combined_form,
            format!("--remote_cache={}", flag.option_value)
        );
    }

    #[test]
    fn masks_the_registry_and_each_mirror_in_both_structured_forms() {
        let urls = "https://login@registry.example=https://one.example/a?key=demo,https://user:demo@two.example/b#part";
        let mut flag = Flag {
            option_name: "module_mirrors".into(),
            option_value: urls.into(),
            combined_form: format!("--module_mirrors={urls}"),
            ..Default::default()
        };
        redact_flag(&mut flag);
        let expected = "https://<REDACTED>@registry.example=https://one.example/a?<REDACTED>,https://<REDACTED>@two.example/b#<REDACTED>";
        assert_eq!(flag.option_value, expected);
        assert_eq!(flag.combined_form, format!("--module_mirrors={expected}"));
    }

    #[test]
    fn masks_mirror_lists_without_exposing_ambiguous_url_parts() {
        let mut args = vec![
            "--module_mirrors=".into(),
            "--module_mirrors=https://registry.example=".into(),
            "--module_mirrors".into(),
            "https://one.example,https://user:demo@two.example/path".into(),
            "--module_mirrors=https://one.example/path?token=demo".into(),
            "--module_mirrors=https://user:123,more@host.example".into(),
        ];
        arguments(&mut args);
        assert_eq!(
            args,
            [
                "--module_mirrors=",
                "--module_mirrors=https://registry.example=",
                "--module_mirrors=https://one.example,https://<REDACTED>@two.example/path",
                "--module_mirrors=<REDACTED>",
                "--module_mirrors=<REDACTED>",
            ]
        );
    }

    #[test]
    fn masks_endpoint_userinfo_but_keeps_safe_options_verbatim() {
        let mut args = vec![
            "--remote_executor=worker@exec.example:443".into(),
            "--bes_backend=grpcs://demo@[::1]:4718".into(),
            "--experimental_remote_downloader=grpcs://proxy.example:443?token=demo".into(),
            "--remote_downloader=grpc://example/path#part".into(),
            "--remote_http_cache=http://demo@cache.example:80".into(),
            "--remote_executor=dns:///host.example:443".into(),
            "--remote_cache=grpc://cache.example/v1/@project".into(),
            "--bes_backend=grpc://127.0.0.1:4718".into(),
            "--bes_proxy=unix:/tmp/demo.sock".into(),
            "--define=URL=https://demo@example.org".into(),
        ];
        arguments(&mut args);
        assert_eq!(
            args,
            [
                "--remote_executor=<REDACTED>@exec.example:443",
                "--bes_backend=grpcs://<REDACTED>@[::1]:4718",
                "--experimental_remote_downloader=grpcs://proxy.example:443?<REDACTED>",
                "--remote_downloader=grpc://example/path#<REDACTED>",
                "--remote_http_cache=http://<REDACTED>@cache.example:80",
                "--remote_executor=dns:///host.example:443",
                "--remote_cache=grpc://cache.example/v1/@project",
                "--bes_backend=grpc://127.0.0.1:4718",
                "--bes_proxy=unix:/tmp/demo.sock",
                "--define=URL=https://demo@example.org",
            ]
        );
    }

    #[test]
    fn removes_git_credentials_in_options_metadata_and_workspace_status() {
        let url = "https://user:demo@git.example/org/repo.git";
        let expected = "https://<REDACTED>@git.example/org/repo.git";
        let mut args = vec![format!("--build_metadata \t repo_url={url}")];
        arguments(&mut args);
        assert_eq!(args, [format!("--build_metadata=repo_url={expected}")]);

        let metadata = Payload::BuildMetadata(bep::BuildMetadata {
            metadata: [
                ("REPO_URL".into(), url.into()),
                ("volatile_Git_URL".into(), url.into()),
                ("OTHER".into(), url.into()),
            ]
            .into(),
        });
        let Payload::BuildMetadata(metadata) = redacted(metadata) else {
            unreachable!()
        };
        assert_eq!(metadata.metadata["REPO_URL"], expected);
        assert_eq!(metadata.metadata["volatile_Git_URL"], expected);
        assert_eq!(metadata.metadata["OTHER"], url);

        let status = Payload::WorkspaceStatus(bep::WorkspaceStatus {
            item: vec![bep::workspace_status::Item {
                key: "Stable_git_url".into(),
                value: "git@Git.example:org/repo@v1.git".into(),
            }],
        });
        let Payload::WorkspaceStatus(status) = redacted(status) else {
            unreachable!()
        };
        assert_eq!(
            status.item[0].value,
            "<REDACTED>@Git.example:org/repo@v1.git"
        );
    }

    #[test]
    fn distinguishes_url_userinfo_from_git_and_local_paths() {
        assert_eq!(
            metadata_value("REPO_URL", "//user@org.example:demo@git.example/repo").as_deref(),
            Some("//<REDACTED>@git.example/repo")
        );
        assert_eq!(
            metadata_value("REPO_URL", "https://user@org.example:demo@git.example/repo").as_deref(),
            Some("https://<REDACTED>@git.example/repo")
        );
        assert_eq!(
            metadata_value("REPO_URL", "git@Host:/srv/repo@v1.git").as_deref(),
            Some("<REDACTED>@Host:/srv/repo@v1.git")
        );
        assert_eq!(
            metadata_value("REPO_URL", "file:///home/dev@example.org/repo.git"),
            None
        );
        // The second '@' could also be part of a password-bearing login.
        assert_eq!(
            metadata_value("REPO_URL", "git@Host:repo@v1.git").as_deref(),
            Some(REDACTED)
        );
    }

    #[test]
    fn malformed_credential_urls_are_masked_wholesale() {
        let mut args = vec![
            "--remote_cache=https://user:demo@[invalid".into(),
            "--build_metadata=CI_REPOSITORY_URL=https://user:demo@".into(),
            "--remote_executor=grpcs:/user:demo@host".into(),
            "--build_metadata=REPO_URL=https//alice:demo@git.example/repo.git".into(),
            "--remote_cache=https:/alice:demo@cache.example/mirror://bucket".into(),
            "--remote_cache=https://demo?x@host/path".into(),
            "--remote_executor=alice:demo?part@host:443".into(),
            "--remote_executor=host:invalid?key=demo".into(),
            "--remote_cache=dns://8.8.8.8/user:demo@host:443".into(),
            "--build_metadata=REPO_URL=https://alice:8080#demo@git.example/org".into(),
            "--build_metadata=REPO_URL=alice:demo@Git.example:repo@v1.git".into(),
            "--build_metadata=REPO_URL=alice@org.example:demo@git.example/repo".into(),
        ];
        arguments(&mut args);
        assert_eq!(
            args,
            [
                "--remote_cache=<REDACTED>",
                "--build_metadata=CI_REPOSITORY_URL=<REDACTED>",
                "--remote_executor=<REDACTED>",
                "--build_metadata=REPO_URL=<REDACTED>",
                "--remote_cache=<REDACTED>",
                "--remote_cache=<REDACTED>",
                "--remote_executor=<REDACTED>",
                "--remote_executor=<REDACTED>",
                "--remote_cache=<REDACTED>",
                "--build_metadata=REPO_URL=<REDACTED>",
                "--build_metadata=REPO_URL=<REDACTED>",
                "--build_metadata=REPO_URL=<REDACTED>",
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

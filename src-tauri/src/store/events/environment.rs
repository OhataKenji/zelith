//! Remove environment values from Bazel's redundant command-line reports.
use crate::protocol::bep::{OptionsParsed, build_event::Payload};
use crate::protocol::generated::command_line::{Option as Flag, command_line_section::SectionType};

const MASK: &str = "[REDACTED]";

#[derive(Clone, Copy)]
enum Value {
    Assignment,
    Override,
    Policy,
}

fn kind(name: &str) -> Option<Value> {
    match name {
        "default_override" => Some(Value::Override),
        // This flag can contain a base64-encoded invocation policy.
        "invocation_policy" => Some(Value::Policy),
        // Boolean switches do not consume the next argument.
        name if name.ends_with("strict_action_env") || name.ends_with("strict_repo_env") => None,
        "env" => Some(Value::Assignment),
        name if name.ends_with("_env") => Some(Value::Assignment),
        _ => None,
    }
}

fn flag(arg: &str) -> Option<(Value, Option<&str>)> {
    let arg = arg.strip_prefix("--")?;
    let mut parts = arg.splitn(2, ['=', ' ', '\t']);
    Some((kind(parts.next()?)?, parts.next()))
}

fn replacement(kind: Value, value: &str) -> Option<String> {
    match kind {
        // NAME alone inherits the variable and contains no value.
        Value::Assignment => Some(format!("{}={MASK}", value.split_once('=')?.0)),
        Value::Policy => Some(MASK.into()),
        // Bazel passes rc options as INDEX:COMMAND=OPTION.
        Value::Override => {
            let (prefix, option) = value.split_once('=')?;
            let masked = redact_override(option)?;
            Some(format!("{prefix}={masked}"))
        }
    }
}

fn redact_override(option: &str) -> Option<String> {
    // A separate rc value arrives as its own override without the flag.
    if !option.starts_with("--") {
        return replacement(Value::Assignment, option);
    }
    let (kind, value) = flag(option)?;
    let value = value?;
    match kind {
        Value::Assignment => Some(format!(
            "{}{}",
            option.strip_suffix(value)?,
            replacement(kind, value)?
        )),
        Value::Policy | Value::Override => Some(MASK.into()),
    }
}

fn redact_args<T: AsRef<[u8]> + From<String>>(args: &mut [T]) {
    let mut pending = None;
    for arg in args {
        let text = String::from_utf8_lossy(arg.as_ref());
        let (kind, value) = match (pending.take(), flag(&text)) {
            (_, Some((kind, Some(value)))) => (kind, value),
            (_, Some((kind, None))) => {
                pending = Some(kind);
                continue;
            }
            (Some(kind), None) => (kind, text.as_ref()),
            (None, None) => continue,
        };
        if let Some(masked) = replacement(kind, value) {
            *arg = format!("{}{masked}", text.strip_suffix(value).unwrap()).into();
        }
    }
}

fn redact_option(option: &mut Flag) {
    let kind = kind(&option.option_name).or_else(|| flag(&option.combined_form).map(|v| v.0));
    if let Some(kind) = kind
        && let Some(masked) = replacement(kind, &option.option_value)
    {
        option.option_value = masked;
    }
    redact_args(std::slice::from_mut(&mut option.combined_form));
}

fn redact_description(description: &mut String) {
    if !description.contains("_env")
        && !description.contains("--env")
        && !description.contains("invocation_policy")
    {
        return;
    }
    // This is human-readable text. Unquoted spaces and newlines make
    // it impossible to identify where an environment value ends.
    *description = MASK.into();
}

fn redact_parsed(options: &mut OptionsParsed) {
    redact_args(&mut options.startup_options);
    redact_args(&mut options.explicit_startup_options);
    redact_args(&mut options.cmd_line);
    redact_args(&mut options.explicit_cmd_line);
    let Some(policy) = &mut options.invocation_policy else {
        return;
    };
    for flag in &mut policy.flag_policies {
        if flag.flag_name.as_deref().and_then(kind).is_some() {
            flag.operation = None;
        }
    }
}

fn redact_line(line: &mut super::CommandLine) {
    for section in &mut line.sections {
        match &mut section.section_type {
            Some(SectionType::OptionList(list)) => list.option.iter_mut().for_each(redact_option),
            Some(SectionType::ChunkList(list)) => redact_args(&mut list.chunk),
            None => {}
        }
    }
}

/// Return whether the event must be re-encoded before writing it.
pub(super) fn redact(payload: Option<&mut Payload>) -> bool {
    match payload {
        Some(Payload::Started(started)) => redact_description(&mut started.options_description),
        Some(Payload::UnstructuredCommandLine(line)) => redact_args(&mut line.args),
        Some(Payload::StructuredCommandLine(line)) => {
            redact_line(line);
        }
        Some(Payload::OptionsParsed(options)) => redact_parsed(options),
        Some(Payload::Action(action)) => redact_args(&mut action.command_line),
        Some(Payload::ExecRequest(request)) => {
            redact_args(&mut request.argv);
            for variable in &mut request.environment_variable {
                variable.value = MASK.as_bytes().to_vec();
            }
        }
        _ => return false,
    }
    true
}

#[cfg(test)]
mod tests {
    use super::redact_args;

    #[test]
    fn handles_split_rc_values_and_boolean_switches() {
        let mut args = [
            "--incompatible_strict_action_env",
            "--client_env=ONE=1",
            "--default_override=0:build=--action_env",
            "--default_override=0:build=TWO=2=3",
            "--default_override=0:build=--define=KEEP=value",
            "--repo_env=EMPTY=",
        ]
        .map(String::from);
        redact_args(&mut args);
        assert_eq!(
            args,
            [
                "--incompatible_strict_action_env",
                "--client_env=ONE=[REDACTED]",
                "--default_override=0:build=--action_env",
                "--default_override=0:build=TWO=[REDACTED]",
                "--default_override=0:build=--define=KEEP=value",
                "--repo_env=EMPTY=[REDACTED]",
            ]
        );
    }
}

//! Redact raw command lines before observing or storing a Bazel event.
use super::StoreError;
use super::frame::Frame;
use crate::protocol::bep::{BuildEvent, build_event::Payload, build_event_id::Id};
use crate::protocol::generated::command_line::{
    ChunkList, CommandLine, CommandLineSection, command_line_section::SectionType,
};

const REDACTED: &str = "<REDACTED>";

pub(super) fn redact(frame: Frame<'_>) -> Result<Frame<'_>, StoreError> {
    let event = frame.message();
    let target = match &event.payload {
        Some(Payload::StructuredCommandLine(line)) => {
            is_tool(line, event.id.as_ref().and_then(|id| id.id.as_ref()))
        }
        Some(
            Payload::Started(_)
            | Payload::UnstructuredCommandLine(_)
            | Payload::BuildMetadata(_)
            | Payload::WorkspaceStatus(_),
        ) => true,
        _ => false,
    };
    if target {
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
        Some(Payload::StructuredCommandLine(line)) => mask_tool(line),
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

fn redact_metadata(key: &str, value: &mut String) {
    if key == "EXPLICIT_COMMAND_LINE" {
        *value = REDACTED.into();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::bep;
    use crate::protocol::generated::command_line::{Option as Flag, OptionList};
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
}

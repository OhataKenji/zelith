use super::events::FRAME_LIMIT;
use super::redact;
use crate::bep;
use crate::protocol::bep::BuildEvent;
use prost::Message;
use std::io::{self, Read, Write};

/// Redact uncompressed length-delimited BEP events and count changed events.
/// Discard the output on error: it can contain only a prefix of the recording.
pub fn redact_recording(mut input: impl Read, mut output: impl Write) -> io::Result<usize> {
    let mut changed = 0;
    let mut first = [0];
    let mut delimiter = Vec::with_capacity(10);
    let mut bytes = Vec::new();
    while input.read(&mut first)? != 0 {
        let length = bep::frame_length(&mut input, first[0])
            .filter(|&len| len <= FRAME_LIMIT as u64)
            .ok_or(io::ErrorKind::InvalidData)?;
        bytes.resize(length as usize, 0);
        input.read_exact(&mut bytes)?;
        changed += usize::from(redact_frame(&mut bytes)?);
        delimiter.clear();
        prost::encoding::encode_varint(bytes.len() as u64, &mut delimiter);
        output.write_all(&delimiter)?;
        output.write_all(&bytes)?;
    }
    Ok(changed)
}

fn redact_frame(bytes: &mut Vec<u8>) -> io::Result<bool> {
    let event = BuildEvent::decode(bytes.as_slice())?;
    let masked = redact::redact(event.clone());
    if event == masked {
        return Ok(false);
    }
    // Prost can drop unknown fields and expand other fields by the same
    // number of bytes. Only rewrite events we can reproduce byte for byte.
    if masked.encoded_len() > FRAME_LIMIT || event.encode_to_vec() != *bytes {
        return Err(io::ErrorKind::InvalidData.into());
    }
    bytes.clear();
    masked.encode(bytes)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::bep::{BuildMetadata, OptionsParsed, build_event::Payload};

    fn options(value: &str) -> BuildEvent {
        BuildEvent {
            payload: Some(Payload::OptionsParsed(OptionsParsed {
                cmd_line: vec![
                    format!("--test_env=TOKEN={value}"),
                    "--test_arg=demo".into(),
                ],
                ..Default::default()
            })),
            ..Default::default()
        }
    }

    #[test]
    fn keeps_unknown_events_and_redacts_options_once() {
        // Length 3, field 100 (varint), value 1.
        let unknown = [3, 0xa0, 0x06, 1];
        let mut input = unknown.to_vec();
        options("demo").encode_length_delimited(&mut input).unwrap();
        let mut output = Vec::new();
        assert_eq!(redact_recording(&input[..], &mut output).unwrap(), 1);
        let mut expected = unknown.to_vec();
        options("<REDACTED>")
            .encode_length_delimited(&mut expected)
            .unwrap();
        assert_eq!(output, expected);
        assert_eq!(redact_recording(&output[..], io::sink()).unwrap(), 0);
    }

    #[test]
    fn refuses_to_drop_unknown_fields_from_changed_events() {
        let event = options("demo");
        let mut input = Vec::new();
        prost::encode_length_delimiter(event.encoded_len() + 3, &mut input).unwrap();
        event.encode(&mut input).unwrap();
        input.extend([0xa0, 0x06, 1]);
        assert!(redact_recording(&input[..], io::sink()).is_err());
    }

    #[test]
    fn accepts_only_reproducible_metadata_order_when_masking() {
        fn entry(key: &str, value: &str) -> Vec<u8> {
            BuildMetadata {
                metadata: [(key.into(), value.into())].into(),
            }
            .encode_to_vec()
        }

        fn frame(entries: Vec<u8>) -> Vec<u8> {
            let mut event = Vec::new();
            prost::encoding::bytes::encode(26, &entries, &mut event);
            let mut frame = Vec::new();
            prost::encode_length_delimiter(event.len(), &mut frame).unwrap();
            frame.extend(event);
            frame
        }

        let branch = entry("BRANCH", "main");
        let command = entry("EXPLICIT_COMMAND_LINE", "demo");
        let sorted = frame([branch.clone(), command.clone()].concat());
        let unsorted = frame([command, branch.clone()].concat());
        let mut output = Vec::new();
        assert_eq!(redact_recording(&sorted[..], &mut output).unwrap(), 1);
        assert_eq!(
            output,
            frame([branch, entry("EXPLICIT_COMMAND_LINE", "<REDACTED>")].concat())
        );
        assert!(redact_recording(&unsorted[..], io::sink()).is_err());
    }

    #[test]
    fn rejects_truncated_frames_and_oversize_lengths() {
        assert!(redact_recording(&[0x80][..], io::sink()).is_err());
        assert!(redact_recording(&[3, 0xa0, 0x06][..], io::sink()).is_err());
        let mut input = Vec::new();
        prost::encode_length_delimiter(FRAME_LIMIT + 1, &mut input).unwrap();
        let error = redact_recording(&input[..], io::sink()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }
}

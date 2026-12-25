//! Keep the original BEP bytes, including unknown protobuf fields, until a rewrite.
use super::{ErrorKind, StoreError, fail};
use crate::protocol::bep::BuildEvent;
use prost::Message;
use std::io::{self, Write};

pub(super) const FRAME_LIMIT: usize = 16 * 1024 * 1024;

pub(super) struct Frame<'a> {
    message: BuildEvent,
    original: Option<&'a [u8]>,
}

impl<'a> Frame<'a> {
    pub(super) fn decode(bytes: &'a [u8]) -> Result<Self, StoreError> {
        if bytes.len() > FRAME_LIMIT {
            return Err(fail(ErrorKind::Invalid));
        }
        let message = BuildEvent::decode(bytes).map_err(|_| fail(ErrorKind::Invalid))?;
        Ok(Self {
            message,
            original: Some(bytes),
        })
    }

    pub(super) fn message(&self) -> &BuildEvent {
        &self.message
    }

    pub(super) fn rewrite(
        mut self,
        edit: impl FnOnce(&mut BuildEvent),
    ) -> Result<Self, StoreError> {
        self.original = None;
        edit(&mut self.message);
        if self.message.encoded_len() > FRAME_LIMIT {
            return Err(fail(ErrorKind::Invalid));
        }
        Ok(self)
    }

    pub(super) fn write_delimited(&self, writer: &mut impl Write) -> io::Result<()> {
        let Some(bytes) = self.original else {
            return writer.write_all(&self.message.encode_length_delimited_to_vec());
        };
        let mut length = Vec::with_capacity(10);
        prost::encoding::encode_varint(bytes.len() as u64, &mut length);
        writer.write_all(&length)?;
        writer.write_all(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::bep::{UnstructuredCommandLine, build_event::Payload};

    #[test]
    fn rewrite_rejects_an_event_that_grows_beyond_the_frame_limit() {
        let frame = Frame::decode(&[]).unwrap();
        let result = frame.rewrite(|event| {
            event.payload = Some(Payload::UnstructuredCommandLine(UnstructuredCommandLine {
                args: vec!["x".repeat(FRAME_LIMIT)],
            }));
        });
        assert!(matches!(
            result,
            Err(StoreError {
                kind: ErrorKind::Invalid
            })
        ));
    }
}

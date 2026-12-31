// Keep upstream generated code untouched by local lint policy. `all` does not
// include the pedantic function-length lint enabled by this crate.
#[allow(clippy::all, clippy::too_many_lines, dead_code)]
pub mod generated {
    include!(concat!(env!("OUT_DIR"), "/bazel_protos.rs"));
}

pub mod bes {
    pub use super::generated::google::devtools::build::v1::*;
}
pub mod bep {
    pub use super::generated::build_event_stream::*;
}
pub mod query {
    pub use super::generated::blaze_query::*;
}

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

// Prost stores enum fields as i32. ProtoJSON keeps unknown numbers intact.
fn serialize_attribute_type<S: serde::Serializer>(
    value: &i32,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    match generated::stardoc_output::AttributeType::try_from(*value) {
        Ok(kind) => serializer.serialize_str(kind.as_str_name()),
        Err(_) => serializer.serialize_i32(*value),
    }
}

fn serialize_miss_reason<S: serde::Serializer>(
    value: &i32,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    match generated::blaze::action_cache_statistics::MissReason::try_from(*value) {
        Ok(reason) => serializer.serialize_str(reason.as_str_name()),
        Err(_) => serializer.serialize_i32(*value),
    }
}

fn serialize_integer_string<S: serde::Serializer>(
    value: &impl std::fmt::Display,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_str(value)
}

// Only format valid google.protobuf.Duration values. Prost's Display takes
// the absolute value of seconds, which can overflow on malformed input.
fn skip_duration(value: &Option<prost_types::Duration>) -> bool {
    value.is_none_or(|d| d.seconds.unsigned_abs() > 315_576_000_000 || d != d.normalized())
}

fn serialize_duration<S: serde::Serializer>(
    value: &Option<prost_types::Duration>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    match value {
        Some(duration) => serializer.collect_str(duration),
        None => serializer.serialize_none(),
    }
}

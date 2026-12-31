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

fn serialize_integer_string<S: serde::Serializer>(
    value: &impl std::fmt::Display,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_str(value)
}

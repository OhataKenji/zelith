fn main() {
    let mut config = tonic_prost_build::Config::new();
    config.protoc_executable(protoc_bin_vendored::protoc_bin_path().expect("bundled protoc"));
    let bazel_proto_root = "proto/bazel";
    let bazel_bep = format!(
        "{bazel_proto_root}/src/main/java/com/google/devtools/build/lib/buildeventstream/proto/build_event_stream.proto"
    );
    let bazel_query = format!("{bazel_proto_root}/src/main/protobuf/analysis_v2.proto");
    let protobuf_include = protoc_bin_vendored::include_path()
        .expect("bundled protobuf includes")
        .to_string_lossy()
        .into_owned();
    let includes = ["proto", bazel_proto_root, protobuf_include.as_str()];
    configure_action_summary(&mut config);
    // Keep the ProtoJSON field names and presence of Bazel's rule_class_info.
    for message in [
        "RuleInfo",
        "AttributeInfo",
        "ProviderNameGroup",
        "OriginKey",
    ] {
        let path = format!(".stardoc_output.{message}");
        config.message_attribute(
            &path,
            r#"#[derive(serde::Serialize)] #[serde(rename_all = "camelCase")]"#,
        );
        config.field_attribute(
            path,
            r#"#[serde(skip_serializing_if = "crate::protocol::is_default")]"#,
        );
    }
    config.field_attribute(
        ".stardoc_output.AttributeInfo.type",
        r#"#[serde(serialize_with = "crate::protocol::serialize_attribute_type")]"#,
    );
    for message in [
        "Attribute",
        "License",
        "FilesetEntry",
        "StringDictEntry",
        "StringListDictEntry",
        "LabelDictUnaryEntry",
        "LabelListDictEntry",
        "LabelKeyedStringDictEntry",
    ] {
        config.message_attribute(
            format!(".blaze_query.{message}"),
            "#[derive(serde::Serialize)]",
        );
    }
    for message in [
        "ActionGraphContainer",
        "Artifact",
        "Action",
        "Target",
        "RuleClass",
        "AspectDescriptor",
        "DepSetOfFiles",
        "Configuration",
        "Fragment",
        "FragmentOptions",
        "Option",
        "KeyValuePair",
        "ParamFile",
        "PathFragment",
    ] {
        config.message_attribute(
            format!(".analysis.{message}"),
            r#"#[derive(serde::Serialize, serde::Deserialize)] #[serde(default, rename_all = "camelCase")]"#,
        );
    }
    config.include_file("bazel_protos.rs");
    tonic_prost_build::configure()
        .compile_with_config(
            config,
            &["proto/bes.proto", &bazel_bep, &bazel_query],
            &includes,
        )
        .expect("compile Bazel protocols");
    tauri_build::build()
}

fn configure_action_summary(config: &mut tonic_prost_build::Config) {
    // Message attributes apply to nested messages as well.
    for message in [
        ".build_event_stream.BuildMetrics.ActionSummary",
        ".blaze.ActionCacheStatistics",
    ] {
        config.message_attribute(
            message,
            r#"#[derive(serde::Serialize)] #[serde(rename_all = "camelCase")]"#,
        );
    }
    // ProtoJSON sends 64-bit integers as strings to preserve precision in JS.
    for field in [
        "ActionSummary.actions_created",
        "ActionSummary.actions_created_not_including_aspects",
        "ActionSummary.actions_executed",
        "ActionSummary.remote_cache_hits",
        "ActionSummary.ActionData.actions_created",
        "ActionSummary.ActionData.actions_executed",
        "ActionSummary.ActionData.first_started_ms",
        "ActionSummary.ActionData.last_ended_ms",
        "ActionCacheStatistics.size_in_bytes",
        "ActionCacheStatistics.save_time_in_ms",
        "ActionCacheStatistics.load_time_in_ms",
        "ActionCacheStatistics.cache_check_semaphore_wait_time_in_ms",
    ] {
        config.field_attribute(
            field,
            r#"#[serde(serialize_with = "crate::protocol::serialize_integer_string")]"#,
        );
    }
    for field in [
        "ActionSummary.ActionData.system_time",
        "ActionSummary.ActionData.user_time",
    ] {
        config.field_attribute(
            field,
            r#"#[serde(skip_serializing_if = "crate::protocol::skip_duration", serialize_with = "crate::protocol::serialize_duration")]"#,
        );
    }
    config.field_attribute(
        "ActionSummary.action_cache_statistics",
        r#"#[serde(skip_serializing_if = "Option::is_none")]"#,
    );
    config.field_attribute(
        "ActionCacheStatistics.MissDetail.reason",
        r#"#[serde(serialize_with = "crate::protocol::serialize_miss_reason")]"#,
    );
}

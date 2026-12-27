fn main() {
    let mut config = tonic_prost_build::Config::new();
    config.protoc_executable(protoc_bin_vendored::protoc_bin_path().expect("bundled protoc"));
    let bazel_proto_root = "proto/bazel";
    let bazel_bep = format!(
        "{bazel_proto_root}/src/main/java/com/google/devtools/build/lib/buildeventstream/proto/build_event_stream.proto"
    );
    let bazel_query = format!("{bazel_proto_root}/src/main/protobuf/analysis_v2.proto");
    let spawn = format!("{bazel_proto_root}/src/main/protobuf/spawn.proto");
    let protobuf_include = protoc_bin_vendored::include_path()
        .expect("bundled protobuf includes")
        .to_string_lossy()
        .into_owned();
    let includes = ["proto", bazel_proto_root, protobuf_include.as_str()];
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
    // Generate serializable Timestamp and Duration types only for execution logs.
    tonic_prost_build::Config::new()
        .protoc_executable(protoc_bin_vendored::protoc_bin_path().expect("bundled protoc"))
        .compile_well_known_types()
        .type_attribute(".", "#[derive(serde::Serialize)]")
        .btree_map(["."])
        .include_file("execution_protos.rs")
        .compile_protos(&[spawn], &includes)
        .expect("compile execution log protocol");
    tauri_build::build()
}

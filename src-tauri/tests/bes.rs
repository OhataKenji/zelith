//! BES protocol and persistence through the public library API.
use prost::Message;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;
use tokio_stream::wrappers::ReceiverStream;
use zelith_lib::{build_event_protocol as bep, build_event_service_protocol as wire};

fn ordered(id: &str, sequence: i64, event: bep::BuildEvent) -> wire::OrderedBuildEvent {
    wire::OrderedBuildEvent {
        stream_id: Some(wire::StreamId {
            build_id: "build".into(),
            invocation_id: id.into(),
            component: 3,
        }),
        sequence_number: sequence,
        event: Some(wire::BuildEvent {
            bazel_event: Some(prost_types::Any {
                type_url: "type.googleapis.com/build_event_stream.BuildEvent".into(),
                value: event.encode_to_vec(),
            }),
            ..Default::default()
        }),
    }
}

fn started(id: &str, workspace: &std::path::Path) -> bep::BuildEvent {
    bep::BuildEvent {
        payload: Some(bep::build_event::Payload::Started(bep::BuildStarted {
            uuid: id.into(),
            workspace_directory: workspace.to_string_lossy().into_owned(),
            command: "build".into(),
            ..Default::default()
        })),
        ..Default::default()
    }
}

#[tokio::test]
async fn grpc_ack_waits_for_eof_and_saved_events() {
    let temp = Temp::new();
    let data = temp.0.join("data");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(zelith_lib::serve_build_events(listener, data.clone()));
    let mut client = wire::publish_build_event_client::PublishBuildEventClient::connect(format!(
        "http://{address}"
    ))
    .await
    .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let (send, receive) = tokio::sync::mpsc::channel(1);
    send.send(wire::PublishBuildToolEventStreamRequest {
        ordered_build_event: Some(ordered(&id, 1, started(&id, &temp.0))),
    })
    .await
    .unwrap();
    let mut response = client
        .publish_build_tool_event_stream(ReceiverStream::new(receive))
        .await
        .unwrap()
        .into_inner();
    assert!(
        tokio::time::timeout(Duration::from_millis(100), response.message())
            .await
            .is_err()
    );
    let last = bep::BuildEvent {
        payload: Some(bep::build_event::Payload::OptionsParsed(
            bep::OptionsParsed {
                explicit_cmd_line: vec![
                    "--action_env=MODE=sample-value".into(),
                    "--test_env==FOO=sample-value".into(),
                    "--test_env==UNSET".into(),
                    "--google_credentials=/tmp/sample-value.json".into(),
                    "--tls_client_key".into(),
                    "/tmp/sample-value.key".into(),
                    "--bes_header=x-demo=sample-value".into(),
                    "--remote_default_exec_properties=Container-Registry-Password=sample-value"
                        .into(),
                    "--remote_cache=grpcs://sample-value@cache.example".into(),
                    "--remote_executor=https:/alice:sample-value@host/mirror://bucket".into(),
                    "--module_mirrors=https://user:sample-value@mirror.example/root".into(),
                    "--jobs=4".into(),
                ],
                ..Default::default()
            },
        )),
        last_message: true,
        ..Default::default()
    };
    send.send(wire::PublishBuildToolEventStreamRequest {
        ordered_build_event: Some(ordered(&id, 2, last)),
    })
    .await
    .unwrap();
    drop(send);
    assert_eq!(
        response.message().await.unwrap().unwrap().sequence_number,
        1
    );
    let record = zelith_lib::read_invocation_record(&data, &temp.0, &id).unwrap();
    assert_eq!(record.cmd.as_deref(), Some("build"));
    assert_eq!(record.exit_code, None);
    assert_eq!(
        response.message().await.unwrap().unwrap().sequence_number,
        2
    );
    assert!(response.message().await.unwrap().is_none());
    let file = zelith_lib::open_invocation_artifact(&data, &temp.0, &id, "bep.binpb.zst").unwrap();
    let bytes = zstd::stream::decode_all(file).unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("sample-value"));
    let mut frames = bytes.as_slice();
    bep::BuildEvent::decode_length_delimited(&mut frames).unwrap();
    let last = bep::BuildEvent::decode_length_delimited(&mut frames).unwrap();
    let Some(bep::build_event::Payload::OptionsParsed(options)) = last.payload else {
        panic!("expected the final options event");
    };
    assert_eq!(
        options.explicit_cmd_line,
        [
            "--action_env=MODE=<REDACTED>",
            "--test_env=<REDACTED>",
            "--test_env==UNSET",
            "--google_credentials=<REDACTED>",
            "--tls_client_key=<REDACTED>",
            "--bes_header=<REDACTED>",
            "--remote_default_exec_properties=Container-Registry-Password=<REDACTED>",
            "--remote_cache=grpcs://<REDACTED>@cache.example",
            "--remote_executor=<REDACTED>",
            "--module_mirrors=https://<REDACTED>@mirror.example/root",
            "--jobs=4",
        ]
    );
    assert!(last.last_message && frames.is_empty());
    assert_eq!(
        zelith_lib::list_invocation_records(&data, &temp.0, &[])
            .unwrap()
            .len(),
        1
    );
    assert!(!data.join("invocations").join(&id).join("log.txt").exists());
    server.abort();
}

type EventClient =
    wire::publish_build_event_client::PublishBuildEventClient<tonic::transport::Channel>;
type EventSender = tokio::sync::mpsc::Sender<wire::PublishBuildToolEventStreamRequest>;
type EventStream = tonic::Streaming<wire::PublishBuildToolEventStreamResponse>;

async fn admit_stream(client: &mut EventClient) -> (EventSender, EventStream) {
    loop {
        let (send, receive) =
            tokio::sync::mpsc::channel::<wire::PublishBuildToolEventStreamRequest>(1);
        match client
            .publish_build_tool_event_stream(ReceiverStream::new(receive))
            .await
        {
            Ok(response) => return (send, response.into_inner()),
            Err(status) if status.code() == tonic::Code::ResourceExhausted => {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            Err(status) => panic!("unexpected stream error: {status}"),
        }
    }
}

#[tokio::test]
async fn grpc_stream_capacity_rejects_excess_and_readmits_after_close() {
    let temp = Temp::new();
    let data = temp.0.join("data");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(zelith_lib::serve_build_events(listener, data.clone()));
    let mut client = wire::publish_build_event_client::PublishBuildEventClient::connect(format!(
        "http://{address}"
    ))
    .await
    .unwrap();
    // The public helper always serves 32 streams; the env knob only affects
    // the internal configuration path, so this fixture stays hermetic.
    let capacity = 32;
    let mut streams = Vec::new();
    for _ in 0..capacity {
        let (send, receive) =
            tokio::sync::mpsc::channel::<wire::PublishBuildToolEventStreamRequest>(1);
        let stream = client
            .publish_build_tool_event_stream(ReceiverStream::new(receive))
            .await
            .unwrap()
            .into_inner();
        streams.push((send, stream));
    }
    let (send, receive) = tokio::sync::mpsc::channel(1);
    let rejected = tokio::time::timeout(
        Duration::from_secs(5),
        client.publish_build_tool_event_stream(ReceiverStream::new(receive)),
    )
    .await
    .expect("excess stream was not rejected promptly")
    .expect_err("excess stream was admitted");
    assert_eq!(rejected.code(), tonic::Code::ResourceExhausted);
    drop(streams.pop());
    drop(send);
    let admitted = tokio::time::timeout(Duration::from_secs(5), admit_stream(&mut client))
        .await
        .expect("a freed permit was never readmitted");
    streams.push(admitted);
    server.abort();
}

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("zelith-bes-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

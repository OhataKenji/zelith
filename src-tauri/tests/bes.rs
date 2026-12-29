//! BES protocol and persistence through the public library API.
use prost::Message;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;
use tokio_stream::wrappers::ReceiverStream;
use zelith_lib::{build_event_protocol as bep, build_event_service_protocol as wire};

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

struct EventFixture {
    temp: Temp,
    data: PathBuf,
    client: EventClient,
    server: tokio::task::JoinHandle<Result<(), tonic::transport::Error>>,
}

impl EventFixture {
    async fn new() -> Self {
        let temp = Temp::new();
        let data = temp.0.join("data");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(zelith_lib::serve_build_events(listener, data.clone()));
        let client = EventClient::connect(format!("http://{address}"))
            .await
            .unwrap();
        Self {
            temp,
            data,
            client,
            server,
        }
    }

    async fn start_stream(&mut self, id: &str) -> (EventSender, EventStream) {
        let (send, receive) = tokio::sync::mpsc::channel(1);
        send_event(&send, id, 1, started(id, &self.temp.0)).await;
        let response = self
            .client
            .publish_build_tool_event_stream(ReceiverStream::new(receive))
            .await
            .unwrap()
            .into_inner();
        (send, response)
    }

    async fn wait_for_started(&self, id: &str) {
        wait_for_bes(
            || zelith_lib::read_invocation_record(&self.data, &self.temp.0, id).is_ok(),
            "BES did not publish the Started record",
        )
        .await;
    }

    fn saved_events(&self, id: &str) -> Vec<u8> {
        let file =
            zelith_lib::open_invocation_artifact(&self.data, &self.temp.0, id, "bep.binpb.zst")
                .unwrap();
        zstd::stream::decode_all(file).unwrap()
    }
}

impl Drop for EventFixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn send_event(send: &EventSender, id: &str, sequence: i64, event: bep::BuildEvent) {
    let event = wire::BuildEvent {
        bazel_event: Some(prost_types::Any {
            type_url: "type.googleapis.com/build_event_stream.BuildEvent".into(),
            value: event.encode_to_vec(),
        }),
        ..Default::default()
    };
    send_ordered_event(send, id, sequence, event).await;
}

async fn send_ordered_event(send: &EventSender, id: &str, sequence: i64, event: wire::BuildEvent) {
    send.send(wire::PublishBuildToolEventStreamRequest {
        ordered_build_event: Some(wire::OrderedBuildEvent {
            stream_id: Some(wire::StreamId {
                build_id: "build".into(),
                invocation_id: id.into(),
                component: 3,
            }),
            sequence_number: sequence,
            event: Some(event),
        }),
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn grpc_ack_covers_the_transport_end_marker_and_saved_events() {
    tokio::time::timeout(Duration::from_secs(10), check_ack_after_save())
        .await
        .expect("BES exchange did not finish");
}

async fn check_ack_after_save() {
    let mut fixture = EventFixture::new().await;
    let id = uuid::Uuid::new_v4().to_string();
    let (send, mut response) = fixture.start_stream(&id).await;
    let (finished, last) = send_final_events(&fixture, &id, &send).await;
    send_ordered_event(&send, &id, 4, component_stream_finished()).await;
    drop(send);

    assert_ack(&mut response, 1).await;
    assert_saved_completion(&fixture, &id, finished, last);
    assert_remaining_acks(&mut response).await;
}

fn component_stream_finished() -> wire::BuildEvent {
    // Bazel sends this envelope after the last BEP payload.
    wire::BuildEvent {
        component_stream_finished: Some(wire::StreamFinished { r#type: 1 }), // FINISHED
        ..Default::default()
    }
}

#[tokio::test]
async fn grpc_rejects_a_malformed_request_after_end_markers() {
    tokio::time::timeout(Duration::from_secs(10), check_request_after_end_markers())
        .await
        .expect("BES exchange did not finish");
}

async fn check_request_after_end_markers() {
    let mut fixture = EventFixture::new().await;
    let id = uuid::Uuid::new_v4().to_string();
    let (send, mut response) = fixture.start_stream(&id).await;
    let mut finished = finished_event();
    finished.last_message = true;
    send_event(&send, &id, 2, finished).await;
    send_ordered_event(&send, &id, 3, component_stream_finished()).await;
    send.send(wire::PublishBuildToolEventStreamRequest::default())
        .await
        .unwrap();

    let status = response
        .message()
        .await
        .expect_err("the malformed request must fail before any ACK");
    assert_eq!(status.code(), tonic::Code::InvalidArgument);
    drop(send);
}

async fn assert_remaining_acks(response: &mut EventStream) {
    assert_ack(response, 2).await;
    assert_ack(response, 3).await;
    assert_ack(response, 4).await;
    assert!(response.message().await.unwrap().is_none());
}

async fn send_final_events(
    fixture: &EventFixture,
    id: &str,
    send: &EventSender,
) -> (bep::BuildEvent, bep::BuildEvent) {
    fixture.wait_for_started(id).await;
    let finished = finished_event();
    send_event(send, id, 2, finished.clone()).await;

    // Processing BuildToolLogs copies this temporary execution log and removes its source.
    let path = fixture
        .temp
        .0
        .join("zelith_tmp_bazel_compact_exec_log.binpb.zst");
    fs::write(&path, b"sample execution log").unwrap();
    let last = bep::BuildEvent {
        payload: Some(bep::build_event::Payload::BuildToolLogs(
            bep::BuildToolLogs {
                log: vec![bep::File {
                    name: "execution_log.binpb.zst".into(),
                    file: Some(bep::file::File::Uri(
                        url::Url::from_file_path(&path).unwrap().into(),
                    )),
                    ..Default::default()
                }],
            },
        )),
        last_message: true,
        ..Default::default()
    };
    send_event(send, id, 3, last.clone()).await;
    wait_for_bes(
        || !path.try_exists().unwrap(),
        "BES did not consume the final BuildToolLogs event",
    )
    .await;
    (finished, last)
}

async fn wait_for_bes(ready: impl Fn() -> bool, message: &str) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !ready() {
        assert!(tokio::time::Instant::now() < deadline, "{message}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn finished_event() -> bep::BuildEvent {
    bep::BuildEvent {
        payload: Some(bep::build_event::Payload::Finished(bep::BuildFinished {
            exit_code: Some(bep::build_finished::ExitCode {
                code: 7,
                ..Default::default()
            }),
            ..Default::default()
        })),
        ..Default::default()
    }
}

async fn assert_ack(response: &mut EventStream, sequence: i64) {
    assert_eq!(
        response
            .message()
            .await
            .unwrap()
            .unwrap_or_else(|| panic!("missing ACK for sequence {sequence}"))
            .sequence_number,
        sequence
    );
}

fn assert_saved_completion(
    fixture: &EventFixture,
    id: &str,
    finished: bep::BuildEvent,
    last: bep::BuildEvent,
) {
    let bytes = fixture.saved_events(id);
    let mut frames = bytes.as_slice();
    assert_eq!(
        bep::BuildEvent::decode_length_delimited(&mut frames).unwrap(),
        started(id, &fixture.temp.0)
    );
    assert_eq!(
        bep::BuildEvent::decode_length_delimited(&mut frames).unwrap(),
        finished
    );
    assert_eq!(
        bep::BuildEvent::decode_length_delimited(&mut frames).unwrap(),
        last
    );
    assert!(frames.is_empty());
    let record = zelith_lib::read_invocation_record(&fixture.data, &fixture.temp.0, id).unwrap();
    assert_eq!(record.cmd.as_deref(), Some("build"));
    assert_eq!(record.exit_code, Some(7));
}

#[tokio::test]
async fn grpc_does_not_acknowledge_a_failed_final_save() {
    tokio::time::timeout(Duration::from_secs(10), check_failed_final_save())
        .await
        .expect("BES exchange did not finish");
}

async fn check_failed_final_save() {
    let mut fixture = EventFixture::new().await;
    let id = uuid::Uuid::new_v4().to_string();
    let (send, mut response) = fixture.start_stream(&id).await;
    send_final_events(&fixture, &id, &send).await;

    // The last BEP event was consumed. Reject the database open for the final save.
    let conn = rusqlite::Connection::open(fixture.data.join("zelith.db")).unwrap();
    conn.pragma_update(None, "user_version", i32::MAX).unwrap();
    drop(conn);
    drop(send);

    let status = response
        .message()
        .await
        .expect_err("failed final save must be the first response");
    assert_eq!(status.code(), tonic::Code::Unavailable);
}

#[tokio::test]
async fn grpc_redacts_invocation_options_before_saving_events() {
    tokio::time::timeout(Duration::from_secs(10), check_saved_redaction())
        .await
        .expect("BES exchange did not finish");
}

async fn check_saved_redaction() {
    let mut fixture = EventFixture::new().await;
    let id = uuid::Uuid::new_v4().to_string();
    let (send, mut response) = fixture.start_stream(&id).await;
    let last = bep::BuildEvent {
        payload: Some(bep::build_event::Payload::OptionsParsed(
            bep::OptionsParsed {
                explicit_cmd_line: vec![
                    "--action_env=MODE=sample-value".into(),
                    "--test_env==FOO=sample-value".into(),
                    "--test_env==UNSET".into(),
                    "--google_credentials=/tmp/sample-value.json".into(),
                    "--tls_client_key=/tmp/sample-value.key".into(),
                    "--bes_header=x-demo=sample-value".into(),
                    "--remote_default_exec_properties=Container-Registry-Password=sample-value"
                        .into(),
                    "--remote_cache=grpcs://sample-value@cache.example?region=east#cache".into(),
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
    send_event(&send, &id, 2, last).await;
    drop(send);
    while response.message().await.unwrap().is_some() {}
    assert_saved_options(&fixture, &id);
}

fn assert_saved_options(fixture: &EventFixture, id: &str) {
    let bytes = fixture.saved_events(id);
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
            "--remote_cache=grpcs://<REDACTED>@cache.example?region=east#cache",
            "--remote_executor=<REDACTED>",
            "--module_mirrors=<REDACTED>",
            "--jobs=4",
        ]
    );
    assert!(last.last_message && frames.is_empty());
    let records = zelith_lib::list_invocation_records(&fixture.data, &fixture.temp.0, &[]).unwrap();
    assert_eq!(records.len(), 1);
    assert!(
        !fixture
            .data
            .join("invocations")
            .join(id)
            .join("log.txt")
            .exists()
    );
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
    let mut client = EventClient::connect(format!("http://{address}"))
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

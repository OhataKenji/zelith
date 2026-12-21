//! Development-only tracing subscriber and OTLP export lifecycle.
//! https://docs.rs/tracing-opentelemetry/latest/tracing_opentelemetry/#examples

use opentelemetry::KeyValue;
use opentelemetry::trace::TracerProvider;
use opentelemetry_http::{Bytes, HttpClient, HttpError, Request, Response};
use opentelemetry_otlp::{Protocol, RetryPolicy, WithExportConfig, WithHttpConfig};
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::trace::SdkTracerProvider;
use std::time::Duration;
use tauri::Manager;
use tracing_subscriber::Layer;
use tracing_subscriber::layer::SubscriberExt;

const EXPORT_TIMEOUT: Duration = Duration::from_millis(750);

#[derive(Debug)]
struct TraceHttpClient(reqwest::blocking::Client);

#[async_trait::async_trait]
impl HttpClient for TraceHttpClient {
    async fn send_bytes(&self, mut request: Request<Bytes>) -> Result<Response<Bytes>, HttpError> {
        // The exporter imports ambient OTLP credentials even with an explicit endpoint.
        request.headers_mut().clear();
        request
            .headers_mut()
            .insert("content-type", "application/x-protobuf".parse()?);
        self.0.send_bytes(request).await
    }
}

pub fn init(app: &tauri::App) {
    if let Some(provider) = from_env() {
        app.manage(provider);
    }
}

pub fn shutdown(app: &tauri::AppHandle) {
    if let Some(provider) = app.try_state::<SdkTracerProvider>() {
        let _ = provider.shutdown_with_timeout(Duration::from_secs(1));
    }
}

fn from_env() -> Option<SdkTracerProvider> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let endpoint = std::env::var("ZELITH_OTLP_ENDPOINT").ok()?;
    let provider = provider(&endpoint).or_else(|| {
        // Exporter errors may contain the endpoint or credentials.
        log::warn!("development tracing disabled: invalid OTLP configuration");
        None
    })?;
    tracing::subscriber::set_global_default(subscriber(&provider)).ok()?;
    Some(provider)
}

// Export only Zelith's explicit operation instrumentation, never dependency events.
fn subscriber(provider: &SdkTracerProvider) -> impl tracing::Subscriber + Send + Sync + 'static {
    let layer = tracing_opentelemetry::layer()
        .with_tracer(provider.tracer("zelith"))
        .with_location(false)
        .with_threads(false)
        .with_target(false)
        .with_level(false)
        .with_tracked_inactivity(false)
        .with_context_activation(false)
        .with_filter(tracing_subscriber::filter::filter_fn(|metadata| {
            // Tauri's per-command `ipc::request::run` span is created inside
            // the invoke handler but entered while the runtime polls the
            // command; including it is what lets async command spans resolve
            // their parent chain up to the invoking frontend trace.
            metadata.is_span()
                && (metadata.target() == "zelith::operations"
                    || metadata.name() == "ipc::request::run")
        }));
    tracing_subscriber::registry().with(layer)
}

fn provider(base: &str) -> Option<SdkTracerProvider> {
    let endpoint = trace_endpoint(base)?;
    // Blocking reqwest clients must be constructed outside a Tokio context.
    let client = std::thread::Builder::new()
        .spawn(|| {
            reqwest::blocking::Client::builder()
                .timeout(EXPORT_TIMEOUT)
                .redirect(reqwest::redirect::Policy::none())
                .build()
        })
        .ok()?
        .join()
        .ok()?
        .ok()?;
    let exporter = opentelemetry_otlp::SpanExporter::builder()
        .with_http()
        .with_http_client(TraceHttpClient(client))
        .with_endpoint(endpoint)
        .with_protocol(Protocol::HttpBinary)
        .with_timeout(EXPORT_TIMEOUT)
        .with_retry_policy(RetryPolicy::default().with_max_retries(0))
        .build()
        .ok()?;
    Some(
        SdkTracerProvider::builder()
            .with_id_generator(FrontendAwareIdGenerator)
            .with_batch_exporter(exporter)
            .with_sampler(opentelemetry_sdk::trace::Sampler::AlwaysOn)
            // Do not read resource attributes from the developer's environment.
            .with_resource(
                Resource::builder_empty()
                    .with_service_name("zelith-dev")
                    .with_attribute(KeyValue::new("service.version", env!("CARGO_PKG_VERSION")))
                    .build(),
            )
            .build(),
    )
}

fn trace_endpoint(base: &str) -> Option<String> {
    let mut url = url::Url::parse(base).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.set_path(&format!("{}/v1/traces", url.path().trim_end_matches('/')));
    Some(url.into())
}

/// Run blocking work while keeping the caller's active tracing span as parent.
pub async fn spawn_blocking<F, R>(f: F) -> Result<R, tauri::Error>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let span = tracing::Span::current();
    tauri::async_runtime::spawn_blocking(move || span.in_scope(f)).await
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendSpan {
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub name: String,
    pub start_time: (u64, u32),
    pub end_time: (u64, u32),
    pub status: FrontendSpanStatus,
    #[serde(default)]
    pub attributes: Vec<FrontendAttribute>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontendSpanStatus {
    Unset,
    Ok,
    Error,
}

#[derive(Debug, serde::Deserialize)]
pub struct FrontendAttribute {
    pub key: String,
    pub value: FrontendValue,
}

#[derive(Debug, serde::Deserialize)]
#[serde(untagged)]
pub enum FrontendValue {
    Bool(bool),
    Int(i64),
    Float(f64),
    String(String),
}

// The SDK derives span and root trace ids from its generator, so
// re-exported frontend spans keep their exact frontend ids through a
// thread-local override scoped to each synthetic span build.
thread_local! {
    static FRONTEND_IDS: std::cell::Cell<Option<(opentelemetry::TraceId, opentelemetry::SpanId)>> =
        const { std::cell::Cell::new(None) };
}

#[derive(Debug, Default)]
struct FrontendAwareIdGenerator;

impl opentelemetry_sdk::trace::IdGenerator for FrontendAwareIdGenerator {
    fn new_trace_id(&self) -> opentelemetry::TraceId {
        FRONTEND_IDS.with(|ids| match ids.get() {
            Some((trace_id, _)) => trace_id,
            None => opentelemetry_sdk::trace::RandomIdGenerator::default().new_trace_id(),
        })
    }

    fn new_span_id(&self) -> opentelemetry::SpanId {
        FRONTEND_IDS.with(|ids| match ids.get() {
            Some((_, span_id)) => span_id,
            None => opentelemetry_sdk::trace::RandomIdGenerator::default().new_span_id(),
        })
    }
}

const MAX_FRONTEND_SPANS: usize = 256;
const MAX_FRONTEND_ATTRS: usize = 16;
const MAX_STR_LEN: usize = 128;

fn frontend_time((secs, nanos): (u64, u32)) -> Option<std::time::SystemTime> {
    if nanos >= 1_000_000_000 {
        return None;
    }
    std::time::SystemTime::UNIX_EPOCH.checked_add(Duration::new(secs, nanos))
}

fn bounded_str(value: String) -> String {
    value.chars().take(MAX_STR_LEN).collect()
}

fn frontend_value(value: FrontendValue) -> opentelemetry::Value {
    match value {
        FrontendValue::Bool(value) => opentelemetry::Value::Bool(value),
        FrontendValue::Int(value) => opentelemetry::Value::I64(value),
        FrontendValue::Float(value) => opentelemetry::Value::F64(value),
        FrontendValue::String(value) => opentelemetry::Value::String(bounded_str(value).into()),
    }
}

fn record_frontend_span(
    tracer: &opentelemetry_sdk::trace::SdkTracer,
    span: FrontendSpan,
) -> Option<()> {
    use opentelemetry::trace::{
        Span as _, SpanContext, TraceContextExt, TraceFlags, TraceState, Tracer,
    };

    if span.name.is_empty() {
        return None;
    }
    let trace_id = opentelemetry::TraceId::from_hex(&span.trace_id).ok()?;
    let span_id = opentelemetry::SpanId::from_hex(&span.span_id).ok()?;
    let start_time = frontend_time(span.start_time)?;
    let end_time = frontend_time(span.end_time)?;
    let attributes: Vec<KeyValue> = span
        .attributes
        .into_iter()
        .take(MAX_FRONTEND_ATTRS)
        .map(|attribute| KeyValue::new(bounded_str(attribute.key), frontend_value(attribute.value)))
        .collect();
    let builder = opentelemetry::trace::SpanBuilder::from_name(bounded_str(span.name))
        .with_start_time(start_time)
        .with_attributes(attributes);
    let parent = span
        .parent_span_id
        .as_deref()
        .and_then(|parent| opentelemetry::SpanId::from_hex(parent).ok())
        .map(|parent| {
            SpanContext::new(
                trace_id,
                parent,
                TraceFlags::SAMPLED,
                true,
                TraceState::default(),
            )
        });
    let context = match parent {
        Some(parent) => opentelemetry::Context::new().with_remote_span_context(parent),
        None => opentelemetry::Context::new(),
    };
    FRONTEND_IDS.with(|ids| ids.set(Some((trace_id, span_id))));
    let mut otel_span = tracer.build_with_context(builder, &context);
    FRONTEND_IDS.with(|ids| ids.set(None));
    match span.status {
        FrontendSpanStatus::Ok => otel_span.set_status(opentelemetry::trace::Status::Ok),
        // Never leak the frontend's error text into the exported status.
        FrontendSpanStatus::Error => otel_span.set_status(opentelemetry::trace::Status::error("")),
        FrontendSpanStatus::Unset => {}
    }
    opentelemetry::trace::Span::end_with_timestamp(&mut otel_span, end_time);
    Some(())
}

/// Re-export spans the frontend serialized over IPC, bounded so a broken or
/// hostile renderer cannot amplify memory or export volume. Invalid or
/// partial entries are dropped individually.
pub fn record_frontend_spans(provider: &SdkTracerProvider, spans: Vec<FrontendSpan>) {
    let tracer = provider.tracer("zelith-frontend");
    for span in spans.into_iter().take(MAX_FRONTEND_SPANS) {
        record_frontend_span(&tracer, span);
    }
}

/// Whether this build exports development traces: the frontend decides from
/// this whether installing its span pipeline is worthwhile.
#[tauri::command]
pub fn telemetry_enabled(app: tauri::AppHandle) -> bool {
    cfg!(debug_assertions) && app.try_state::<SdkTracerProvider>().is_some()
}

/// Import frontend spans serialized over IPC. Never exported onward itself;
/// spans join the same debug-only provider as native ones.
#[tauri::command]
pub fn export_traces(app: tauri::AppHandle, spans: Vec<FrontendSpan>) {
    use tauri::Manager as _;
    if cfg!(debug_assertions)
        && let Some(provider) = app.try_state::<SdkTracerProvider>()
    {
        record_frontend_spans(&provider, spans);
    }
}

/// Parse a W3C `traceparent` header (`00-<32-hex>-<16-hex>-<2-hex-flags>`)
/// into a remote span context, rejecting malformed versions, lengths, hex,
/// and all-zero ids.
pub fn parse_traceparent(header: &str) -> Option<opentelemetry::trace::SpanContext> {
    use opentelemetry::trace::{SpanContext, TraceFlags, TraceState};

    let mut parts = header.split('-');
    if parts.next() != Some("00") {
        return None;
    }
    // `TraceId::from_hex` tolerates short hex; the W3C format is exact-width.
    let (trace, span, flags) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some()
        || trace.len() != 32
        || span.len() != 16
        || flags.len() != 2
        || !trace
            .bytes()
            .chain(span.bytes())
            .all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let trace_id = opentelemetry::TraceId::from_hex(trace).ok()?;
    let span_id = opentelemetry::SpanId::from_hex(span).ok()?;
    let flags = u8::from_str_radix(flags, 16).ok()?;
    let context = SpanContext::new(
        trace_id,
        span_id,
        TraceFlags::new(flags),
        true,
        TraceState::default(),
    );
    context.is_valid().then_some(context)
}

/// The parent span for one IPC invoke: when the frontend exports development
/// traces it passes its span context as a W3C `traceparent` header, so the
/// command's spans join the frontend trace instead of starting orphan roots.
/// Always none in release builds, where nothing is exported anyway.
pub fn ipc_parent_span(headers: &tauri::http::HeaderMap) -> tracing::Span {
    if !cfg!(debug_assertions) {
        return tracing::Span::none();
    }
    let remote = headers
        .get("traceparent")
        .and_then(|value| value.to_str().ok())
        .and_then(parse_traceparent);
    let Some(remote) = remote else {
        return tracing::Span::none();
    };
    let span = tracing::info_span!(target: "zelith::operations", "ipc.handle");
    use opentelemetry::trace::TraceContextExt as _;
    use tracing_opentelemetry::OpenTelemetrySpanExt;
    // A failed attach only loses the link; the command must still run.
    let _ = span.set_parent(opentelemetry::Context::new().with_remote_span_context(remote));
    span
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_is_an_explicit_http_base_url() {
        assert_eq!(
            trace_endpoint("http://127.0.0.1:4318"),
            Some("http://127.0.0.1:4318/v1/traces".into())
        );
        assert_eq!(
            trace_endpoint("https://example.org/otel/"),
            Some("https://example.org/otel/v1/traces".into())
        );
        assert!(trace_endpoint("").is_none());
        assert!(trace_endpoint("file:///tmp/trace").is_none());
        assert!(trace_endpoint("http://user:secret@localhost:4318").is_none());
        assert!(trace_endpoint("http://localhost:4318?secret=value").is_none());
        assert!(trace_endpoint("http://localhost:4318/#fragment").is_none());
    }

    fn probe(endpoint: Option<&str>, expected: bool) {
        let mut process = isolated_probe("telemetry::tests::endpoint_env_probe");
        process
            .env("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:9")
            .env("ZELITH_TEST_EXPECT_ENABLED", expected.to_string());
        if let Some(endpoint) = endpoint {
            process.env("ZELITH_OTLP_ENDPOINT", endpoint);
        }
        let output = process.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
    }

    #[test]
    fn only_the_dedicated_endpoint_enables_development_tracing() {
        probe(None, false);
        probe(Some("http://127.0.0.1:4318"), cfg!(debug_assertions));
        probe(Some(""), false);
    }

    #[test]
    #[ignore = "invoked with an isolated environment by the endpoint test"]
    fn endpoint_env_probe() {
        let provider = from_env();
        assert_eq!(
            provider.is_some(),
            std::env::var("ZELITH_TEST_EXPECT_ENABLED").unwrap() == "true"
        );
        if let Some(provider) = provider {
            provider.shutdown().unwrap();
        }
    }

    // SDK environment reads and the global subscriber are isolated in a fresh process.
    fn isolated_probe(name: &str) -> std::process::Command {
        let mut process = std::process::Command::new(std::env::current_exe().unwrap());
        process.args(["--exact", name, "--ignored"]).env_clear();
        process
    }

    #[test]
    fn parse_traceparent_accepts_valid_w3c_headers() {
        let context = parse_traceparent("00-00112233445566778899aabbccddeeff-0011223344556677-01")
            .expect("valid header parses");
        assert_eq!(
            context.trace_id(),
            opentelemetry::TraceId::from_hex("00112233445566778899aabbccddeeff").unwrap()
        );
        assert_eq!(
            context.span_id(),
            opentelemetry::SpanId::from_hex("0011223344556677").unwrap()
        );
        assert!(context.is_remote());
        assert!(context.trace_flags().is_sampled());
    }

    #[test]
    fn parse_traceparent_rejects_invalid_headers() {
        for header in [
            // Wrong version, missing or extra sections.
            "01-00112233445566778899aabbccddeeff-0011223344556677-01",
            "00-00112233445566778899aabbccddeeff-0011223344556677",
            "00-00112233445566778899aabbccddeeff-0011223344556677-01-extra",
            // Wrong widths.
            "00-0011223344556677-0011223344556677-01",
            "00-00112233445566778899aabbccddeeff-0011223344556677-1",
            // Non-hex ids or flags.
            "00-zz112233445566778899aabbccddeeff-0011223344556677-01",
            "00-00112233445566778899aabbccddeeff-0011223344556677-zz",
            // All-zero ids are invalid by specification.
            "00-00000000000000000000000000000000-0011223344556677-01",
            "00-00112233445566778899aabbccddeeff-0000000000000000-01",
            "",
        ] {
            assert!(parse_traceparent(header).is_none(), "{header}");
        }
    }

    /// Mirror Tauri's async dispatch exactly: the outer future and its
    /// `ipc::request::run` span are constructed inside the invoke scope, but
    /// the command future is constructed and polled later, in a task the
    /// runtime spawns outside it.
    #[cfg(debug_assertions)]
    fn tauri_like_dispatch() -> impl std::future::Future<Output = u8> {
        use tracing::Instrument as _;

        let span = tracing::debug_span!("ipc::request::run");
        async move { command_for_ipc_test().await }.instrument(span)
    }

    /// Mirrors a Tauri command: `tracing::instrument` creates the span
    /// lazily, when the future is first polled.
    #[cfg(debug_assertions)]
    #[tracing::instrument(target = "zelith::operations", name = "child.op", skip_all)]
    async fn command_for_ipc_test() -> u8 {
        1
    }

    #[test]
    #[cfg(debug_assertions)]
    fn ipc_child_spans_join_the_frontend_trace() {
        let exporter = opentelemetry_sdk::trace::InMemorySpanExporter::default();
        let provider = SdkTracerProvider::builder()
            .with_simple_exporter(exporter.clone())
            .build();
        let trace_id = "00112233445566778899aabbccddeeff";
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert(
            "traceparent",
            format!("00-{trace_id}-0011223344556677-01")
                .parse()
                .unwrap(),
        );

        tracing::subscriber::with_default(subscriber(&provider), || {
            let parent = ipc_parent_span(&headers);
            let task = parent.in_scope(tauri_like_dispatch);
            assert_eq!(futures_lite_block_on(task), 1);
        });
        provider.force_flush().unwrap();
        let exported = exporter.get_finished_spans().unwrap();
        provider.shutdown().unwrap();
        let expected = opentelemetry::TraceId::from_hex(trace_id).unwrap();
        for name in ["child.op", "ipc::request::run", "ipc.handle"] {
            let span = exported
                .iter()
                .find(|span| span.name == name)
                .unwrap_or_else(|| panic!("{name} exported"));
            assert_eq!(
                span.span_context.trace_id(),
                expected,
                "{name} joins the frontend trace"
            );
        }
        let ipc = exported
            .iter()
            .find(|span| span.name == "ipc.handle")
            .unwrap();
        assert_eq!(
            ipc.parent_span_id,
            opentelemetry::SpanId::from_hex("0011223344556677").unwrap()
        );
        let run = exported
            .iter()
            .find(|span| span.name == "ipc::request::run")
            .unwrap();
        let child = exported
            .iter()
            .find(|span| span.name == "child.op")
            .unwrap();
        assert_eq!(run.parent_span_id, ipc.span_context.span_id());
        assert_eq!(child.parent_span_id, run.span_context.span_id());
    }

    #[test]
    #[cfg(debug_assertions)]
    fn ipc_parent_span_is_none_without_a_valid_header() {
        let empty = tauri::http::HeaderMap::new();
        assert!(ipc_parent_span(&empty).is_none());
        let mut invalid = tauri::http::HeaderMap::new();
        invalid.insert("traceparent", "not-a-traceparent".parse().unwrap());
        assert!(ipc_parent_span(&invalid).is_none());
    }

    #[cfg(debug_assertions)]
    fn futures_lite_block_on<F: std::future::Future>(future: F) -> F::Output {
        use std::task::{Context, Poll};

        let mut context = Context::from_waker(std::task::Waker::noop());
        let mut future = Box::pin(future);
        loop {
            match future.as_mut().poll(&mut context) {
                Poll::Ready(output) => return output,
                Poll::Pending => std::thread::yield_now(),
            }
        }
    }

    #[cfg(debug_assertions)]
    fn frontend_span(
        trace_id: &str,
        span_id: &str,
        parent_span_id: Option<&str>,
        name: &str,
    ) -> FrontendSpan {
        serde_json::from_value(serde_json::json!({
            "traceId": trace_id,
            "spanId": span_id,
            "parentSpanId": parent_span_id,
            "name": name,
            "startTime": [1_700_000_000, 42],
            "endTime": [1_700_000_001, 42],
            "status": "ok",
            "attributes": [
                {"key": "rpc.system", "value": "tauri"},
                {"key": "target.count", "value": 3},
            ],
        }))
        .unwrap()
    }

    #[test]
    #[cfg(debug_assertions)]
    fn frontend_spans_export_with_exact_ids_and_drop_invalid_entries() {
        use opentelemetry::trace::TracerProvider as _;

        let exporter = opentelemetry_sdk::trace::InMemorySpanExporter::default();
        let provider = SdkTracerProvider::builder()
            .with_id_generator(FrontendAwareIdGenerator)
            .with_simple_exporter(exporter.clone())
            .build();
        let trace_id = "00112233445566778899aabbccddeeff";
        let parent_id = "0011223344556677";
        let spans = vec![
            frontend_span(trace_id, parent_id, None, "ui.test.parent"),
            frontend_span(
                trace_id,
                "aabbccddeeff0011",
                Some(parent_id),
                "ui.test.child",
            ),
            frontend_span("not-hex", "aabbccddeeff0011", None, "ui.test.invalid"),
            frontend_span(trace_id, "aabbccddeeff0011", None, ""),
            FrontendSpan {
                start_time: (1_700_000_000, 1_000_000_000),
                ..frontend_span(trace_id, "aabbccddeeff0011", None, "ui.test.badtime")
            },
        ];
        record_frontend_spans(&provider, spans);
        provider.force_flush().unwrap();
        let exported = exporter.get_finished_spans().unwrap();
        provider.shutdown().unwrap();

        verify_frontend_export(&exported, trace_id, parent_id);
        // The provider tracer itself is unused; this import documents why.
        let _ = provider.tracer("unused");
    }

    #[cfg(debug_assertions)]
    fn verify_frontend_export(
        exported: &[opentelemetry_sdk::trace::SpanData],
        trace_id: &str,
        parent_id: &str,
    ) {
        assert_eq!(exported.len(), 2, "{exported:?}");
        let parent = exported
            .iter()
            .find(|span| span.name == "ui.test.parent")
            .expect("parent exported");
        let child = exported
            .iter()
            .find(|span| span.name == "ui.test.child")
            .expect("child exported");
        assert_eq!(parent.instrumentation_scope.name(), "zelith-frontend");
        assert!(
            parent
                .attributes
                .iter()
                .any(|kv| kv.key.as_str() == "rpc.system")
        );
        assert!(matches!(parent.status, opentelemetry::trace::Status::Ok));
        verify_frontend_ids(parent, child, trace_id, parent_id);
        verify_frontend_times(parent);
    }

    /// Exact frontend ids survive the re-export, so parent-child links in
    /// the backend resolve.
    #[cfg(debug_assertions)]
    fn verify_frontend_ids(
        parent: &opentelemetry_sdk::trace::SpanData,
        child: &opentelemetry_sdk::trace::SpanData,
        trace_id: &str,
        parent_id: &str,
    ) {
        assert_eq!(
            parent.span_context.trace_id(),
            opentelemetry::TraceId::from_hex(trace_id).unwrap()
        );
        assert_eq!(
            parent.span_context.span_id(),
            opentelemetry::SpanId::from_hex(parent_id).unwrap()
        );
        assert_eq!(child.parent_span_id, parent.span_context.span_id());
        assert_eq!(
            child.span_context.trace_id(),
            parent.span_context.trace_id()
        );
    }

    #[cfg(debug_assertions)]
    fn verify_frontend_times(parent: &opentelemetry_sdk::trace::SpanData) {
        assert_eq!(
            parent.start_time,
            std::time::SystemTime::UNIX_EPOCH + Duration::new(1_700_000_000, 42)
        );
        assert_eq!(
            parent.end_time,
            std::time::SystemTime::UNIX_EPOCH + Duration::new(1_700_000_001, 42)
        );
    }

    #[test]
    #[cfg(debug_assertions)]
    fn frontend_inputs_are_capped() {
        let oversized: Vec<FrontendSpan> = (0..300)
            .map(|i| {
                serde_json::from_value(serde_json::json!({
                    "traceId": "00112233445566778899aabbccddeeff",
                    "spanId": format!("{:016x}", i + 1),
                    "name": "ui.capped",
                    "startTime": [1, 0],
                    "endTime": [2, 0],
                    "status": "unset",
                    "attributes": [{"key": "k", "value": "x".repeat(500)}],
                }))
                .unwrap()
            })
            .collect();
        assert_eq!(oversized.len(), 300);
        // The cap is applied inside record_frontend_spans; deserialization of
        // any payload size must never panic.
        let provider = provider("http://127.0.0.1:9").unwrap();
        record_frontend_spans(&provider, oversized);
        provider.shutdown().unwrap();
    }

    #[cfg(debug_assertions)]
    async fn exported_request(header_variable: &'static str) -> String {
        use axum::Router;
        use axum::http::HeaderMap;
        use axum::routing::post;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let (send, mut receive) = tokio::sync::mpsc::channel(1);
        let app = Router::new().route(
            "/v1/traces",
            post(move |headers: HeaderMap, body: Bytes| async move {
                send.send(format!("{headers:?}{}", String::from_utf8_lossy(&body)))
                    .await
                    .unwrap();
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let output = tokio::task::spawn_blocking(move || {
            isolated_probe("telemetry::tests::http_export_probe")
                .env("ZELITH_OTLP_ENDPOINT", endpoint)
                .env("OTEL_BSP_SCHEDULE_DELAY", "60000") // Export only on force_flush.
                .env(
                    header_variable,
                    "x-review-secret=private-token,content-type=private-token",
                )
                .env("OTEL_RESOURCE_ATTRIBUTES", "review.private=private-token")
                .output()
                .unwrap()
        })
        .await
        .unwrap();
        assert!(output.status.success(), "{output:?}");
        let request = tokio::time::timeout(Duration::from_secs(3), receive.recv()).await;
        server.abort();
        let request = request.unwrap().unwrap();
        assert!(request.contains("console.read"));
        request
    }

    #[tokio::test]
    #[cfg(debug_assertions)]
    async fn generic_otlp_credentials_are_not_exported() {
        let request = exported_request("OTEL_EXPORTER_OTLP_HEADERS").await;
        assert!(!request.contains("private-token"));
        assert!(!request.contains("history record or artifact is missing"));
        assert!(!request.contains("StoreError"));
        assert!(!request.contains(env!("CARGO_MANIFEST_DIR")));
        assert!(request.contains("application/x-protobuf"));
    }

    #[tokio::test]
    #[cfg(debug_assertions)]
    async fn trace_otlp_credentials_are_not_exported() {
        let request = exported_request("OTEL_EXPORTER_OTLP_TRACES_HEADERS").await;
        assert!(!request.contains("private-token"));
        assert!(!request.contains("history record or artifact is missing"));
        assert!(!request.contains("StoreError"));
        assert!(!request.contains(env!("CARGO_MANIFEST_DIR")));
        assert!(request.contains("application/x-protobuf"));
    }

    #[test]
    #[ignore = "invoked with isolated environment by the HTTP credential tests"]
    #[cfg(debug_assertions)]
    fn http_export_probe() {
        let provider = from_env().expect("set a debug ZELITH_OTLP_ENDPOINT");
        tracing::info_span!(target: "zelith::operations", "http.export_probe").in_scope(|| {
            tracing::error!(target: "dependency", "private-token");
            tracing::error!(target: "zelith::operations", "private-token");
            // Arguments and returned errors must not become span fields.
            let private = std::path::Path::new("private-token");
            assert!(crate::store::read_record(private, private, "private-token").is_err());
            assert!(
                crate::console::read(
                    &crate::state::Core::new(),
                    "private-token",
                    "private-token",
                    0
                )
                .is_err()
            );
            let stream = crate::protocol::bes::StreamId {
                build_id: "private-token".into(),
                invocation_id: "private-token".into(),
                component: 3,
            };
            assert!(crate::store::events::Receipt::begin(private, &stream).is_err());
        });
        provider.force_flush().unwrap();
        provider.shutdown().unwrap();
    }
}

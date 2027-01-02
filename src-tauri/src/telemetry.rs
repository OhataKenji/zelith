//! Development-only tracing subscriber and OTLP export lifecycle.
//! https://docs.rs/tracing-opentelemetry/latest/tracing_opentelemetry/#examples

use opentelemetry::trace::{
    SpanContext, SpanId, SpanKind, Status, TraceContextExt, TraceFlags, TraceState, TracerProvider,
};
use opentelemetry::{Context, InstrumentationScope, KeyValue};
use opentelemetry_http::{Bytes, HttpClient, HttpError, Request, Response};
use opentelemetry_otlp::{Protocol, RetryPolicy, WithExportConfig, WithHttpConfig};
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::error::OTelSdkResult;
use opentelemetry_sdk::trace::{
    BatchSpanProcessor, SdkTracerProvider, Span as SdkSpan, SpanData, SpanEvents, SpanExporter,
    SpanLinks, SpanProcessor,
};
use std::borrow::Cow;
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};
use tracing_subscriber::Layer;
use tracing_subscriber::layer::SubscriberExt;

/// Join the command's span to the caller's trace context.
pub fn ipc_span(traceparent: Option<String>) -> tracing::Span {
    use tracing_opentelemetry::OpenTelemetrySpanExt;

    let span = tracing::Span::current();
    if !span.is_disabled()
        && let Some(parent) = traceparent.as_deref().and_then(traceparent_context)
    {
        let _ = span.set_parent(parent);
    }
    span
}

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
    if let Some(tracing) = from_env() {
        app.manage(tracing);
    }
}

pub fn shutdown(app: &tauri::AppHandle) {
    if let Some(tracing) = app.try_state::<Tracing>() {
        let _ = tracing
            .provider
            .shutdown_with_timeout(Duration::from_secs(1));
    }
}

fn from_env() -> Option<Tracing> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let endpoint = std::env::var("ZELITH_OTLP_ENDPOINT").ok()?;
    let tracing = provider(&endpoint).or_else(|| {
        // Exporter errors may contain the endpoint or credentials.
        log::warn!("development tracing disabled: invalid OTLP configuration");
        None
    })?;
    tracing::subscriber::set_global_default(subscriber(&tracing.provider)).ok()?;
    Some(tracing)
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
            metadata.is_span() && metadata.target() == "zelith::operations"
        }));
    tracing_subscriber::registry().with(layer)
}

fn provider(base: &str) -> Option<Tracing> {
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
    Some(tracing_with_exporter(exporter))
}

/// Managed state for development tracing: the provider plus shared access to
/// its batch processor, which also accepts completed frontend spans.
struct Tracing {
    provider: SdkTracerProvider,
    processor: SharedProcessor,
}

fn tracing_with_exporter<E>(exporter: E) -> Tracing
where
    E: SpanExporter + Send + 'static,
{
    // Do not read resource attributes from the developer's environment.
    let resource = Resource::builder_empty()
        .with_service_name("zelith-dev")
        .with_attribute(KeyValue::new("service.version", env!("CARGO_PKG_VERSION")))
        .build();
    // Set the resource once before sharing; the provider is configured with
    // the same resource, so its own `set_resource` call is ignored below.
    let mut batch = BatchSpanProcessor::builder(exporter).build();
    batch.set_resource(&resource);
    let processor = SharedProcessor(Arc::new(batch));
    let provider = SdkTracerProvider::builder()
        .with_span_processor(processor.clone())
        .with_sampler(opentelemetry_sdk::trace::Sampler::AlwaysOn)
        .with_resource(resource)
        .build();
    Tracing {
        provider,
        processor,
    }
}

/// Shares the provider's batch processor so completed frontend spans join the
/// same export queue.
#[derive(Clone, Debug)]
struct SharedProcessor(Arc<BatchSpanProcessor>);

impl SharedProcessor {
    /// Queue an already-completed span, such as one reported by the frontend.
    fn record(&self, span: SpanData) {
        self.0.on_end(span);
    }
}

impl SpanProcessor for SharedProcessor {
    fn on_start(&self, span: &mut SdkSpan, cx: &Context) {
        self.0.on_start(span, cx);
    }

    fn on_end(&self, span: SpanData) {
        self.0.on_end(span);
    }

    fn force_flush(&self) -> OTelSdkResult {
        self.0.force_flush()
    }

    fn shutdown_with_timeout(&self, timeout: Duration) -> OTelSdkResult {
        self.0.shutdown_with_timeout(timeout)
    }

    fn set_resource(&mut self, _resource: &Resource) {}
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

/// Whether development tracing is active: a provider was configured during
/// setup and managed as application state.
#[tauri::command]
pub fn tracing_enabled(app: AppHandle) -> bool {
    app.try_state::<Tracing>().is_some()
}

/// Queue one completed span reported by the frontend. Fire-and-forget: input
/// outside the fixed contract is dropped without affecting the UI.
#[tauri::command]
pub fn record_frontend_span(
    app: AppHandle,
    name: String,
    traceparent: String,
    parent_span_id: Option<String>,
    start_us: u64,
    end_us: u64,
    failed: bool,
) {
    let Some(tracing) = app.try_state::<Tracing>() else {
        return;
    };
    if let Some(span) = frontend_span_data(
        &name,
        &traceparent,
        parent_span_id.as_deref(),
        start_us,
        end_us,
        failed,
    ) {
        tracing.processor.record(span);
    }
}

/// The span names the frontend may report: `ui.*` work spans and `ipc.*`
/// spans mirroring the commands' native spans.
const FRONTEND_SPAN_NAMES: &[&str] = &[
    "ui.refresh",
    "ui.query",
    "ui.graph",
    "ui.startup",
    "ipc.get_state",
    "ipc.open_workspace",
    "ipc.get_workspace_info",
    "ipc.refresh",
    "ipc.get_package_targets",
    "ipc.get_target_detail",
    "ipc.read_target",
    "ipc.get_modules",
    "ipc.explain_module",
    "ipc.show_module_extension",
    "ipc.get_module_repos",
    "ipc.run_query",
    "ipc.start_invocation",
    "ipc.stop_invocation",
    "ipc.list_invocations",
    "ipc.list_invocation_workspaces",
    "ipc.list_history",
    "ipc.get_invocation_metrics",
    "ipc.get_analytics",
    "ipc.get_invocation",
    "ipc.get_comparison",
    "ipc.get_test_log",
    "ipc.prepare_invocation_timing",
];

/// Build exportable span data for one completed frontend span, preserving the
/// frontend's own trace and span IDs plus its exact start and end times.
/// Anything outside the fixed contract returns `None` and is dropped.
fn frontend_span_data(
    name: &str,
    traceparent: &str,
    parent_span_id: Option<&str>,
    start_us: u64,
    end_us: u64,
    failed: bool,
) -> Option<SpanData> {
    let name = frontend_span_name(name)?;
    let context = traceparent_context(traceparent)?;
    let span_context = context.span().span_context().clone();
    let span_id = span_context.span_id();
    let parent_span_id = match parent_span_id {
        Some(id) => parse_span_id(id)?,
        None => SpanId::INVALID,
    };
    if parent_span_id == span_id {
        return None;
    }
    let start_time = unix_time(start_us)?;
    let end_time = unix_time(end_us)?;
    if end_time < start_time {
        return None;
    }
    Some(SpanData {
        span_context: SpanContext::new(
            span_context.trace_id(),
            span_id,
            TraceFlags::SAMPLED,
            false,
            TraceState::NONE,
        ),
        parent_span_id,
        // The optional parent is another frontend span, local to the UI's
        // own instrumentation rather than a remote caller.
        parent_span_is_remote: false,
        span_kind: if name.starts_with("ipc.") {
            SpanKind::Client
        } else {
            SpanKind::Internal
        },
        name: Cow::Borrowed(name),
        start_time,
        end_time,
        attributes: Vec::new(),
        dropped_attributes_count: 0,
        events: SpanEvents::default(),
        links: SpanLinks::default(),
        status: if failed {
            Status::error("")
        } else {
            Status::Ok
        },
        instrumentation_scope: InstrumentationScope::builder("zelith").build(),
    })
}

fn frontend_span_name(name: &str) -> Option<&'static str> {
    FRONTEND_SPAN_NAMES.iter().copied().find(|n| *n == name)
}

/// Extract the span context carried by a W3C traceparent in the exact
/// `00-<trace>-<span>-01` sampled form the frontend sends.
fn traceparent_context(traceparent: &str) -> Option<Context> {
    use opentelemetry::propagation::TextMapPropagator;
    use opentelemetry_sdk::propagation::TraceContextPropagator;

    let mut parts = traceparent.split('-');
    if parts.next() != Some("00") {
        return None;
    }
    let (Some(trace), Some(span)) = (parts.next(), parts.next()) else {
        return None;
    };
    if parts.next() != Some("01") || parts.next().is_some() {
        return None;
    }
    if !is_lower_hex(trace, 32) || !is_lower_hex(span, 16) {
        return None;
    }
    let carrier =
        std::collections::HashMap::from([("traceparent".to_string(), traceparent.to_string())]);
    let cx = TraceContextPropagator::new().extract_with_context(&Context::new(), &carrier);
    cx.span().span_context().is_valid().then_some(cx)
}

fn parse_span_id(value: &str) -> Option<SpanId> {
    if !is_lower_hex(value, 16) {
        return None;
    }
    let id = SpanId::from_hex(value).ok()?;
    (id != SpanId::INVALID).then_some(id)
}

fn is_lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn unix_time(us: u64) -> Option<SystemTime> {
    // OTLP timestamps are u64 nanoseconds since the unix epoch.
    us.checked_mul(1_000)?;
    SystemTime::UNIX_EPOCH.checked_add(Duration::from_micros(us))
}

#[cfg(test)]
mod tests {
    use super::*;
    use opentelemetry::trace::TraceId;
    use std::sync::Mutex;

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
        process.arg("--nocapture");
        process
            .env("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:9")
            .env("ZELITH_TEST_EXPECT_ENABLED", expected.to_string());
        if let Some(endpoint) = endpoint {
            process.env("ZELITH_OTLP_ENDPOINT", endpoint);
        }
        let output = process.output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{stdout}");
        assert!(stdout.contains("endpoint probe completed"), "{stdout}");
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
        let tracing = from_env();
        assert_eq!(
            tracing.is_some(),
            std::env::var("ZELITH_TEST_EXPECT_ENABLED").unwrap() == "true"
        );
        if let Some(tracing) = tracing {
            tracing.provider.shutdown().unwrap();
        }
        println!("endpoint probe completed");
    }

    // SDK environment reads and the global subscriber are isolated in a fresh process.
    fn isolated_probe(name: &str) -> std::process::Command {
        let mut process = std::process::Command::new(std::env::current_exe().unwrap());
        process.args(["--exact", name, "--ignored"]).env_clear();
        process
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
        assert!(request.contains("store.lock.wait"));
        assert!(request.contains("store.lock.hold"));
        request
    }

    #[tokio::test]
    #[cfg(debug_assertions)]
    async fn generic_otlp_credentials_are_not_exported() {
        let request = exported_request("OTEL_EXPORTER_OTLP_HEADERS").await;
        assert!(!request.contains("private-token"));
        assert!(!request.contains("record or file is missing"));
        assert!(!request.contains("StoreError"));
        assert!(!request.contains(env!("CARGO_MANIFEST_DIR")));
        assert!(request.contains("application/x-protobuf"));
    }

    #[tokio::test]
    #[cfg(debug_assertions)]
    async fn trace_otlp_credentials_are_not_exported() {
        let request = exported_request("OTEL_EXPORTER_OTLP_TRACES_HEADERS").await;
        assert!(!request.contains("private-token"));
        assert!(!request.contains("record or file is missing"));
        assert!(!request.contains("StoreError"));
        assert!(!request.contains(env!("CARGO_MANIFEST_DIR")));
        assert!(request.contains("application/x-protobuf"));
    }

    #[test]
    #[ignore = "invoked with isolated environment by the HTTP credential tests"]
    #[cfg(debug_assertions)]
    fn http_export_probe() {
        let tracing = from_env().expect("set a debug ZELITH_OTLP_ENDPOINT");
        tracing::info_span!(target: "zelith::operations", "http.export_probe").in_scope(|| {
            tracing::error!(target: "dependency", "private-token");
            tracing::error!(target: "zelith::operations", "private-token");
            // Arguments and returned errors must not become span fields.
            let private = std::path::Path::new("private-token");
            let tmp = tempfile::tempdir().unwrap();
            let data = tmp.path().join(private);
            assert!(crate::store::read_record(&data, &data, "private-token").is_err());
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
        tracing.provider.force_flush().unwrap();
        tracing.provider.shutdown().unwrap();
    }

    /// Collects exported spans in memory for assertions.
    #[derive(Debug, Default)]
    struct CollectExporter {
        spans: Arc<Mutex<Vec<SpanData>>>,
    }

    impl SpanExporter for CollectExporter {
        async fn export(&self, batch: Vec<SpanData>) -> OTelSdkResult {
            self.spans.lock().unwrap().extend(batch);
            Ok(())
        }
    }

    fn collected_tracing() -> (Tracing, Arc<Mutex<Vec<SpanData>>>) {
        let exporter = CollectExporter::default();
        let spans = exporter.spans.clone();
        (tracing_with_exporter(exporter), spans)
    }

    #[test]
    fn frontend_ipc_span_is_the_native_commands_parent() {
        let (tracing, exported) = collected_tracing();
        // The frontend ipc.* span's context, sent to both record_frontend_span
        // and the native command.
        let traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01";
        let subscriber = subscriber(&tracing.provider);
        tracing::subscriber::with_default(subscriber, || {
            // Mirror an instrumented command adopting the incoming context.
            let command = tracing::info_span!(target: "zelith::operations", "workspace.info");
            let _entered = command.enter();
            ipc_span(Some(traceparent.to_string()));
            // The frontend reports the same ipc.* span as completed.
            let frontend = frontend_span_data(
                "ipc.get_workspace_info",
                traceparent,
                Some("0af7651916cd43dd"),
                1_700_000_000_000_000,
                1_700_000_000_050_000,
                false,
            )
            .unwrap();
            tracing.processor.record(frontend);
        });
        tracing.provider.force_flush().unwrap();
        let spans = exported.lock().unwrap();
        let frontend = spans
            .iter()
            .find(|span| span.name == "ipc.get_workspace_info")
            .unwrap();
        let native = spans
            .iter()
            .find(|span| span.name == "workspace.info")
            .unwrap();
        assert_eq!(
            frontend.parent_span_id,
            SpanId::from_hex("0af7651916cd43dd").unwrap()
        );
        assert!(!frontend.parent_span_is_remote);
        assert_eq!(frontend.span_kind, SpanKind::Client);
        assert_eq!(native.parent_span_id, frontend.span_context.span_id());
        assert_eq!(
            native.span_context.trace_id(),
            frontend.span_context.trace_id()
        );
        assert!(native.parent_span_is_remote);
    }

    #[test]
    fn frontend_span_data_accepts_only_fixed_names() {
        const TP: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01";
        for &name in FRONTEND_SPAN_NAMES {
            assert!(
                frontend_span_data(name, TP, None, 1, 2, false).is_some(),
                "{name}"
            );
        }
        for name in ["workspace.info", "ui.refresh.extra", ""] {
            assert!(
                frontend_span_data(name, TP, None, 1, 2, false).is_none(),
                "{name}"
            );
        }
    }

    #[test]
    fn frontend_span_data_requires_the_exact_traceparent() {
        let span =
            |traceparent: &str| frontend_span_data("ui.refresh", traceparent, None, 1, 2, false);
        assert!(span("00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01").is_some());
        for bad in [
            "",
            "01-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01",
            "00-4BF92F3577B34DA6A3CE929D0E0E4736-8448eb211c80319c-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-00",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01-ff",
            "00-00000000000000000000000000000000-8448eb211c80319c-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01",
        ] {
            assert!(span(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn frontend_span_data_validates_parent_and_times() {
        const TP: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01";
        let span = |parent: Option<&str>, start: u64, end: u64| {
            frontend_span_data("ui.refresh", TP, parent, start, end, false)
        };
        // parentSpanId is optional but must be a nonzero lower-hex span id
        // other than the span's own.
        assert!(span(Some("0af7651916cd43dd"), 1, 2).is_some());
        for bad in [
            "0AF7651916CD43DD",
            "abc",
            "0000000000000000",
            "0af7651916cd43ddff",
            "8448eb211c80319c",
        ] {
            assert!(span(Some(bad), 1, 2).is_none(), "{bad}");
        }
        // Timestamps must be ordered unix microseconds within OTLP's u64
        // nanosecond range.
        assert!(span(None, 2, 2).is_some());
        assert!(span(None, 3, 2).is_none());
        assert!(span(None, u64::MAX, u64::MAX).is_none());
    }

    #[test]
    fn frontend_span_data_preserves_ids_and_times() {
        let data = frontend_span_data(
            "ui.startup",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01",
            None,
            1_700_000_000_000_000,
            1_700_000_000_050_000,
            true,
        )
        .unwrap();
        assert_eq!(
            data.span_context.trace_id(),
            TraceId::from_hex("4bf92f3577b34da6a3ce929d0e0e4736").unwrap()
        );
        assert_eq!(
            data.span_context.span_id(),
            SpanId::from_hex("8448eb211c80319c").unwrap()
        );
        assert_eq!(data.parent_span_id, SpanId::INVALID);
        assert!(!data.parent_span_is_remote);
        assert_eq!(
            data.start_time,
            SystemTime::UNIX_EPOCH + Duration::from_micros(1_700_000_000_000_000)
        );
        assert_eq!(
            data.end_time,
            SystemTime::UNIX_EPOCH + Duration::from_micros(1_700_000_000_050_000)
        );
    }

    #[test]
    fn frontend_span_data_sets_status_from_failed() {
        const TP: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01";
        let span = |failed: bool| frontend_span_data("ui.startup", TP, None, 1, 2, failed).unwrap();
        assert!(matches!(span(false).status, Status::Ok));
        assert!(matches!(span(true).status, Status::Error { .. }));
    }

    #[test]
    fn frontend_span_data_exports_no_incidental_data() {
        let data = frontend_span_data(
            "ui.startup",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-8448eb211c80319c-01",
            None,
            1,
            2,
            false,
        )
        .unwrap();
        // No attributes, events, links, or tracestate are exported.
        assert_eq!(data.span_kind, SpanKind::Internal);
        assert!(data.attributes.is_empty());
        assert!(data.events.is_empty());
        assert!(data.links.is_empty());
        assert_eq!(data.span_context.trace_state(), &TraceState::NONE);
        assert_eq!(data.instrumentation_scope.name(), "zelith");
    }
}

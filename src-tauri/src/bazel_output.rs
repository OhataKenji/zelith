//! Bounded `bazel` subprocesses shared by `info` and `mod` commands.
//!
//! Both pipes drain on scoped threads behind one deadline: stdout keeps a
//! bounded head, stderr a bounded tail. [`DeadlinePipe`] polls each read
//! against the shared deadline so a descendant holding a pipe open cannot
//! keep reader threads or descriptors alive past it.

use crate::state::Core;
use rustix::event::{self, PollFd, PollFlags, Timespec};
use rustix::process::Signal;
use std::io::{self, Read};
use std::os::fd::AsFd;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

/// stderr is kept as a bounded tail: Bazel prints `ERROR:` at the end.
const STDERR_TAIL_CAP: usize = 8 * 1024;

/// A finished process with head-capped stdout and tail-capped stderr.
#[derive(Debug)]
pub(crate) struct BoundedOutput {
    pub stdout: Vec<u8>,
    pub stdout_truncated: bool,
    pub status: ExitStatus,
    stderr: String,
    label: String,
}

impl BoundedOutput {
    pub(crate) fn stderr(&self) -> &str {
        self.stderr.trim()
    }

    pub(crate) fn failure(&self) -> Option<String> {
        if self.status.success() {
            return None;
        }
        let label = &self.label;
        let detail = self.stderr();
        Some(if detail.is_empty() {
            format!("{label} exited with {}", self.status)
        } else {
            format!("{label} failed: {detail}")
        })
    }

    pub(crate) fn require_success(self) -> Result<Self, String> {
        match self.failure() {
            Some(error) => Err(error),
            None => Ok(self),
        }
    }
}

/// A pipe whose reads fail with [`io::ErrorKind::TimedOut`] once `deadline`
/// passes, even when a descendant still holds the write end open.
struct DeadlinePipe<R>(R, Instant);

impl<R: Read + AsFd> Read for DeadlinePipe<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let left = self
            .1
            .checked_duration_since(Instant::now())
            .ok_or(io::ErrorKind::TimedOut)?;
        let timeout = Timespec::try_from(left).expect("bounded timeout");
        let mut fds = [PollFd::new(&self.0, PollFlags::IN)];
        if event::poll(&mut fds, Some(&timeout))? == 0 {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.0.read(buf)
    }
}

/// Drain `pipe` in 8 KiB chunks until EOF or error, handing each chunk to
/// `on_chunk`. `Interrupted` reads retry; every other error propagates.
fn read_chunks(pipe: &mut impl Read, mut on_chunk: impl FnMut(&[u8])) -> io::Result<()> {
    let mut chunk = [0u8; 8192];
    loop {
        match pipe.read(&mut chunk) {
            Ok(0) => break,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
            Ok(n) => on_chunk(&chunk[..n]),
        }
    }
    Ok(())
}

/// Keep the first `cap` bytes of the stream and drain the rest: the child
/// must never block on a full pipe. Returns the bytes and whether any were
/// dropped.
pub(crate) fn capture_head(pipe: &mut impl Read, cap: usize) -> io::Result<(Vec<u8>, bool)> {
    let mut buf = Vec::new();
    let mut truncated = false;
    read_chunks(pipe, |chunk| {
        let kept = chunk.len().min(cap - buf.len());
        buf.extend_from_slice(&chunk[..kept]);
        truncated |= kept < chunk.len();
    })?;
    Ok((buf, truncated))
}

/// Keep the last `cap` bytes of the stream.
pub(crate) fn capture_tail(pipe: &mut impl Read, cap: usize) -> io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    read_chunks(pipe, |chunk| {
        buf.extend_from_slice(chunk);
        buf.drain(..buf.len().saturating_sub(cap));
    })?;
    Ok(buf)
}

/// Run `bazel <args>` under `core`'s shutdown lifecycle: rejects new starts
/// once `shutting_down` is set, cancels and reaps the child group on shutdown,
/// and notifies `exit_stop` when finished.
/// One deadline covers spawn, Bazel's default lock wait, exit and pipe drain.
pub(crate) fn run_bazel_bounded(
    core: &Core,
    bazel: &Path,
    ws: &Path,
    args: &[&str],
    deadline: Instant,
    stdout_cap: usize,
) -> Result<BoundedOutput, String> {
    struct Guard<'a>(&'a Core);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            let mut st = self
                .0
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            st.bounded_running -= 1;
            self.0.invocation_finished.notify_all();
        }
    }

    let cancelled = {
        let mut st = core.state.lock().expect("application state lock poisoned");
        if st.shutting_down.load(Ordering::Relaxed) {
            return Err("application is shutting down".to_string());
        }
        st.bounded_running += 1;
        Arc::clone(&st.shutting_down)
    };
    let _guard = Guard(core);

    let label = command_label(args);
    let mut cmd = Command::new(bazel);
    cmd.args(args)
        .current_dir(ws)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd.process_group(0);
    if cancelled.load(Ordering::Relaxed) {
        return Err("application is shutting down".to_string());
    }
    let mut child = {
        let span = tracing::info_span!(target: "zelith::operations", "bazel.spawn");
        let _entered = span.enter();
        cmd.spawn()
    }
    .map_err(|e| format!("failed to start {label}: {e}"))?;
    let pid = child.id();
    let out_pipe = child.stdout.take().expect("stdout piped");
    let err_pipe = child.stderr.take().expect("stderr piped");

    thread::scope(|s| {
        let out = s.spawn(move || {
            let mut pipe = DeadlinePipe(out_pipe, deadline);
            capture_head(&mut pipe, stdout_cap)
        });
        let err = s.spawn(move || {
            let mut pipe = DeadlinePipe(err_pipe, deadline);
            capture_tail(&mut pipe, STDERR_TAIL_CAP)
        });
        // DeadlinePipe ends the readers at the deadline even when a
        // descendant keeps a pipe open. Once `wait_with_timeout` returns,
        // the child is reaped and its pid — and process group id — may be
        // recycled, so nothing may be signalled. The result is stored so the
        // reader joins below stay inside the drain span even on wait failure.
        let waited = wait_with_timeout(&mut child, pid, deadline, &label, &cancelled);
        // The child is reaped; joining the readers is the post-exit drain,
        // still bounded by the deadline for descendants holding a pipe open.
        // Neither join propagates yet: wait, stdout then stderr keep order.
        let (stdout, stderr) = {
            let _drain = tracing::info_span!(target: "zelith::operations", "bazel.drain").entered();
            (
                join_reader(out, &label, "stdout"),
                join_reader(err, &label, "stderr"),
            )
        };
        let status = waited?;
        let (stdout, stdout_truncated) = stdout?;
        let stderr = utf8_tail(&stderr?);
        Ok(BoundedOutput {
            stdout,
            stdout_truncated,
            status,
            stderr,
            label,
        })
    })
}

fn join_reader<T>(
    handle: thread::ScopedJoinHandle<'_, io::Result<T>>,
    label: &str,
    pipe: &str,
) -> Result<T, String> {
    handle
        .join()
        .map_err(|_| format!("{label} {pipe} reader panicked"))?
        .map_err(|e| {
            if e.kind() == io::ErrorKind::TimedOut {
                format!("{label} timed out")
            } else {
                format!("{label} {pipe} read failed: {e}")
            }
        })
}

/// `bazel mod graph ...`-style label for error messages: the leading
/// non-flag arguments.
fn command_label(args: &[&str]) -> String {
    let words: Vec<&str> = args
        .iter()
        .copied()
        .take_while(|arg| !arg.starts_with('-'))
        .filter(|arg| !arg.is_empty())
        .collect();
    format!("bazel {}", words.join(" "))
}

/// Decode stderr tail bytes as UTF-8 without a leading replacement char: the
/// 8 KiB cut can split a codepoint, so leading continuation bytes are dropped.
fn utf8_tail(bytes: &[u8]) -> String {
    let start = bytes
        .iter()
        .position(|b| (b & 0xC0) != 0x80)
        .unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[start..]).into_owned()
}

#[tracing::instrument(target = "zelith::operations", name = "bazel.wait", skip_all)]
fn wait_with_timeout(
    child: &mut Child,
    pid: u32,
    deadline: Instant,
    label: &str,
    cancelled: &AtomicBool,
) -> Result<ExitStatus, String> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            // A try_wait error means ownership is unknown; a numeric process
            // group must never be signalled for a pid that may already have
            // been recycled.
            Err(e) => return Err(format!("failed waiting for {label}: {e}")),
            Ok(None) => {}
        }
        // Ok(None) above confirms the child is still running and unreaped,
        // so its process group is safe to signal on either early exit.
        if cancelled.load(Ordering::Relaxed) {
            kill_group_and_reap(child, pid);
            return Err(format!("{label} cancelled: application is shutting down"));
        }
        if Instant::now() >= deadline {
            kill_group_and_reap(child, pid);
            return Err(format!("{label} timed out"));
        }
        thread::sleep(Duration::from_millis(25));
    }
}

fn kill_group_and_reap(child: &mut Child, pid: u32) {
    // Only reached while the child is confirmed unreaped, so its pid —
    // and process group id — cannot have been recycled. ESRCH means the
    // group already exited; child.kill()/wait() below still cover the
    // leader itself. `signal_group` rejects group ids that could address
    // the caller's or every process.
    let _ = crate::runner::signal_group(i32::try_from(pid).unwrap_or(0), Signal::KILL);
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::test_support::{TempDir, fake_bazel};

    /// A bounded run with a generous deadline and no cancellation.
    fn run(bazel: &Path, ws: &Path, args: &[&str], cap: usize) -> Result<BoundedOutput, String> {
        run_bazel_bounded(
            &Core::new(),
            bazel,
            ws,
            args,
            Instant::now() + Duration::from_secs(10),
            cap,
        )?
        .require_success()
    }

    #[test]
    fn run_bazel_bounded_captures_stdout() {
        let dir = TempDir::new();
        let ok = fake_bazel(dir.path(), "bazel-ok", "#!/bin/sh\nprintf '%s' \"$*\"\n");
        let out = run(&ok, dir.path(), &["info"], 3).unwrap();
        assert_eq!(out.stdout, b"inf");
        assert!(out.stdout_truncated);
    }

    #[test]
    fn run_bazel_bounded_reports_a_utf8_safe_stderr_tail_on_nonzero_exit() {
        let dir = TempDir::new();
        let diagnostic = "final diagnostic: 診断";
        // The tail begins with the last byte of the euro sign.
        let padding = STDERR_TAIL_CAP - diagnostic.len() - 1;
        let script =
            format!("#!/bin/sh\nprintf 'old-head€%{padding}s{diagnostic}' '' >&2\nexit 3\n");
        let fail = fake_bazel(dir.path(), "bazel-fail", &script);
        let err = run(&fail, dir.path(), &["info"], 1024).unwrap_err();
        assert!(err.ends_with(diagnostic), "{err}");
        assert!(!err.contains("old-head"), "{err}");
        assert!(!err.contains('\u{FFFD}'), "{err}");
    }

    #[test]
    fn run_bazel_bounded_times_out_and_kills_the_process_group() {
        let dir = TempDir::new();
        // Use a writer outside the captured stdout/stderr so their deadline
        // cannot hide a surviving descendant.
        let fifo = dir.path().join("descendant");
        assert!(
            Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap()
                .success()
        );
        let reader = std::fs::File::from(
            rustix::fs::open(
                &fifo,
                rustix::fs::OFlags::RDONLY
                    | rustix::fs::OFlags::NONBLOCK
                    | rustix::fs::OFlags::CLOEXEC,
                rustix::fs::Mode::empty(),
            )
            .unwrap(),
        );
        let bazel = fake_bazel(
            dir.path(),
            "bazel",
            "#!/bin/sh\ntrap '' HUP TERM\nexec 3>descendant\nsleep 7 &\nprintf started >&3\nwait\n",
        );
        let started = Instant::now();
        let err = run_bazel_bounded(
            &Core::new(),
            &bazel,
            dir.path(),
            &["info"],
            Instant::now() + Duration::from_secs(2),
            1024,
        )
        .unwrap_err();
        assert!(err.contains("timed out"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(4));

        assert_descendant_writer_closed(reader, started + Duration::from_secs(4));
    }

    fn assert_descendant_writer_closed(mut reader: std::fs::File, deadline: Instant) {
        // The background sleep inherits the FIFO writer. EOF establishes that
        // the writer closed before sleep could end on its own.
        let mut marker = [0; b"started".len()];
        reader
            .read_exact(&mut marker)
            .expect("fake Bazel did not start its descendant before the deadline");
        assert_eq!(&marker, b"started");
        let mut output = Vec::new();
        while let Err(error) = reader.read_to_end(&mut output) {
            assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
            assert!(
                Instant::now() < deadline,
                "the timed-out process group still holds the writer open"
            );
            thread::sleep(Duration::from_millis(10));
        }
        assert!(output.is_empty());
    }

    #[test]
    fn deadline_pipe_times_out_while_the_write_end_is_held() {
        let (reader, _writer) = std::io::pipe().unwrap();
        let mut pipe = DeadlinePipe(reader, Instant::now() + Duration::from_millis(50));
        let started = Instant::now();
        let err = pipe.read(&mut [0u8; 8]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn capture_head_marks_only_bytes_past_the_cap_as_truncated() {
        let mut reader = b"headrest".as_slice();
        assert_eq!(
            capture_head(&mut reader, 4).unwrap(),
            (b"head".to_vec(), true)
        );
        assert!(
            reader.is_empty(),
            "the bytes beyond the cap must be drained"
        );

        let mut reader = b"head".as_slice();
        assert_eq!(
            capture_head(&mut reader, 4).unwrap(),
            (b"head".to_vec(), false)
        );
    }

    #[test]
    fn stderr_tail_cap_preserves_only_the_last_complete_utf8_characters() {
        let input = "first€€last";
        // The byte cap cuts through the first euro sign.
        let bytes = capture_tail(&mut input.as_bytes(), 9).unwrap();
        assert_eq!(bytes, &input.as_bytes()[input.len() - 9..]);
        assert_eq!(utf8_tail(&bytes), "€last");
    }

    #[test]
    fn run_bazel_bounded_fails_when_bazel_cannot_start() {
        let dir = TempDir::new();
        let err = run(
            std::path::Path::new("/nonexistent/zelith-bazel"),
            dir.path(),
            &["info"],
            1024,
        )
        .unwrap_err();
        assert!(err.contains("failed to start bazel info"), "{err}");
    }

    /// The bounded run reports its phases as separate spans: `bazel.wait`
    /// ends at reap and the post-exit pipe drain is its own span. The
    /// recording subscriber runs in a subprocess because span interest is
    /// process-global and parallel tests can rebuild the cache mid-run.
    #[test]
    fn run_bazel_bounded_records_spawn_wait_and_drain_spans() {
        const PROBE: &str = "ZELITH_SPAN_PROBE";
        if std::env::var_os(PROBE).is_some() {
            record_bazel_output_spans();
            println!("Bazel tracing probe completed");
            return;
        }
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "bazel_output::tests::run_bazel_bounded_records_spawn_wait_and_drain_spans",
                "--nocapture",
            ])
            .env(PROBE, "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("Bazel tracing probe completed"), "{stdout}");
    }

    #[derive(Clone, Default)]
    struct SpanNames(std::sync::Arc<std::sync::Mutex<Vec<String>>>);

    impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for SpanNames {
        fn on_new_span(
            &self,
            attrs: &tracing::span::Attributes<'_>,
            _id: &tracing::span::Id,
            _ctx: tracing_subscriber::layer::Context<'_, S>,
        ) {
            self.0
                .lock()
                .unwrap()
                .push(attrs.metadata().name().to_owned());
        }
    }

    fn record_bazel_output_spans() {
        use tracing_subscriber::layer::SubscriberExt;

        let dir = TempDir::new();
        let names = SpanNames::default();
        let subscriber = tracing_subscriber::registry().with(names.clone());
        tracing::subscriber::with_default(subscriber, || {
            tracing::callsite::rebuild_interest_cache();
            let bazel = fake_bazel(dir.path(), "bazel", "#!/bin/sh\nprintf 'ok'\\n");
            run(&bazel, dir.path(), &["info"], 1024).unwrap();
            assert_eq!(
                names.0.lock().unwrap().as_slice(),
                ["bazel.spawn", "bazel.wait", "bazel.drain"]
            );

            // A timed-out wait still joins the readers inside the drain span.
            names.0.lock().unwrap().clear();
            let bazel = fake_bazel(dir.path(), "bazel-sleep", "#!/bin/sh\nsleep 30\n");
            run_bazel_bounded(
                &Core::new(),
                &bazel,
                dir.path(),
                &["info"],
                Instant::now(),
                1024,
            )
            .unwrap_err();
            assert_eq!(
                names.0.lock().unwrap().as_slice(),
                ["bazel.spawn", "bazel.wait", "bazel.drain"]
            );
        });
    }
}

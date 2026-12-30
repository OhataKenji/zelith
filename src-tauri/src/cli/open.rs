//! Only the desktop process owns a pending visit. A visit never registers a
//! workspace with the Bazel runner.
use super::{Link, Page, Result, Store};
use crate::state::Core;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io::{self, Read, Write};
use std::os::unix::fs::FileTypeExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const SOCKET: &str = "open.sock";

pub(crate) struct Inbox {
    pending: Mutex<Option<String>>,
    history: Mutex<HashSet<PathBuf>>,
}

impl Inbox {
    pub fn new(uri: Option<String>) -> Self {
        Self {
            pending: Mutex::new(uri),
            history: Mutex::default(),
        }
    }
}

pub(crate) fn history_workspace(
    app: &AppHandle,
    core: &Arc<Core>,
    path: &str,
) -> std::result::Result<PathBuf, String> {
    crate::registered_workspace(core, path).or_else(|error| {
        app.state::<Inbox>()
            .history
            .lock()
            .expect("history paths")
            .get(std::path::Path::new(path))
            .cloned()
            .ok_or(error)
    })
}

fn validate(store: &Store, link: &Link) -> Result<()> {
    store.validate_filter(&link.filter())?;
    let Some(id) = &link.id else { return Ok(()) };
    store.exact_record(&link.workspace, id)?;
    if let Some(other) = &link.selection.compare_with {
        store.comparison(&link.workspace, id, Some(other))?;
    }
    Ok(())
}

pub(super) fn launch(data: &Path, store: &Store, link: Link) -> Result<()> {
    validate(store, &link)?;
    match UnixStream::connect(data.join(SOCKET)) {
        Ok(mut stream) => return Ok(stream.write_all(link.uri().as_bytes())?),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) => {}
        Err(e) => return Err(e.into()),
    }
    // The same executable works from a checkout and an installed bundle.
    Command::new(std::env::current_exe()?)
        .arg(link.uri())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}

// Only the GUI listens. One connection carries one URI, never a command or a path.
pub(crate) fn listen(app: AppHandle, data: &Path) {
    let data = data.to_owned();
    std::thread::spawn(move || {
        let Ok(listener) = bind(&data) else {
            log::warn!("Could not listen for Zelith links");
            return;
        };
        while let Ok((stream, _)) = listener.accept() {
            let _ = receive(&app, stream);
        }
    });
}

fn bind(data: &Path) -> io::Result<UnixListener> {
    let path = crate::store::private_directory(data)?.join(SOCKET);
    // Leave a running GUI and any unrelated file alone. A crashed GUI can leave a socket.
    if path
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_socket())
        && UnixStream::connect(&path).is_err_and(|e| e.kind() == io::ErrorKind::ConnectionRefused)
    {
        std::fs::remove_file(&path)?;
    }
    UnixListener::bind(path)
}

fn receive(app: &AppHandle, stream: UnixStream) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    let mut uri = String::new();
    stream.take(256 * 1024 + 1).read_to_string(&mut uri)?;
    if uri.len() > 256 * 1024 || !uri.starts_with("zelith://") {
        return Ok(());
    }
    *app.state::<Inbox>().pending.lock().expect("pending visit") = Some(uri);
    let _ = app.emit("cli-open", ());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "history.open", skip_all)]
pub(crate) async fn take_cli_destination(
    app: AppHandle,
    traceparent: Option<String>,
) -> std::result::Result<Option<Value>, String> {
    let Some(uri) = app
        .state::<Inbox>()
        .pending
        .lock()
        .expect("pending visit")
        .take()
    else {
        return Ok(None);
    };
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let span = crate::telemetry::ipc_span(traceparent);
    crate::spawn_in_span(span, move || {
        destination(&data, &uri, &app.state::<Inbox>())
            .map(Some)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "could not open saved history".to_string())?
}

fn destination(data: &Path, uri: &str, inbox: &Inbox) -> Result<Value> {
    let link = Link::parse(uri)?;
    let store = Store::existing(data)?;
    validate(&store, &link)?;
    let ws = store
        .workspaces()?
        .into_iter()
        .find(|w| w.id == link.workspace)
        .ok_or("workspace not found")?;
    let mut filter = serde_json::to_value(link.filter())?;
    filter.as_object_mut().unwrap().remove("workspaceId");
    filter["workspace"] = json!(ws);
    filter["status"] = "all".into();
    let destination = if link.page == Page::Analytics {
        json!({"workspace":ws.path,"page":"analytics","filter":filter,
               "breakdown":link.breakdown.as_deref().unwrap_or("result")})
    } else {
        let selection = &link.selection;
        let mut tab = selection.tab.as_deref().unwrap_or("all").to_owned();
        tab[..1].make_ascii_uppercase();
        let invocation = link.id.map(|id| json!({"id":id, "workspace":ws.path}));
        let test = selection
            .test_log
            .as_ref()
            .map(|label| match &selection.configuration {
                Some(config) => json!({"label":label,"configuration":config}),
                None => json!({"label":label}),
            });
        json!({"workspace":ws.path,"page":"history","filter":filter,"invocation":invocation,
               "tab":tab,"testLog":test,"compareTargetId":selection.compare_with})
    };
    inbox
        .history
        .lock()
        .expect("history paths")
        .insert(ws.path.into());
    Ok(destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::events::test_support::Fixture;

    #[test]
    fn handoff_resolves_only_a_saved_destination() {
        let f = Fixture::new();
        f.complete();
        let store = Store::existing(&f.data).unwrap();
        let ws = store.workspaces().unwrap().pop().unwrap();
        let id = &f.stream.invocation_id;
        let uri = format!(
            "zelith://local/workspaces/{}/invocations/{id}?command=build",
            ws.id
        );
        let inbox = Inbox::new(None);
        let bad = format!("{uri}&tab=compare&compare-with={}", uuid::Uuid::new_v4());
        assert!(destination(&f.data, &bad, &inbox).is_err());
        assert!(inbox.history.lock().unwrap().is_empty());

        let visit = destination(&f.data, &format!("{uri}&tab=logs"), &inbox).unwrap();
        assert_eq!(visit["filter"]["workspace"]["id"], ws.id);
        assert_eq!(visit["filter"]["cmd"], "build");
        assert_eq!(visit["invocation"]["id"], *id);
        assert_eq!(visit["tab"], "Logs");
    }
}

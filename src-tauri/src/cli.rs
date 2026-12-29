//! Non-interactive reads use the same saved records as the desktop app.
mod link;
pub(crate) mod open;

use crate::{detail, store};
use clap::{Parser, Subcommand, ValueEnum};
use link::{Link, Page, Query, Selection, Target};
use serde_json::{Value, json};
use std::io::{self, IsTerminal, Write};
use store::Store;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Parser)]
#[command(
    name = "zelith",
    version,
    about = "Read local Zelith history. Run without arguments to launch the GUI.",
    after_help = "Start with 'zelith workspaces list'. Pass a workspace ID to 'zelith invocations list --workspace ID', then pass rows[].uri to 'zelith invocations view' or 'zelith open'."
)]
enum Cli {
    /// Discover saved workspace IDs.
    #[command(subcommand)]
    Workspaces(Workspaces),
    /// Read daily counts, timings and rankings.
    #[command(subcommand)]
    Analytics(Analytics),
    /// Read saved Bazel invocations.
    #[command(subcommand)]
    Invocations(Invocations),
    /// Show a local Zelith URI in the desktop app.
    Open {
        uri: String,
        #[command(flatten)]
        selection: Selection,
    },
}

#[derive(Subcommand)]
enum Workspaces {
    /// Print saved workspace IDs and paths as JSON.
    List,
}

#[derive(Subcommand)]
enum Analytics {
    /// Print daily statistics and rankings. Pass days[].invocationsUri to invocations list.
    View {
        #[command(flatten)]
        query: Query,
        #[arg(long, value_parser = ["result", "workspace"])]
        breakdown: Option<String>,
    },
}

#[derive(Subcommand)]
enum Invocations {
    /// List the latest 100 matches. Single days sort these by descending duration.
    List(Query),
    /// Read the saved detail, optionally selecting a tab.
    View {
        #[command(flatten)]
        target: Target,
        #[command(flatten)]
        selection: Selection,
    },
    /// Pipe a saved .binpb.zst file to e.g. zstd -dc | unpb.
    Raw {
        #[command(flatten)]
        target: Target,
        kind: Artifact,
    },
}

#[derive(Clone, ValueEnum)]
enum Artifact {
    Bep,
    ExecutionLog,
}

pub(crate) fn execute() -> Result<()> {
    let cli = Cli::parse();
    let data = dirs::data_dir()
        .ok_or("no app data directory")?
        .join("io.github.ohatakenji.zelith");
    let store = Store::existing(&data)?;
    let output = match cli {
        Cli::Workspaces(Workspaces::List) => json!({"workspaces": store.workspaces()?}),
        Cli::Analytics(Analytics::View { query, breakdown }) => {
            analytics(&store, query.link(Page::Analytics, breakdown)?)?
        }
        Cli::Invocations(Invocations::List(query)) => list(&store, query.link(Page::List, None)?)?,
        Cli::Invocations(Invocations::View { target, selection }) => {
            let direct = target.workspace.is_some();
            let mut link = target.link()?;
            link.select(selection)?;
            view(&store, link, direct)?
        }
        Cli::Invocations(Invocations::Raw { target, kind }) => {
            return raw(&store, target.link()?, kind);
        }
        Cli::Open { uri, selection } => {
            let mut link = Link::parse(&uri)?;
            link.select(selection)?;
            return open::launch(&data, &store, link);
        }
    };
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &output)?;
    writeln!(stdout)?;
    Ok(())
}

fn analytics(store: &Store, link: Link) -> Result<Value> {
    let data = store.analytics(&link.filter())?;
    let mut output = serde_json::to_value(&data)?;
    output["uri"] = link.uri().into();
    for (i, day) in data.days.iter().enumerate() {
        if day.count > 0 {
            output["days"][i]["invocationsUri"] = link.on_day(&day.day).uri().into();
        }
    }
    Ok(output)
}

fn list(store: &Store, link: Link) -> Result<Value> {
    let filter = link.filter();
    let mut rows = store.history(&filter)?;
    if rows.len() == store::LIST_LIMIT {
        eprintln!(
            "Showing the latest {} matches. Older matches may exist.",
            rows.len()
        );
    }
    if filter.start.is_some() && filter.start == filter.end {
        rows.sort_by_key(|r| {
            std::cmp::Reverse(
                r.finished_at
                    .zip(r.started_at)
                    .map(|(end, start)| end.saturating_sub(start)),
            )
        });
    }
    let rows: Vec<_> = rows
        .into_iter()
        .map(|r| json!({"record": r, "uri": link.row(&r.id).uri()}))
        .collect();
    Ok(json!({"uri":link.uri(),"rows":rows}))
}

fn view(store: &Store, mut link: Link, direct: bool) -> Result<Value> {
    let id = link.id.as_deref().ok_or("missing invocation ID")?;
    store.validate_filter(&link.filter())?;
    let saved = store.saved(&link.workspace, id)?;
    if direct {
        let filter = store.direct_filter(&saved.record)?;
        link.conditions.start = filter.start;
        link.conditions.end = filter.end;
        link.conditions.command = filter.cmd;
    }
    let choice = &mut link.selection;
    let tab = choice.tab.as_deref().unwrap_or("all");
    let mut output = if tab == "timing" {
        json!({"record":saved.record})
    } else {
        let data = detail::record_detail(saved);
        match tab {
            "logs" => json!({"record":data.record,"log":data.log}),
            "artifacts" => json!({"record":data.record,"artifacts":data.artifacts}),
            "details" | "targets" => json!({"record":data.record,"bep":data.bep}),
            "compare" => {
                let other =
                    store.comparison(&link.workspace, id, choice.compare_with.as_deref())?;
                choice.compare_with = other.as_ref().map(|r| r.record.id.clone());
                let right = other.map(|r| detail::record_detail(r).into_comparison());
                json!({"left":data.into_comparison(),"right":right})
            }
            _ => serde_json::to_value(data)?,
        }
    };
    if matches!(tab, "all" | "targets")
        && let Some(label) = &choice.test_log
    {
        let key = store::TestKey {
            label,
            configuration: choice.configuration.as_deref(),
        };
        output["testLog"] =
            serde_json::to_value(detail::saved_test_log(store, &link.workspace, id, key)?)?;
    }
    output["uri"] = link.uri().into();
    Ok(output)
}

fn raw(store: &Store, link: Link, kind: Artifact) -> Result<()> {
    let mut stdout = io::stdout().lock();
    if stdout.is_terminal() {
        return Err("redirect or pipe the compressed output".into());
    }
    let name = match kind {
        Artifact::Bep => "bep.binpb.zst",
        Artifact::ExecutionLog => store::events::EXECUTION_LOG,
    };
    let id = link.id.as_deref().ok_or("missing invocation ID")?;
    let (mut file, complete) = store.raw(&link.workspace, id, name)?;
    if !complete {
        eprintln!("BEP reception is incomplete. The stream may be truncated.");
    }
    io::copy(&mut file, &mut stdout)?;
    stdout.flush()?;
    Ok(())
}

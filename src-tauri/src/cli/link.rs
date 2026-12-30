//! A link is the selection, not a key into a running GUI's session.
use super::Result;
use crate::store::analytics::Filter;
use clap::Args;
use url::Url;
use uuid::Uuid;

#[derive(Args, Default, Clone, PartialEq)]
pub(super) struct Conditions {
    /// First local day, inclusive. Defaults to 29 days ago.
    #[arg(long, value_name = "YYYY-MM-DD")]
    pub start: Option<String>,
    /// Last local day, inclusive. Defaults to today.
    #[arg(long, value_name = "YYYY-MM-DD")]
    pub end: Option<String>,
    /// A Bazel command, or '*' for all. Defaults to build, test and run.
    #[arg(long)]
    pub command: Option<String>,
    /// Git-relative path of the Bazel workspace.
    #[arg(long)]
    root_relpath: Option<String>,
    /// Match the saved command arguments exactly.
    #[arg(long)]
    command_arguments: Option<String>,
    #[arg(long, value_parser = ["ok", "failed", "interrupted", "unknown"])]
    result: Option<String>,
}

#[derive(Args, Default, Clone, PartialEq)]
pub(super) struct Selection {
    #[arg(long, value_parser = TABS)]
    pub tab: Option<String>,
    #[arg(long)]
    pub test_log: Option<String>,
    #[arg(long, requires = "test_log")]
    pub configuration: Option<String>,
    #[arg(long)]
    pub compare_with: Option<String>,
}

const TABS: [&str; 7] = [
    "all",
    "targets",
    "artifacts",
    "details",
    "logs",
    "timing",
    "compare",
];

#[derive(Args)]
pub(super) struct Query {
    /// Reuse a list or analytics URI instead of flags.
    uri: Option<String>,
    /// Saved workspace ID from 'zelith workspaces list'. Required without a URI.
    #[arg(long, value_name = "UUID")]
    workspace: Option<Uuid>,
    #[command(flatten)]
    conditions: Conditions,
}

#[derive(Args)]
pub(super) struct Target {
    /// Invocation ID with --workspace, or an invocation URI.
    id: String,
    #[arg(long)]
    pub workspace: Option<Uuid>,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Page {
    List,
    Detail,
    Analytics,
}

#[derive(Clone)]
pub(super) struct Link {
    pub workspace: String,
    pub id: Option<String>,
    pub page: Page,
    pub breakdown: Option<String>,
    pub selection: Selection,
    pub conditions: Conditions,
}

impl Query {
    pub fn link(self, page: Page, breakdown: Option<String>) -> Result<Link> {
        if self.uri.is_some()
            && (self.workspace.is_some()
                || self.conditions != Conditions::default()
                || breakdown.is_some())
        {
            return Err("a URI already specifies the workspace and filters".into());
        }
        if let Some(uri) = self.uri {
            return Link::parse(&uri)?.expect_page(page);
        }
        Ok(Link {
            page,
            workspace: self
                .workspace
                .ok_or("specify --workspace UUID or a URI")?
                .to_string(),
            id: None,
            conditions: self.conditions,
            breakdown,
            selection: Selection::default(),
        })
    }
}

impl Target {
    pub fn link(self) -> Result<Link> {
        let Some(workspace) = self.workspace else {
            return Link::parse(&self.id)?.expect_page(Page::Detail);
        };
        Ok(Link {
            page: Page::Detail,
            workspace: workspace.to_string(),
            id: Some(Uuid::parse_str(&self.id)?.to_string()),
            conditions: Conditions::default(),
            breakdown: None,
            selection: Selection::default(),
        })
    }
}

impl Link {
    fn expect_page(self, page: Page) -> Result<Self> {
        if self.page != page {
            return Err("URI does not match the requested view".into());
        }
        Ok(self)
    }

    pub fn filter(&self) -> Filter {
        let c = &self.conditions;
        Filter {
            workspace_id: Some(self.workspace.clone()),
            start: c.start.clone(),
            end: c.end.clone(),
            cmd: c.command.clone(),
            root_relpath: c.root_relpath.clone(),
            command_arguments: c.command_arguments.clone(),
            outcome: c.result.clone(),
        }
    }

    pub fn on_day(&self, day: &str) -> Self {
        let mut link = self.clone();
        link.page = Page::List;
        link.breakdown = None;
        link.conditions.start = Some(day.to_owned());
        link.conditions.end = Some(day.to_owned());
        link
    }

    pub fn row(&self, id: &str) -> Self {
        Self {
            page: Page::Detail,
            id: Some(id.to_owned()),
            ..self.clone()
        }
    }

    pub fn select(&mut self, change: Selection) -> Result<()> {
        if self.page != Page::Detail && change != Selection::default() {
            return Err("select an invocation before selecting a tab".into());
        }
        let s = &mut self.selection;
        if let Some(tab) = change.tab {
            s.tab = Some(tab);
        }
        let tab = s.tab.as_deref().unwrap_or("all");
        if change.test_log.is_some() && !matches!(tab, "all" | "targets") {
            return Err("test logs require All or Targets".into());
        }
        if change.compare_with.is_some() && tab != "compare" {
            return Err("--compare-with requires --tab compare".into());
        }
        if let Some(label) = change.test_log {
            s.test_log = Some(label);
            s.configuration = change.configuration;
        }
        if let Some(id) = change.compare_with {
            s.compare_with = Some(Uuid::parse_str(&id)?.to_string());
        }
        Ok(())
    }

    pub fn uri(&self) -> String {
        let page = if self.page == Page::Analytics {
            "analytics"
        } else {
            "invocations"
        };
        let mut uri = format!("zelith://local/workspaces/{}/{page}", self.workspace);
        if let Some(id) = &self.id {
            uri.push('/');
            uri.push_str(id);
        }
        let c = &self.conditions;
        let s = &self.selection;
        let params = [
            ("start", &c.start),
            ("end", &c.end),
            ("command", &c.command),
            ("root-relpath", &c.root_relpath),
            ("command-arguments", &c.command_arguments),
            ("result", &c.result),
            ("breakdown", &self.breakdown),
            ("tab", &s.tab),
            ("test-log", &s.test_log),
            ("configuration", &s.configuration),
            ("compare-with", &s.compare_with),
        ];
        let query = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(
                params
                    .into_iter()
                    .filter_map(|(k, v)| Some((k, v.as_ref()?))),
            )
            .finish();
        if !query.is_empty() {
            uri.push('?');
            uri.push_str(&query);
        }
        uri
    }

    pub fn parse(input: &str) -> Result<Self> {
        let url = Url::parse(input).map_err(|_| "expected a zelith:// URI")?;
        if &url[..url::Position::BeforePath] != "zelith://local" || url.fragment().is_some() {
            return Err("invalid Zelith URI".into());
        }
        let parts: Vec<_> = url.path().split('/').collect();
        let (workspace, page, id) = match parts.as_slice() {
            ["", "workspaces", ws, "analytics"] => (ws, Page::Analytics, None),
            ["", "workspaces", ws, "invocations"] => (ws, Page::List, None),
            ["", "workspaces", ws, "invocations", id] => {
                (ws, Page::Detail, Some(Uuid::parse_str(id)?.to_string()))
            }
            _ => return Err("invalid Zelith destination".into()),
        };
        let mut link = Self {
            workspace: Uuid::parse_str(workspace)?.to_string(),
            page,
            id,
            conditions: Conditions::default(),
            breakdown: None,
            selection: Selection::default(),
        };
        for (key, value) in url.query_pairs() {
            link.set_parameter(&key, value.into_owned())?;
        }
        if link.selection.configuration.is_some() && link.selection.test_log.is_none() {
            return Err("configuration requires a test log".into());
        }
        Ok(link)
    }

    fn set_parameter(&mut self, key: &str, mut value: String) -> Result<()> {
        let c = &mut self.conditions;
        let s = &mut self.selection;
        let detail = self.page == Page::Detail;
        let slot = match key {
            "start" => &mut c.start,
            "end" => &mut c.end,
            "command" => &mut c.command,
            "root-relpath" => &mut c.root_relpath,
            "command-arguments" => &mut c.command_arguments,
            "result" => &mut c.result,
            "breakdown"
                if self.page == Page::Analytics
                    && matches!(value.as_str(), "workspace" | "result") =>
            {
                &mut self.breakdown
            }
            "tab" if detail && TABS.contains(&value.as_str()) => &mut s.tab,
            "test-log" if detail => &mut s.test_log,
            "configuration" if detail => &mut s.configuration,
            "compare-with" if detail => {
                value = Uuid::parse_str(&value)?.to_string();
                &mut s.compare_with
            }
            _ => return Err("invalid parameter for Zelith destination".into()),
        };
        if slot.replace(value).is_some() {
            return Err("duplicate URI parameter".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{Link, Page};

    const WORKSPACE: &str = "3115128a-f3c9-44f2-adf7-9e12749b20e4";
    const INVOCATION: &str = "ae85b507-2a19-4c6b-a8dc-53d746fdd439";

    #[test]
    fn detail_uri_preserves_filters_and_test_selection() {
        let input = format!(
            "zelith://local/workspaces/{WORKSPACE}/invocations/{INVOCATION}\
             ?root-relpath=&command-arguments=--define%3Dx%26y%2Bz+%2F%2Fapp%3Atest\
             &tab=targets&test-log=%2F%2Fapp%3Atest&configuration=cfg"
        );
        let link = Link::parse(&Link::parse(&input).unwrap().uri())
            .unwrap()
            .expect_page(Page::Detail)
            .unwrap();
        assert_eq!(link.conditions.root_relpath.as_deref(), Some(""));
        assert_eq!(
            link.conditions.command_arguments.as_deref(),
            Some("--define=x&y+z //app:test")
        );
        assert_eq!(link.selection.tab.as_deref(), Some("targets"));
        assert_eq!(link.selection.test_log.as_deref(), Some("//app:test"));
        assert_eq!(link.selection.configuration.as_deref(), Some("cfg"));
    }

    #[test]
    fn rejects_invalid_history_uris() {
        let path = format!("local/workspaces/{WORKSPACE}/invocations");
        for input in [
            format!("zelith://{path}?command=test&command=build"),
            format!("zelith://{path}?tab=targets"),
            format!("https://{path}"),
        ] {
            assert!(Link::parse(&input).is_err(), "{input}");
        }
    }
}

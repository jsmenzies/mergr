use std::collections::BTreeMap;
use std::env;

use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
pub struct PaneInfo {
    pub pane_id: Option<String>,
    pub workspace_id: Option<String>,
    pub tab_id: Option<String>,
    pub focused: Option<bool>,
    pub cwd: Option<String>,
    pub foreground_cwd: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct WorkspaceInfo {
    pub workspace_id: Option<String>,
    pub active_tab_id: Option<String>,
    pub cwd: Option<String>,
    #[serde(default)]
    pub tokens: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct LayoutRect {
    pub x: Option<u16>,
    pub y: Option<u16>,
    pub width: Option<u16>,
    pub height: Option<u16>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct LayoutInfo {
    pub workspace_id: Option<String>,
    pub focused_pane_id: Option<String>,
    pub area: Option<LayoutRect>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Snapshot {
    #[serde(default)]
    pub workspaces: Vec<WorkspaceInfo>,
    #[serde(default)]
    pub panes: Vec<PaneInfo>,
    #[serde(default)]
    pub layouts: Vec<LayoutInfo>,
    pub focused_pane_id: Option<String>,
    pub focused_workspace_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct WorkspaceTarget {
    pub workspace_id: String,
    pub cwd: Option<String>,
    pub row_width: Option<usize>,
    pub has_pull_request_rows: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
struct PluginContext {
    pane: Option<PaneInfo>,
    focused_pane: Option<PaneInfo>,
    focused_pane_id: Option<String>,
    focused_pane_cwd: Option<String>,
    pane_id: Option<String>,
    workspace: Option<WorkspaceInfo>,
    workspace_id: Option<String>,
    workspace_cwd: Option<String>,
    cwd: Option<String>,
}

pub fn current_target(snapshot: &Snapshot) -> Option<WorkspaceTarget> {
    let context = env::var("HERDR_PLUGIN_CONTEXT_JSON")
        .ok()
        .and_then(|value| serde_json::from_str::<PluginContext>(&value).ok())
        .unwrap_or_default();

    let pane_id = env::var("HERDR_PANE_ID")
        .ok()
        .or_else(|| context.pane.as_ref().and_then(|pane| pane.pane_id.clone()))
        .or_else(|| {
            context
                .focused_pane
                .as_ref()
                .and_then(|pane| pane.pane_id.clone())
        })
        .or(context.focused_pane_id.clone())
        .or(context.pane_id.clone())
        .or_else(|| snapshot.focused_pane_id.clone());

    let workspace_id = env::var("HERDR_WORKSPACE_ID")
        .ok()
        .or_else(|| {
            context
                .workspace
                .as_ref()
                .and_then(|workspace| workspace.workspace_id.clone())
        })
        .or(context.workspace_id.clone())
        .or_else(|| snapshot.focused_workspace_id.clone());

    let pane = pane_id
        .as_deref()
        .and_then(|id| {
            snapshot
                .panes
                .iter()
                .find(|pane| pane.pane_id.as_deref() == Some(id))
        })
        .or(context.pane.as_ref())
        .or(context.focused_pane.as_ref());

    let resolved_workspace_id =
        workspace_id.or_else(|| pane.and_then(|pane| pane.workspace_id.clone()))?;
    let workspace = snapshot
        .workspaces
        .iter()
        .find(|workspace| workspace.workspace_id.as_deref() == Some(&resolved_workspace_id))
        .or(context.workspace.as_ref());

    let cwd = pane
        .and_then(|pane| pane.cwd.clone().or_else(|| pane.foreground_cwd.clone()))
        .or(context.focused_pane_cwd)
        .or_else(|| workspace.and_then(|workspace| workspace.cwd.clone()))
        .or(context.workspace_cwd)
        .or(context.cwd)
        .or_else(|| {
            workspace_cwd(
                snapshot,
                &resolved_workspace_id,
                workspace.and_then(|workspace| workspace.active_tab_id.as_deref()),
            )
        });

    Some(WorkspaceTarget {
        row_width: sidebar_row_width(snapshot, &resolved_workspace_id),
        workspace_id: resolved_workspace_id,
        cwd,
        has_pull_request_rows: workspace.is_some_and(WorkspaceInfo::has_pull_request_rows),
    })
}

pub fn all_targets(snapshot: &Snapshot) -> Vec<WorkspaceTarget> {
    snapshot
        .workspaces
        .iter()
        .filter_map(|workspace| {
            let workspace_id = workspace.workspace_id.clone()?;
            let cwd = workspace_cwd(snapshot, &workspace_id, workspace.active_tab_id.as_deref())
                .or_else(|| workspace.cwd.clone());
            Some(WorkspaceTarget {
                row_width: sidebar_row_width(snapshot, &workspace_id),
                workspace_id,
                cwd,
                has_pull_request_rows: workspace.has_pull_request_rows(),
            })
        })
        .collect()
}

pub fn workspace_target(snapshot: &Snapshot, workspace_id: &str) -> Option<WorkspaceTarget> {
    let workspace = snapshot
        .workspaces
        .iter()
        .find(|workspace| workspace.workspace_id.as_deref() == Some(workspace_id))?;
    let cwd = workspace_cwd(snapshot, workspace_id, workspace.active_tab_id.as_deref())
        .or_else(|| workspace.cwd.clone());
    Some(WorkspaceTarget {
        row_width: sidebar_row_width(snapshot, workspace_id),
        workspace_id: workspace_id.to_owned(),
        cwd,
        has_pull_request_rows: workspace.has_pull_request_rows(),
    })
}

impl WorkspaceInfo {
    fn has_pull_request_rows(&self) -> bool {
        self.tokens.contains_key("pr_count")
    }
}

fn workspace_cwd(
    snapshot: &Snapshot,
    workspace_id: &str,
    active_tab_id: Option<&str>,
) -> Option<String> {
    let panes: Vec<_> = snapshot
        .panes
        .iter()
        .filter(|pane| pane.workspace_id.as_deref() == Some(workspace_id))
        .collect();
    let pane = panes
        .iter()
        .copied()
        .find(|pane| pane.focused == Some(true))
        .or_else(|| {
            active_tab_id.and_then(|tab_id| {
                panes
                    .iter()
                    .copied()
                    .find(|pane| pane.tab_id.as_deref() == Some(tab_id))
            })
        })
        .or_else(|| panes.first().copied())?;
    pane.cwd.clone().or_else(|| pane.foreground_cwd.clone())
}

fn sidebar_row_width(snapshot: &Snapshot, workspace_id: &str) -> Option<usize> {
    let sidebar_width = snapshot
        .layouts
        .iter()
        .find(|layout| layout.workspace_id.as_deref() == Some(workspace_id))
        .and_then(|layout| layout.area.as_ref())
        .and_then(|area| area.x)?;
    (sidebar_width > 5).then(|| usize::from(sidebar_width - 5))
}

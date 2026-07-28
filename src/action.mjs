import { spawnSync } from "node:child_process";
import {
  fetchRepositoryPrsAsync,
  fitSidebarTitle,
  readConfig,
  repositoryHasRemote,
  repositorySettings,
  resolveInvocation,
  resolveRepositoryAsync,
  resolveRepositoryRoot,
  resolveWorkspaceCwd,
  resultValue,
  runJson,
  sidebarMetadata,
  writeConfig,
} from "./lib.mjs";

const herdr = process.env.HERDR_BIN_PATH ?? "herdr";
const refreshConcurrency = 5;
const sidebarTokens = [
  "pr_count",
  ...Array.from({ length: 5 }, (_, index) => ["bad", "wait", "good", "open"]
    .flatMap((kind) => [
      `pr_${index + 1}_${kind}_title`,
      `pr_${index + 1}_${kind}_status`,
    ]))
    .flat(),
];

function herdrCommand(args, options = {}) {
  const result = spawnSync(herdr, args, {
    encoding: "utf8",
    stdio: options.quiet ? "ignore" : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`herdr exited with status ${result.status}`);
}

function notify(title, body) {
  try {
    herdrCommand(["notification", "show", title, "--body", body], { quiet: true });
  } catch {
    // Notifications may be disabled or unavailable during startup.
  }
}

function reportSidebar(workspaceId, metadata = {}) {
  if (!workspaceId) return;
  for (let offset = 0; offset < sidebarTokens.length; offset += 16) {
    const args = [
      "workspace",
      "report-metadata",
      workspaceId,
      "--source",
      "plugin:mergr",
    ];
    for (const token of sidebarTokens.slice(offset, offset + 16)) {
      if (metadata[token]) args.push("--token", `${token}=${metadata[token]}`);
      else args.push("--clear-token", token);
    }
    herdrCommand(args, { quiet: true });
  }
}

function clearSidebar(workspaceId) {
  reportSidebar(workspaceId);
}

function sidebarRowWidth(workspaceId) {
  const paneResponse = runJson(herdr, ["pane", "list", "--workspace", workspaceId]);
  const pane = (resultValue(paneResponse, "panes") ?? [])[0];
  if (!pane) return undefined;
  const layoutResponse = runJson(herdr, ["pane", "layout", "--pane", pane.pane_id]);
  const sidebarWidth = resultValue(layoutResponse, "layout")?.area?.x;
  // Expanded content, row indentation, and a possible scrollbar consume five cells.
  return Number.isInteger(sidebarWidth) && sidebarWidth > 5 ? sidebarWidth - 5 : undefined;
}

async function refreshWorkspace(
  workspaceId,
  cwd,
  busyLabel = "Refreshing PRs",
) {
  if (!workspaceId || !cwd) return;
  let repositoryFound = false;
  try {
    const root = await resolveRepositoryRoot(cwd);
    if (!root) {
      clearSidebar(workspaceId);
      return;
    }
    if (!await repositoryHasRemote(root)) {
      clearSidebar(workspaceId);
      return;
    }
    repositoryFound = true;
    const repository = await resolveRepositoryAsync(root);
    const settings = repositorySettings(repository.nameWithOwner);
    if (!settings.enabled) {
      clearSidebar(workspaceId);
      return;
    }
    reportSidebar(workspaceId, {
      pr_1_wait_title: fitSidebarTitle(busyLabel, "◷", sidebarRowWidth(workspaceId)),
      pr_1_wait_status: "◷",
    });
    const prs = await fetchRepositoryPrsAsync(
      repository.nameWithOwner,
      repository.root,
      settings,
    );
    const metadata = sidebarMetadata(prs, sidebarRowWidth(workspaceId), settings.maxRows);
    if (!metadata.pr_count) {
      clearSidebar(workspaceId);
      return;
    }
    reportSidebar(workspaceId, metadata);
  } catch (error) {
    if (repositoryFound) {
      const width = sidebarRowWidth(workspaceId);
      reportSidebar(workspaceId, {
        pr_1_bad_title: fitSidebarTitle("Refresh failed", "✕", width),
        pr_1_bad_status: "✕",
      });
      console.error(`mergr: ${error instanceof Error ? error.message : String(error)}`);
    } else clearSidebar(workspaceId);
  }
}

async function refresh() {
  const invocation = resolveInvocation(herdr);
  await refreshWorkspace(invocation.workspaceId, invocation.cwd);
}

async function forEachConcurrent(items, callback) {
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const item = items[nextIndex];
      nextIndex += 1;
      await callback(item);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(refreshConcurrency, items.length) }, () => worker()),
  );
}

async function refreshAll(busyLabel) {
  let response;
  try {
    response = runJson(herdr, ["workspace", "list"]);
  } catch {
    return;
  }
  const workspaces = resultValue(response, "workspaces") ?? [];
  await forEachConcurrent(workspaces, async (workspace) => {
    try {
      const cwd = resolveWorkspaceCwd(herdr, workspace.workspace_id, workspace.active_tab_id);
      await refreshWorkspace(workspace.workspace_id, cwd, busyLabel);
    } catch {
      // Closed or pane-less workspaces have no repository metadata to refresh.
    }
  });
}

async function cycleFilter() {
  const config = readConfig();
  const presets = [
    { label: "all PRs", author: "any", branch: "all" },
    { label: "authored by me", author: "@me", branch: "all" },
    { label: "current branch", author: "any", branch: "current" },
  ];
  const current = presets.findIndex((preset) => preset.author === config.filters.author
    && preset.branch === config.filters.branch);
  const next = presets[(current + 1) % presets.length];
  config.filters = { author: next.author, branch: next.branch };
  writeConfig(config);
  await refreshAll(`Filtering: ${next.label}`);
  notify("mergr filter", next.label);
  console.log(`mergr filter: ${next.label}`);
}

async function toggleSidebar() {
  const config = readConfig();
  config.enabled = !config.enabled;
  writeConfig(config);
  await refreshAll();
  const state = config.enabled ? "shown" : "hidden";
  notify("mergr sidebar", state);
  console.log(`mergr sidebar: ${state}`);
}

const [command = "refresh"] = process.argv.slice(2);

try {
  if (command === "refresh") await refresh();
  else if (command === "refresh-all") await refreshAll();
  else if (command === "filter-cycle") await cycleFilter();
  else if (command === "sidebar-toggle") await toggleSidebar();
  else throw new Error(`unknown command: ${command}`);
} catch (error) {
  console.error(`mergr: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 10 * 1024 * 1024;

const PR_FIELDS = [
  "title",
  "state",
  "reviewDecision",
  "mergeStateStatus",
  "statusCheckRollup",
  "updatedAt",
].join(",");

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeout ?? 20_000,
    maxBuffer: MAX_BUFFER,
  }).trim();
}

export function runJson(command, args, options) {
  const output = run(command, args, options);
  return output ? JSON.parse(output) : null;
}

async function runAsync(command, args, options = {}) {
  const { stdout } = await execFileAsync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    timeout: options.timeout ?? 20_000,
    maxBuffer: MAX_BUFFER,
  });
  return stdout.trim();
}

async function runJsonAsync(command, args, options) {
  const output = await runAsync(command, args, options);
  return output ? JSON.parse(output) : null;
}

function parseContext(value = process.env.HERDR_PLUGIN_CONTEXT_JSON) {
  if (!value) return {};
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

export function resultValue(response, key) {
  return response?.result?.[key] ?? response?.[key] ?? null;
}

export function resolveWorkspaceCwd(herdr, workspaceId, activeTabId) {
  if (!workspaceId) return null;
  const response = runJson(herdr, ["pane", "list", "--workspace", workspaceId]);
  const panes = resultValue(response, "panes") ?? [];
  const pane = panes.find((item) => item.focused)
    ?? panes.find((item) => item.tab_id === activeTabId)
    ?? panes[0];
  return pane?.cwd ?? pane?.foreground_cwd ?? null;
}

export function resolveInvocation(herdr = process.env.HERDR_BIN_PATH ?? "herdr") {
  const context = parseContext();
  const paneId = process.env.HERDR_PANE_ID
    ?? context.pane?.pane_id
    ?? context.focused_pane?.pane_id
    ?? context.focused_pane_id
    ?? context.pane_id;
  const workspaceId = process.env.HERDR_WORKSPACE_ID
    ?? context.workspace?.workspace_id
    ?? context.workspace_id;

  let pane = context.pane ?? context.focused_pane ?? null;
  if (paneId) {
    try {
      pane = resultValue(runJson(herdr, ["pane", "get", paneId]), "pane") ?? pane;
    } catch {
      // Invocation context is still useful if the pane moved or closed.
    }
  }

  let workspace = context.workspace ?? null;
  if (workspaceId) {
    try {
      workspace = resultValue(runJson(herdr, ["workspace", "get", workspaceId]), "workspace")
        ?? workspace;
    } catch {
      // Event contexts can outlive the resource that emitted them.
    }
  }

  const resolvedWorkspaceId = workspaceId ?? pane?.workspace_id;
  let cwd = pane?.cwd
    ?? pane?.foreground_cwd
    ?? context.focused_pane_cwd
    ?? workspace?.cwd
    ?? context.workspace_cwd
    ?? context.cwd
    ?? null;
  if (!cwd && resolvedWorkspaceId) {
    try {
      cwd = resolveWorkspaceCwd(herdr, resolvedWorkspaceId, workspace?.active_tab_id);
    } catch {
      // A workspace without live panes has no repository context to report.
    }
  }

  return { paneId, workspaceId: resolvedWorkspaceId, cwd };
}

export async function resolveRepositoryRoot(cwd) {
  if (!cwd) return null;
  try {
    return await runAsync("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  } catch {
    return null;
  }
}

export async function repositoryHasRemote(root) {
  try {
    return Boolean(await runAsync("git", ["-C", root, "remote"]));
  } catch {
    return false;
  }
}

export async function resolveRepositoryAsync(root) {
  const repository = await runJsonAsync(
    "gh",
    ["repo", "view", "--json", "nameWithOwner"],
    { cwd: root },
  );
  return { ...repository, root };
}

export function configDirectory() {
  return process.env.HERDR_PLUGIN_CONFIG_DIR
    ?? join(homedir(), ".config", "herdr", "plugins", "config", "mergr");
}

const DEFAULT_CONFIG = {
  enabled: true,
  maxRows: 3,
  filters: { author: "@me", branch: "all" },
  repositories: {},
};

function configError(message) {
  throw new Error(`invalid mergr config: ${message}`);
}

function validateKeys(value, allowed, path) {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown) configError(`${path}.${unknown} is not supported`);
}

function validateAuthor(author, path) {
  if (author === "any" || author === "@me") return author;
  if (typeof author !== "string" || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(author)) {
    configError(`${path} must be "any", "@me", or a GitHub username`);
  }
  return author;
}

function validateBranch(branch, path) {
  if (branch !== "all" && branch !== "current") {
    configError(`${path} must be "all" or "current"`);
  }
  return branch;
}

function validateMaxRows(maxRows, path) {
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 5) {
    configError(`${path} must be an integer from 1 to 5`);
  }
  return maxRows;
}

export function normalizeConfig(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    configError("the root must be an object");
  }
  const filters = value.filters ?? {};
  const repositoryValues = value.repositories ?? {};
  if (typeof filters !== "object" || Array.isArray(filters)) configError("filters must be an object");
  if (!repositoryValues || typeof repositoryValues !== "object" || Array.isArray(repositoryValues)) {
    configError("repositories must be an object");
  }
  validateKeys(value, ["$schema", "enabled", "maxRows", "filters", "repositories"], "config");
  validateKeys(filters, ["author", "branch"], "filters");
  if (value.$schema !== undefined && typeof value.$schema !== "string") {
    configError("$schema must be a string");
  }

  const enabled = value.enabled ?? DEFAULT_CONFIG.enabled;
  if (typeof enabled !== "boolean") configError("enabled must be a boolean");
  const config = {
    enabled,
    maxRows: validateMaxRows(value.maxRows ?? DEFAULT_CONFIG.maxRows, "maxRows"),
    filters: {
      author: validateAuthor(filters.author ?? DEFAULT_CONFIG.filters.author, "filters.author"),
      branch: validateBranch(filters.branch ?? DEFAULT_CONFIG.filters.branch, "filters.branch"),
    },
    repositories: {},
  };
  if (value.$schema) config.$schema = value.$schema;

  for (const [repository, override] of Object.entries(repositoryValues)) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) {
      configError(`repositories key ${JSON.stringify(repository)} must be owner/repo`);
    }
    if (!override || typeof override !== "object" || Array.isArray(override)) {
      configError(`repositories.${repository} must be an object`);
    }
    validateKeys(
      override,
      ["enabled", "maxRows", "author", "branch"],
      `repositories.${repository}`,
    );
    const normalized = {};
    if (override.enabled !== undefined) {
      if (typeof override.enabled !== "boolean") {
        configError(`repositories.${repository}.enabled must be a boolean`);
      }
      normalized.enabled = override.enabled;
    }
    if (override.maxRows !== undefined) {
      normalized.maxRows = validateMaxRows(
        override.maxRows,
        `repositories.${repository}.maxRows`,
      );
    }
    if (override.author !== undefined) {
      normalized.author = validateAuthor(override.author, `repositories.${repository}.author`);
    }
    if (override.branch !== undefined) {
      normalized.branch = validateBranch(override.branch, `repositories.${repository}.branch`);
    }
    config.repositories[repository] = normalized;
  }
  return config;
}

export function readConfig() {
  let value;
  try {
    value = JSON.parse(readFileSync(join(configDirectory(), "config.json"), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return structuredClone(DEFAULT_CONFIG);
    throw new Error(`invalid mergr config: ${error instanceof Error ? error.message : String(error)}`);
  }
  return normalizeConfig(value);
}

export function writeConfig(value) {
  const config = normalizeConfig(value);
  const directory = configDirectory();
  const destination = join(directory, "config.json");
  const temporary = `${destination}.${process.pid}.tmp`;
  mkdirSync(directory, { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(temporary, destination);
  return config;
}

export function repositorySettings(repository, config = readConfig()) {
  const override = config.repositories[repository] ?? {};
  return {
    enabled: override.enabled ?? config.enabled,
    maxRows: override.maxRows ?? config.maxRows,
    author: override.author ?? config.filters.author,
    branch: override.branch ?? config.filters.branch,
  };
}

export function checkStatus(checks = []) {
  if (!checks.length) return "none";

  const failing = new Set([
    "ACTION_REQUIRED",
    "CANCELLED",
    "ERROR",
    "FAILURE",
    "STALE",
    "STARTUP_FAILURE",
    "TIMED_OUT",
  ]);
  const pending = new Set(["EXPECTED", "IN_PROGRESS", "PENDING", "QUEUED", "REQUESTED", "WAITING"]);

  for (const check of checks) {
    if (failing.has(check.conclusion) || failing.has(check.state)) return "fail";
  }
  for (const check of checks) {
    if (pending.has(check.status) || pending.has(check.state) || check.status === "IN_PROGRESS") {
      return "pending";
    }
  }
  return "pass";
}

function normalizePr(pr) {
  return {
    ...pr,
    ci: checkStatus(pr.statusCheckRollup),
    review: pr.reviewDecision || "NONE",
  };
}

export async function fetchRepositoryPrsAsync(
  repository,
  cwd,
  settings = repositorySettings(repository),
) {
  const args = [
    "pr",
    "list",
    "--repo",
    repository,
    "--limit",
    "50",
    "--json",
    PR_FIELDS,
  ];
  if (settings.author !== "any") args.push("--author", settings.author);
  if (settings.branch === "current") {
    const branch = await runAsync("git", ["-C", cwd, "branch", "--show-current"]);
    if (!branch) return [];
    args.push("--head", branch);
  }
  const prs = await runJsonAsync("gh", args) ?? [];
  return prs.map(normalizePr);
}

function displayTitle(title) {
  return String(title ?? "Untitled")
    .replace(/\s+/g, " ")
    .trim();
}

const SIDEBAR_SEPARATOR_WIDTH = 3;
const INVISIBLE_CELL = "⠀";

function cellWidth(value) {
  return Array.from(value).length;
}

export function fitSidebarTitle(title, reason, rowWidth) {
  if (!reason || !Number.isInteger(rowWidth) || rowWidth <= SIDEBAR_SEPARATOR_WIDTH) {
    return title;
  }
  const budget = Math.max(1, rowWidth - SIDEBAR_SEPARATOR_WIDTH - cellWidth(reason));
  const width = cellWidth(title);
  if (width < budget) return `${title}${INVISIBLE_CELL.repeat(budget - width)}`;
  if (width <= budget) return title;
  if (budget <= 3) return Array.from(title).slice(0, budget).join("");
  return `${Array.from(title).slice(0, budget - 3).join("")}...`;
}

function sidebarPrStatus(pr) {
  const title = displayTitle(pr.title);
  if (pr.mergeStateStatus === "DIRTY") {
    return { kind: "bad", priority: 0, title, icon: "✕" };
  }
  if (pr.ci === "fail") {
    return { kind: "bad", priority: 0, title, icon: "✕" };
  }
  if (pr.review === "CHANGES_REQUESTED") {
    return { kind: "bad", priority: 0, title, icon: "✕" };
  }
  if (pr.ci === "pending") {
    return { kind: "wait", priority: 1, title, icon: "◷" };
  }
  if (pr.review === "REVIEW_REQUIRED") {
    return { kind: "wait", priority: 1, title, icon: "◷" };
  }
  if (pr.ci === "pass") {
    return { kind: "good", priority: 3, title, icon: "✓" };
  }
  return { kind: "open", priority: 2, title, icon: "•" };
}

export function sidebarMetadata(prs, rowWidth, maxRows = DEFAULT_CONFIG.maxRows) {
  const open = prs.filter((pr) => pr.state === "OPEN");
  if (!open.length) return {};

  const rows = open
    .map((pr) => ({ pr, status: sidebarPrStatus(pr) }))
    .sort((a, b) => a.status.priority - b.status.priority
      || Date.parse(b.pr.updatedAt ?? 0) - Date.parse(a.pr.updatedAt ?? 0))
    .slice(0, validateMaxRows(maxRows, "maxRows"));
  const metadata = { pr_count: `PRs ${open.length}` };
  rows.forEach(({ status }, index) => {
    const prefix = `pr_${index + 1}_${status.kind}`;
    metadata[`${prefix}_title`] = fitSidebarTitle(status.title, status.icon, rowWidth);
    metadata[`${prefix}_status`] = status.icon;
  });
  return metadata;
}

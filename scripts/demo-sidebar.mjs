// Push fake mergr sidebar tokens to Herdr workspaces for a screenshot.
//
// Usage:
//   node scripts/demo-sidebar.mjs                       # match workspaces by cwd basename
//   node scripts/demo-sidebar.mjs <api> <web> <infra>   # explicit workspace ids in order
//   node scripts/demo-sidebar.mjs --clear               # remove demo tokens (matched)
//   node scripts/demo-sidebar.mjs --clear <ids...>      # remove demo tokens (explicit)
//
// The tokens are produced by the same sidebarMetadata() the plugin uses at
// runtime, so the sidebar rows are pixel-identical to a real refresh.

import { spawnSync } from "node:child_process";
import { sidebarMetadata } from "../src/lib.mjs";

const HERDR = process.env.HERDR_BIN_PATH ?? "herdr";
const SOURCE = "plugin:mergr-demo";
const FALLBACK_ROW_WIDTH = 55;

const SIDEBAR_TOKENS = [
  "pr_count",
  ...[1, 2, 3, 4, 5].flatMap((slot) => ["bad", "wait", "good", "open"]
    .flatMap((kind) => [`pr_${slot}_${kind}_title`, `pr_${slot}_${kind}_status`])),
];

const FIXTURES = {
  "acme-api": [
    { state: "OPEN", title: "Fix N+1 query on /users endpoint", ci: "fail",    review: null,                 mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T10:00:00Z" },
    { state: "OPEN", title: "Rate limit public API routes with sliding window", ci: "pass", review: "REVIEW_REQUIRED", mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T09:00:00Z" },
    { state: "OPEN", title: "Bump fastify to 4.28.1",                            ci: "pass", review: "APPROVED",        mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T08:00:00Z" },
    { state: "OPEN", title: "Add request id middleware",                         ci: "pass", review: "APPROVED",        mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T07:00:00Z" },
    { state: "OPEN", title: "Refactor auth guard",                               ci: "pass", review: "APPROVED",        mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T06:00:00Z" },
  ],
  "acme-web": [
    { state: "OPEN", title: "Redesign onboarding flow",                          ci: "pending", review: null,           mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T10:00:00Z" },
    { state: "OPEN", title: "Update dependency @tanstack/react-query to v5",     ci: "pass",    review: "APPROVED",     mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T09:00:00Z" },
  ],
  "acme-infra": [
    { state: "OPEN", title: "Terraform: rotate RDS credentials",                 ci: "pass", review: null,               mergeStateStatus: "DIRTY", updatedAt: "2026-07-27T10:00:00Z" },
    { state: "OPEN", title: "Migrate CI to self-hosted runners for cost",        ci: "pending", review: null,            mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T09:00:00Z" },
    { state: "OPEN", title: "Bump kubernetes provider to 2.35",                  ci: "pending", review: null,            mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T08:00:00Z" },
    { state: "OPEN", title: "Grafana dashboard for pod restarts",                ci: "pass", review: "APPROVED",         mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T07:00:00Z" },
    { state: "OPEN", title: "Add pagerduty escalation policy",                   ci: "pass", review: "APPROVED",         mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T06:00:00Z" },
    { state: "OPEN", title: "Enable KMS for S3 buckets",                         ci: "pass", review: "APPROVED",         mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T05:00:00Z" },
    { state: "OPEN", title: "Set retention on cloudwatch groups",                ci: "pass", review: "APPROVED",         mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T04:00:00Z" },
    { state: "OPEN", title: "Split monitoring module",                           ci: "pass", review: "APPROVED",         mergeStateStatus: "CLEAN", updatedAt: "2026-07-27T03:00:00Z" },
  ],
};

const ORDER = ["acme-api", "acme-web", "acme-infra"];

function herdrJson(args) {
  const res = spawnSync(HERDR, args, { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`herdr ${args.join(" ")} failed: ${res.stderr.trim()}`);
  return res.stdout ? JSON.parse(res.stdout) : null;
}

function herdrRun(args) {
  const res = spawnSync(HERDR, args, { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`herdr ${args.join(" ")} failed: ${res.stderr.trim()}`);
}

function valueOf(response, key) {
  return response?.result?.[key] ?? response?.[key] ?? null;
}

function matchWorkspacesByLabel() {
  const response = herdrJson(["workspace", "list"]);
  const workspaces = valueOf(response, "workspaces") ?? [];
  const out = {};
  for (const workspace of workspaces) {
    if (workspace.label) out[workspace.label] = workspace.workspace_id;
  }
  return out;
}

function sidebarRowWidth(workspaceId) {
  try {
    const paneResp = herdrJson(["pane", "list", "--workspace", workspaceId]);
    const paneId = (valueOf(paneResp, "panes") ?? [])[0]?.pane_id;
    if (!paneId) return FALLBACK_ROW_WIDTH;
    const layoutResp = herdrJson(["pane", "layout", "--pane", paneId]);
    const x = valueOf(layoutResp, "layout")?.area?.x;
    return Number.isInteger(x) && x > 5 ? x - 5 : FALLBACK_ROW_WIDTH;
  } catch {
    return FALLBACK_ROW_WIDTH;
  }
}

function report(workspaceId, metadata) {
  for (let offset = 0; offset < SIDEBAR_TOKENS.length; offset += 16) {
    const args = ["workspace", "report-metadata", workspaceId, "--source", SOURCE];
    for (const token of SIDEBAR_TOKENS.slice(offset, offset + 16)) {
      if (metadata[token]) args.push("--token", `${token}=${metadata[token]}`);
      else args.push("--clear-token", token);
    }
    herdrRun(args);
  }
}

const args = process.argv.slice(2);
const clear = args.includes("--clear");
const positional = args.filter((arg) => arg !== "--clear");

let idsByName;
if (positional.length === ORDER.length) {
  idsByName = Object.fromEntries(ORDER.map((name, i) => [name, positional[i]]));
} else if (positional.length === 0) {
  const matched = matchWorkspacesByLabel();
  const missing = ORDER.filter((name) => !matched[name]);
  if (missing.length) {
    console.error(`No Herdr workspace found with label: ${missing.join(", ")}`);
    console.error(`Rename workspaces to: ${ORDER.join(", ")}`);
    console.error(`Or pass three ids explicitly: node scripts/demo-sidebar.mjs <api> <web> <infra>`);
    process.exit(1);
  }
  idsByName = Object.fromEntries(ORDER.map((name) => [name, matched[name]]));
} else {
  console.error(`Expected 0 or ${ORDER.length} workspace ids, got ${positional.length}`);
  process.exit(1);
}

for (const name of ORDER) {
  const id = idsByName[name];
  if (clear) {
    report(id, {});
    console.log(`cleared ${name} (${id})`);
  } else {
    const metadata = sidebarMetadata(FIXTURES[name], sidebarRowWidth(id), 5);
    report(id, metadata);
    console.log(`pushed ${name} (${id}): ${metadata.pr_count}`);
  }
}

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkStatus,
  fitSidebarTitle,
  normalizeConfig,
  repositoryHasRemote,
  repositorySettings,
  sidebarMetadata,
} from "../src/lib.mjs";

test("normalizes composable filters and repository overrides", () => {
  assert.deepEqual(normalizeConfig({}), {
    enabled: true,
    maxRows: 3,
    filters: { author: "@me", branch: "all" },
    repositories: {},
  });

  const config = normalizeConfig({
    enabled: true,
    maxRows: 4,
    filters: { author: "@me", branch: "all" },
    repositories: {
      "owner/repo": { enabled: false, branch: "current", maxRows: 2 },
    },
  });

  assert.deepEqual(repositorySettings("owner/other", config), {
    enabled: true,
    maxRows: 4,
    author: "@me",
    branch: "all",
  });
  assert.deepEqual(repositorySettings("owner/repo", config), {
    enabled: false,
    maxRows: 2,
    author: "@me",
    branch: "current",
  });
  assert.throws(() => normalizeConfig({ filters: { branch: "feature" } }), /branch/);
  assert.throws(() => normalizeConfig({ maxRows: 6 }), /maxRows/);
  assert.throws(() => normalizeConfig({ filters: { scope: "all" } }), /not supported/);
  assert.equal(normalizeConfig({ $schema: "./config.schema.json" }).$schema, "./config.schema.json");
});

test("fits titles so trailing statuses share a column", () => {
  const short = fitSidebarTitle("short", "✕", 38);
  const long = fitSidebarTitle(
    "a pull request title that is much too long for the sidebar",
    "✕",
    38,
  );

  assert.equal(Array.from(short).length + 4, 38);
  assert.equal(Array.from(long).length + 4, 38);
  assert.match(short, /⠀$/);
  assert.match(long, /\.\.\.$/);
  assert.equal(fitSidebarTitle("passed", undefined, 38), "passed");
});

test("builds resizable per-PR sidebar rows ordered by attention", () => {
  assert.deepEqual(
    sidebarMetadata([
      {
        title: "Add provider contracts and webhook normalization goldens",
        state: "OPEN",
        ci: "fail",
        review: "REVIEW_REQUIRED",
      },
      {
        title: "Update dependency react-dom to v19.2.8",
        state: "OPEN",
        ci: "pending",
        review: "NONE",
      },
      { title: "Update docs", state: "OPEN", ci: "pass", review: "APPROVED" },
      { title: "Old PR", state: "MERGED", ci: "pass", review: "APPROVED" },
    ]),
    {
      pr_count: "PRs 3",
      pr_1_bad_title: "Add provider contracts and webhook normalization goldens",
      pr_1_bad_status: "✕",
      pr_2_wait_title: "Update dependency react-dom to v19.2.8",
      pr_2_wait_status: "◷",
      pr_3_good_title: "Update docs",
      pr_3_good_status: "✓",
    },
  );
});

test("reduces check rollups to a stable status", () => {
  assert.equal(checkStatus([]), "none");
  assert.equal(checkStatus([{ conclusion: "SUCCESS", status: "COMPLETED" }]), "pass");
  assert.equal(checkStatus([{ conclusion: null, status: "IN_PROGRESS" }]), "pending");
  assert.equal(
    checkStatus([
      { conclusion: null, status: "IN_PROGRESS" },
      { conclusion: "FAILURE", status: "COMPLETED" },
    ]),
    "fail",
  );
});

test("detects whether a local repository has a remote", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mergr-test-"));
  try {
    execFileSync("git", ["init", "--quiet", directory]);
    assert.equal(await repositoryHasRemote(directory), false);
    execFileSync("git", ["-C", directory, "remote", "add", "origin", "git@github.com:owner/repo.git"]);
    assert.equal(await repositoryHasRemote(directory), true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

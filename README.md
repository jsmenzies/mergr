# mergr

`mergr` adds GitHub pull request status to Herdr's Space sidebar. It refreshes
through one background service, reports status through Herdr metadata tokens,
and does not open panes or change focus.

![GitHub pull request status in the Herdr Space sidebar](docs/images/sidebar-workspace.png)

## Requirements

- Herdr 0.7.5 or newer
- macOS on Apple silicon or Intel for prebuilt installation
- Git
- [GitHub CLI](https://cli.github.com/) authenticated with `gh auth login`

The Space must use a local checkout of a GitHub repository that the
authenticated GitHub account can access.

Linux remains supported through a source build and currently requires Rust
1.88 or newer, including Cargo. Rust is not required for ordinary installation
or runtime on macOS.

## Install

Install directly from GitHub:

```sh
herdr plugin install jsmenzies/mergr
```

On macOS, Herdr runs the bundled installer, which downloads the prebuilt binary
matching the plugin version and Mac architecture. The download must pass its
published SHA-256 checksum before it is installed. Apple silicon (`arm64`) and
Intel (`x86_64`) Macs are supported.

### Add the sidebar rows

`mergr` publishes metadata tokens for Herdr's configurable Space rows. Merge
the following settings into `~/.config/herdr/config.toml`. The layout supports
up to five pull request rows; `maxRows` controls how many the plugin populates.

```toml
[ui]
sidebar_max_width = 60

[ui.sidebar.spaces]
rows = [
  ["state_icon", "workspace", { token = "$pr_count", fg = "#92fef7", bold = true }],
  [{ token = "branch", fg = "#92fef7" }, "git_status"],
  [{ token = "$pr_1_bad_title", fg = "#ff4144" }, { token = "$pr_1_bad_status", fg = "#ff4144", bold = true }, { token = "$pr_1_wait_title", fg = "#ffdc63" }, { token = "$pr_1_wait_status", fg = "#ffdc63", bold = true }, { token = "$pr_1_good_title", fg = "#b0f72e" }, { token = "$pr_1_good_status", fg = "#b0f72e", bold = true }, { token = "$pr_1_open_title", fg = "#777777" }, { token = "$pr_1_open_status", fg = "#777777" }],
  [{ token = "$pr_2_bad_title", fg = "#ff4144" }, { token = "$pr_2_bad_status", fg = "#ff4144", bold = true }, { token = "$pr_2_wait_title", fg = "#ffdc63" }, { token = "$pr_2_wait_status", fg = "#ffdc63", bold = true }, { token = "$pr_2_good_title", fg = "#b0f72e" }, { token = "$pr_2_good_status", fg = "#b0f72e", bold = true }, { token = "$pr_2_open_title", fg = "#777777" }, { token = "$pr_2_open_status", fg = "#777777" }],
  [{ token = "$pr_3_bad_title", fg = "#ff4144" }, { token = "$pr_3_bad_status", fg = "#ff4144", bold = true }, { token = "$pr_3_wait_title", fg = "#ffdc63" }, { token = "$pr_3_wait_status", fg = "#ffdc63", bold = true }, { token = "$pr_3_good_title", fg = "#b0f72e" }, { token = "$pr_3_good_status", fg = "#b0f72e", bold = true }, { token = "$pr_3_open_title", fg = "#777777" }, { token = "$pr_3_open_status", fg = "#777777" }],
  [{ token = "$pr_4_bad_title", fg = "#ff4144" }, { token = "$pr_4_bad_status", fg = "#ff4144", bold = true }, { token = "$pr_4_wait_title", fg = "#ffdc63" }, { token = "$pr_4_wait_status", fg = "#ffdc63", bold = true }, { token = "$pr_4_good_title", fg = "#b0f72e" }, { token = "$pr_4_good_status", fg = "#b0f72e", bold = true }, { token = "$pr_4_open_title", fg = "#777777" }, { token = "$pr_4_open_status", fg = "#777777" }],
  [{ token = "$pr_5_bad_title", fg = "#ff4144" }, { token = "$pr_5_bad_status", fg = "#ff4144", bold = true }, { token = "$pr_5_wait_title", fg = "#ffdc63" }, { token = "$pr_5_wait_status", fg = "#ffdc63", bold = true }, { token = "$pr_5_good_title", fg = "#b0f72e" }, { token = "$pr_5_good_status", fg = "#b0f72e", bold = true }, { token = "$pr_5_open_title", fg = "#777777" }, { token = "$pr_5_open_status", fg = "#777777" }],
]
```

The colors can be changed locally. If the tables already exist, add or replace
their keys rather than declaring duplicate TOML tables. Validate and reload the
configuration, then request the first refresh:

```sh
herdr config check
herdr server reload-config
herdr plugin action invoke mergr.refresh
```

## Configuration

The plugin works without a config file. Its defaults are:

```json
{
  "enabled": true,
  "maxRows": 3,
  "refreshIntervalMinutes": 0,
  "filters": {
    "author": "@me",
    "branch": "all"
  },
  "repositories": {}
}
```

To customize them, create `config.json` in the directory printed by:

```sh
herdr plugin config-dir mergr
```

You can add the bundled JSON Schema for editor validation:

```json
{
  "$schema": "https://raw.githubusercontent.com/jsmenzies/mergr/main/config.schema.json",
  "enabled": true,
  "maxRows": 3,
  "refreshIntervalMinutes": 0,
  "filters": {
    "author": "@me",
    "branch": "all"
  },
  "repositories": {}
}
```

`maxRows` accepts 1 through 5. `filters.author` accepts `"any"`, `"@me"`, or
a GitHub username. `filters.branch` accepts `"all"` or `"current"`.
`refreshIntervalMinutes` accepts 0 through 1440. Its default of `0` disables
periodic refresh; set it to `5`, for example, to refresh every five minutes.
The service reloads this setting within 30 seconds of a configuration change.

Repository overrides merge on top of the global settings:

```json
{
  "enabled": true,
  "maxRows": 3,
  "refreshIntervalMinutes": 5,
  "filters": {
    "author": "@me",
    "branch": "all"
  },
  "repositories": {
    "owner/private-repo": {
      "enabled": false
    },
    "owner/large-repo": {
      "author": "any",
      "branch": "current",
      "maxRows": 2
    }
  }
}
```

The runtime rejects unknown or invalid settings. Invoke `mergr.refresh` after
editing the file.

## Statuses

- Red `✕`: failed checks, merge conflicts, or requested changes
- Yellow `◷`: pending checks or required review
- Green `✓`: passing checks
- Gray `•`: no checks

Pull requests that need attention appear first, followed by the most recently
updated pull requests within each status. Titles and trailing status glyphs
adapt to the current sidebar width.

The plugin service refreshes on server startup, workspace creation, pane focus,
and the optional periodic interval. Bulk refreshes process up to five
repositories concurrently and share identical GitHub queries between Spaces.
Refresh requests are serialized and duplicate pending requests are coalesced.

## Keybindings

Herdr exposes plugin actions through custom command bindings. These bindings are
optional examples and do not replace Herdr's default keys:

```toml
[[keys.command]]
key = "prefix+m"
type = "plugin_action"
command = "mergr.filter-cycle"
description = "cycle mergr PR filter"

[[keys.command]]
key = "prefix+shift+m"
type = "plugin_action"
command = "mergr.sidebar-toggle"
description = "toggle mergr sidebar rows"

[[keys.command]]
key = "prefix+u"
type = "plugin_action"
command = "mergr.refresh"
description = "refresh mergr PR status"
```

`filter-cycle` rotates through all pull requests, pull requests authored by the
authenticated user, and pull requests for the current branch. Repository
overrides are not modified.

## Security

`mergr` runs as the current user and inherits the existing GitHub CLI
authentication. It runs read-only `git` and `gh` queries, writes its own
`config.json` when filters or visibility change, and reports display metadata
directly to Herdr's local socket. It does not store GitHub credentials or send
telemetry.

As with any Herdr plugin, review the manifest and source before installation.
Herdr plugins are executable programs and are not sandboxed.

The macOS installer downloads only the version declared in
`herdr-plugin.toml`, verifies its published SHA-256 checksum, and then replaces
the installed binary atomically. Release binaries are ad-hoc signed. They are
not Developer ID signed or notarized.

## Troubleshooting

Check authentication, plugin state, and recent command logs:

```sh
gh auth status
herdr plugin list --plugin mergr --json
herdr plugin log list --plugin mergr --limit 20
```

No pull request rows are shown for directories outside a Git repository, local
repositories without a remote, repositories without matching open pull
requests, disabled repositories, or detached HEADs when the branch filter is
set to `"current"`.

`mergr daemon is not running` indicates that the background service has not
started yet. Restart Herdr after initially linking or installing this version.

`Refresh failed` indicates that a GitHub or Git query failed. The underlying
error is available in the plugin command log.

## Release

Release versions in `Cargo.toml`, `Cargo.lock`, and `herdr-plugin.toml` must
match. To publish version `0.3.0`, update and validate those files, merge the
release commit, then create and push the matching tag:

```sh
git tag v0.3.0
git push origin v0.3.0
```

The tag starts the release workflow. It validates the project with Rust 1.88,
builds native Apple silicon and Intel binaries, applies ad-hoc signatures,
generates SHA-256 checksums, and publishes the assets to the matching GitHub
Release. Do not create a version tag until the corresponding version is present
in both manifests.

Developer ID signing and Apple notarization require Apple credentials stored as
repository secrets and are intentionally outside the current release process.

## Update

Current Herdr releases update GitHub-managed plugins by reinstalling them:

```sh
herdr plugin install jsmenzies/mergr
```

## Uninstall

```sh
herdr plugin uninstall mergr
```

Uninstalling a plugin does not edit `~/.config/herdr/config.toml`. Remove the
`$pr_*` sidebar tokens there if they are no longer needed.

## Development

Rust 1.88 or newer, including Cargo, is required for development and source
builds.

```sh
cargo fmt --all -- --check
cargo test --locked
cargo clippy --locked -- -D warnings
cargo build --release --locked
MERGR_BUILD_FROM_SOURCE=1 herdr plugin link /path/to/mergr
```

## License

[MIT](LICENSE)

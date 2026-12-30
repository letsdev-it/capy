# Capy Runner

Capy Runner connects a host and its herds to Capy in Backstage. It runs OpenCode sessions in per-assignment Git sandboxes and reports their state over a WebSocket.

## Requirements

- Node.js 24 or newer and npm
- Git and OpenCode on PATH
- GitHub CLI (`gh`) for workflows that use GitHub
- Access to a compatible Capy Backstage instance

## Install and start

```sh
npm install -g @letsdev-it/capy-runner
capy-runner init
```

In an interactive terminal, enter the Backstage **backend** URL (HTTPS outside localhost), host details and at least one herd. For each herd, choose its role, OpenCode model (`provider/model`), capacity and concurrency. Enter optional comma-separated tags for the host and each herd. Review the settings before saving to `~/.capy/capy.conf`.

Choose one of the following after saving.

- `later` leaves the runner stopped. Run `capy-runner` when ready.
- `start` begins enrollment and runs in the foreground.
- `service` asks for confirmation, enrolls the host and starts a per-user service. Available with a global npm installation on macOS (launchd) or Linux (systemd user session). No sudo is needed. The service uses the Node installation and tool search path from setup. Shell-only environment variables are not copied.

On macOS, stop the service with `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/it.letsdev.capy-runner.plist`. On Linux, run `systemctl --user disable --now capy-runner.service`. To uninstall permanently, remove the corresponding service definition from LaunchAgents or the systemd user directory.

For a sample configuration without prompts, use `capy-runner init --template`. Non-interactive initialization also writes a template. Replace the model placeholders before starting. Neither mode overwrites an existing configuration.

On first start, generate a registration token in Backstage under Settings → Hosts → Add host. Enter it at the hidden prompt. The runner exchanges it for a host credential and stores that credential in the configured data directory with mode 0600. Later starts reuse it. For unattended enrollment or replacement of a revoked credential, set `CAPY_REGISTRATION_TOKEN` for the process. Use HTTPS for Backstage outside localhost.

To use another location, set `CAPY_HOME` to an absolute directory or pass `--config /path/to/capy.conf` to both `init` and the runner. Initialization refuses to overwrite an existing file. Relative data and work paths are resolved beside the configuration file.

## Configuration

Each herd has one role. Configure separate herds for different roles, with a unique name and a suitable capacity. `maxConcurrency` must not exceed `maxCapies`. A developer, reviewer or arbiter herd can receive corresponding assignments from Backstage. Finish active assignments before changing a herd's role.

The runner keeps its SQLite journal, enrolled credential and GitHub helper files in `dataDir`, and one sandbox per assignment in `workDir`. Keep these directories private. The host credential is separate from the short-lived GitHub App tokens issued per execution by Backstage. GitHub tokens are passed to the relevant session and are not written to the journal. Processes under the same OS account can still access each other's environments and files, so use a dedicated account when isolation is needed.

When enabled by Backstage, telemetry can contain prompts, responses, tool inputs and outputs, and errors. The runner redacts known secrets and queues observations in its journal until acknowledged. Review your telemetry configuration and access controls before running sensitive work.

## Capabilities and tags

At startup and on reconnection the runner fetches the authenticated capability checklist from Ranch. It reports its OS and CPU architecture, estimates GUI availability from the session, and checks for matching executables on its own PATH. No remote script is executed. A detected executable does not guarantee working credentials or a running daemon. A legacy backend returning 404 receives only system facts.

The optional `tags` arrays on the host and individual herds are manual labels. For example, use `office` on a host and `junior-dev` on a herd. Old herd `capabilities` lists are read as tags. Old host `capabilities`, `os` and `gui` values are superseded by runtime detection.

Host tags are inherited dynamically by every herd on the host. A herd can also
declare its own tags. Removing a herd tag leaves any inherited host tag in effect.

```sh
capy-runner host tag list
capy-runner host tags
capy-runner host tag add trusted
capy-runner host tag remove trusted
```

Append `--config PATH` to select a different configuration. Restart the runner
to apply changes.

## Manage local herds

```sh
capy-runner herd list
capy-runner herd add dev --role developer --model provider/model --max-capies 3 --max-concurrency 2
capy-runner herd tag dev add junior-dev
capy-runner herd tag dev remove junior-dev
capy-runner herd edit dev --tags backend,senior-dev --role reviewer --model provider/other
capy-runner herd edit dev --max-capies 4 --max-concurrency 2
capy-runner herd disable dev
capy-runner herd enable dev
capy-runner herd remove dev --yes
```

Append `--config PATH` to select a different configuration. The list shows local settings. Restart the runner to apply edits. A disabled herd accepts no new assignments and can finish current work. Enabling locally does not override a Ranch administrator's switch. Disable and drain a herd before deleting it or changing its role or model. The CLI checks the local journal for active assignments before these changes. Removed herds are withdrawn on the next registration and history is retained.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build
npm pack
```

The build compiles TypeScript to JavaScript in `dist/`. Packing builds automatically. To test the package locally, install the resulting tarball with `npm install -g /path/to/package.tgz` using an isolated npm prefix if desired.

## Commit identity

Set `CAPY_GIT_COMMITTER_NAME` and `CAPY_GIT_EMAIL` to the identity of your developer GitHub App before starting the runner. Developer sessions use the Capy's name as author and this email for both author and committer. Defaults are `Capy Runner` and `capy@users.invalid`. The host's Git configuration stays unchanged.

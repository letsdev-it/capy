# Capy

Capy brings specifications and agent workflows into an existing Backstage app. Install one frontend and one backend. Choose which modules to run and add connectors for the services you use.

| Component | Purpose |
| --- | --- |
| [Core](core/) | The Capy page, shared Settings, appearance, connection management and backend registration |
| [Ranch](ranch/) | Plan goals, assign work, run workflows and review results |
| [Specs](specs/) | Read Markdown on catalog entities, edit documents and collaborate through draft pull requests |
| [Connectors](connectors/) | Add GitHub for Git and Specs, or Linear as a source of goals |
| [Runner](runner/) | Run agent sessions on a separate host, installed independently with npm |

## Source layout

Ranch and Specs each contain a `core/` library for domain logic, a `backend/` library for server operations and a `frontend/` library for views. Capy installs them together. Neither module depends on the other. The host passes goal operations to Specs when Ranch is enabled.

The top-level `core/` contains the two Backstage entry points, shared settings and connector contracts (`shared/`), the Backstage extension point (`node/`) and reusable UI (`react/`). The standalone runner has its own npm lockfile and release process.

## Installation

The package names below target the 0.1.0 release. Until publication, use the local packaging instructions below. In the Backstage app root, install Capy and the connectors you need.

```sh
yarn --cwd packages/app add @letsdev-it/capy
yarn --cwd packages/backend add @letsdev-it/capy-backend
yarn --cwd packages/backend add @letsdev-it/capy-github @letsdev-it/capy-linear
```

In `packages/backend/src/index.ts`, register the backend and installed connectors before `backend.start()`. Include the catalog module for Ranch host registration. It stays inactive when Ranch is disabled.

```ts
import { catalogModuleCapy } from '@letsdev-it/capy-backend';

backend.add(import('@letsdev-it/capy-backend'));
backend.add(catalogModuleCapy);
backend.add(import('@letsdev-it/capy-github'));
backend.add(import('@letsdev-it/capy-linear'));
```

Use the new Backstage frontend system with package discovery enabled, or add the default export of `@letsdev-it/capy` to `createApp({ features: [...] })`. Optional named exports `capyCatalogModule` and `capyCatalogColumnsModule` add host and herd content and customize the catalog index respectively.

## Module settings

Set the flags in `app-config.yaml` for both frontend and backend. Both default to enabled. Restart Backstage after changes.

```yaml
app:
  packages: all
capy:
  settingsOperators: ['user:default/admin']
  modules:
    ranch:
      enabled: true
    specs:
      enabled: true
```

- **Core** keeps `/capy?tab=settings` available in every configuration. Set up a Backstage database and named sign-in. Restrict connection administration with `settingsOperators`.
- **Ranch** enables the board, host enrollment, runner sessions and scheduled work. See the [Ranch guide](ranch/) and [runner setup](runner/).
- **Specs** adds the Specs tab to eligible entities. Configure [source grants](specs/) and a matching connector. Specs alone requires no runner.
- **Both** let authorized users create goals from Specs. Disabling either removes this action. The backend serves Specs at `/api/capy/specs`. All actions use `capy` as the plugin ID for `backend.actions.pluginSources`.

This repository contains the Capy packages only. Existing installations with a separate `capy-specs` database must transfer Specs links and release records to the `capy` database before switching. There is no automatic cross-database migration.

## Build from source

[CI](.github/workflows/ci.yml) runs on pull requests and pushes to `main`. One job lints, tests, typechecks and builds the Backstage workspaces. A separate job typechecks, tests and builds the runner. Both use Node.js 24. The optional live Langfuse test stays disabled in CI.

Use Node.js 24.15+ on the 24.x line or 26.13+ on the 26.x line, Yarn 4.13.0 for the Backstage workspaces, and npm for the standalone runner. The plugins target Backstage 1.58.0.

From the repository root, build the plugins and their libraries.

```sh
yarn install --immutable
yarn build
yarn test --maxWorkers=3
yarn lint
```

Build and test the runner separately.

```sh
cd runner
npm ci
npm run typecheck
npm test
npm pack
```

To test a runner release, install the resulting tarball with `npm install -g ./letsdev-it-capy-runner-0.1.0.tgz` and follow the [runner setup guide](runner/README.md).

## Local plugin packages

After building, run these commands from the root to create npm-compatible tarballs.

```sh
mkdir -p artifacts
yarn workspaces foreach -A --exclude capy pack --out "$PWD/artifacts/%s.tgz"
```

Install the desired tarballs in your Backstage app with Yarn. For unpublished dependencies, add root-level Yarn resolutions pointing to their local tarballs. For example, include the transitive Specs, Core, node and React libraries alongside the frontend, backend and connectors. Keep the tarballs available while the app uses local file dependencies.

## License

[MIT](LICENSE) © 2026 letsdev.it - Marcin Liszewski (MarcinWorkDev)

## Project website

The Polish [Capy presentation](page/index.html) is a static site. Preview it with `python3 -m http.server 8000 --directory page`. Keep asset paths relative so the site also works under `/capy/`.

To publish, select GitHub Actions under Settings → Pages, then run **Capy website** on main. Subsequent changes to `page/` on main deploy automatically when Pages is enabled. Only the contents of `page/` are uploaded. Keep MkDocs sources in the separate top-level `docs/` directory. The future docs build can publish its output at `/capy/docs/`.

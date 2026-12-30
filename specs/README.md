# Capy Specs

[Install Capy](../README.md#installation) and the GitHub connector. Enable `capy.modules.specs.enabled`. The Specs tab appears on Domain, System and Component entities with a TechDocs reference or a TechDocs entity reference.

Use a configured Backstage database, named sign-in and a working TechDocs installation. The backend initializes its database tables on startup. Configure a Backstage GitHub integration with access to the source repositories. Reading requires repository access and pull request visibility. Creating drafts requires Contents and Pull requests write permissions.

## Sources and access

Register the catalog entity from its GitHub descriptor URL. Set `backstage.io/techdocs-ref` to the TechDocs location, or use `backstage.io/techdocs-entity` to refer to another catalog entity. For a nondefault MkDocs documentation directory, set `capy.dev/docs-dir` to the same directory.

Pin each entity to its repository and documentation directory in `app-config.yaml`.

```yaml
integrations:
  github:
    - host: github.com
      token: ${GITHUB_TOKEN}

capy:
  modules:
    specs:
      enabled: true
      sources:
        - entityRef: component:default/example-service
          host: github.com
          repo: example-org/example-service
          branch: main
          directory: docs
          readers: ['user:default/reader']
          writers: ['user:default/editor']
          planners: ['user:default/planner']
```

On github.com, set `connection` on a source to the ID of an enabled GitHub App connection in Capy Settings to reuse it instead of the Backstage token. A missing or disabled explicit connection denies access. Omit `connection` to use Backstage GitHub credentials. See [connector configuration](../connectors/).

The configured repository and directory must match the TechDocs location. Specify `branch` for branch names containing slashes. Each user reference must match the signed-in Backstage user entity. Writers can push draft changes, planners can create goals when Ranch is available, and readers can view the source and history. Grant each capability explicitly. The default guest identity is rejected. Shared identities share their permissions.

## Optional Ranch and MCP integration

To create goals from specifications, enable Ranch in the same Capy installation. Configure `workflow` on each source if the goal should use a particular Ranch planning workflow. For example, use `plan_with_code` or `plan_without_code` where those workflows are available. The optional `related` list supplies related catalog entity references for planning.

To expose Capy actions through Backstage MCP, add `capy` to `backend.actions.pluginSources`.

Release reporting is optional. Configure `capy.modules.specs.releaseOperators` with user entity references and `capy.modules.specs.releaseReporters` with permitted service subjects if a deployment pipeline will report releases. Without these allowlists, the corresponding operations are denied.

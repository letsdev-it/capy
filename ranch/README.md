# Capy Ranch

[Install Capy](../README.md#installation) with `capy.modules.ranch.enabled` set to true. Register the catalog module for host enrollment and [install a runner](../runner/) on each execution host. Manage connections in Capy Settings.

## Configuration and access

A minimal configuration can restrict integration settings to named Backstage users.

```yaml
capy:
  settingsOperators:
    - user:default/ranch-admin
```

Without `settingsOperators`, signed-in operators can manage integration settings. Guest management is restricted to local requests. Use named sign-in and explicit operators for shared installations.

A runner must authenticate to the backend and be bound to its host when requesting GitHub credentials. Configure the runner's service identity in Backstage `backend.auth.externalAccess` and bind its subject in Ranch.

```yaml
capy:
  runners:
    - host: example-host
      subject: example-runner
```

Configure the matching runner separately and use a distinct service identity for each host. An unbound host cannot receive GitHub credentials.

## Runner capability checks

Ranch supplies runners with a list of executable basenames to look up on their PATH. Checks only verify that an executable exists. They do not execute commands or accept arguments or paths. The built-in list includes tools such as `git`, `node`, `docker` and `codex`.

Override the list in the backend configuration to select the checks and their advertised names.

```yaml
capy:
  capabilityChecks:
    - name: git
      command: git
    - name: python
      command: python3
```

Use `capabilityChecks: []` to disable executable checks. The list supports up to 128 entries with unique names. Names and commands must start with a letter or digit and contain at most 63 letters, digits, periods, underscores, plus signs or hyphens. The endpoints use the same host credentials as registration.

## Optional integrations

GitHub credentials refer to GitHub Apps for the `centrala`, `developer` and `reviewer` roles. Install the apps on the repositories they need and grant only the permissions required for each role. Store PEM keys securely on the backend, with paths readable by the backend process.

```yaml
capy:
  credentials:
    github:
      - id: github-reader
        role: centrala
        appId: 12345
        clientId: example-client-id
        privateKeyPath: /run/secrets/github-reader.pem
```

Configure the other roles similarly, then connect the credentials and repository in Capy Settings. For Linear, configure a token or OAuth client credentials and create a source in Settings.

```yaml
capy:
  credentials:
    linear:
      - id: linear-app
        token: ${LINEAR_TOKEN}
        tokenType: oauth
```

Merge the `capy` sections when combining examples. Keep secrets in the backend environment or secret store. Optional Langfuse telemetry can be configured under `capy.telemetry.langfuse` with `baseUrl`, `publicKey` and `secretKey`.

## Host capabilities and herd tags

The Hosts view separates automatically detected capabilities from manual tags. In Herds, local tags appear by the herd name and inherited tags appear under the host. Expand Capabilities to inspect tools reported by the host. A tag declared in both places appears once and survives removal from either source.

The API and catalog expose the combined `tags` alongside `ownTags`, `inheritedTags` and host `capabilities`. Profiles are derived from the latest registration. A host executable does not prove that a particular agent session can use it. Scheduling still uses roles and capacity.

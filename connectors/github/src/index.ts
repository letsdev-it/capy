import { version as packageVersion } from '../package.json';
import { createBackendModule } from '@backstage/backend-plugin-api';
import type { Config } from '@backstage/config';
import { coreServices } from '@backstage/backend-plugin-api';
import { NotAllowedError } from '@backstage/errors';
import {
  DefaultGithubCredentialsProvider,
  ScmIntegrations,
} from '@backstage/integration';
import { createAppAuth } from '@octokit/auth-app';
import { request } from '@octokit/request';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { GithubApps, readGithubApps, type GithubAppConfig } from './githubApps';
import {
  GithubAppError,
  ROLE_PERMISSIONS,
  type GithubAppRole,
} from '@letsdev-it/capy-node';
import { GithubReader } from './reader';
import { GithubWriter } from './writer';
import { createSpecsGithubProvider } from './specsGithub';
import { githubRepo } from '@letsdev-it/capy-node';
import {
  capyIntegrationsExtensionPoint,
  type IntegrationProvider,
  type Item,
  type GitRuntime,
} from '@letsdev-it/capy-node';

const roles: GithubAppRole[] = ['centrala', 'developer', 'reviewer'];
function configuredApps(
  config: Config,
): Array<{ id: string; app: GithubAppConfig }> {
  const legacy = readGithubApps(config).map(app => ({
    id: `github-${app.role}`,
    app,
  }));
  const entries =
    config.getOptionalConfigArray('capy.credentials.github') ?? [];
  const result = [...legacy];
  for (const entry of entries) {
    const id = entry.getString('id');
    const role = entry.getString('role') as GithubAppRole;
    if (!roles.includes(role))
      throw new GithubAppError(`Unknown GitHub App role ${role}`);
    const keyPath = entry.getString('privateKeyPath');
    const path = isAbsolute(keyPath)
      ? keyPath
      : resolve(process.cwd(), keyPath);
    let privateKey: string;
    try {
      privateKey = readFileSync(path, 'utf8');
    } catch {
      throw new GithubAppError(
        `Cannot read the private key for GitHub credential ${id}`,
      );
    }
    if (!privateKey.includes('PRIVATE KEY-----'))
      throw new GithubAppError(
        `The file for GitHub credential ${id} is not a PEM private key`,
      );
    result.push({
      id,
      app: {
        role,
        appId: entry.getNumber('appId'),
        clientId: entry.getString('clientId'),
        privateKey,
        keyPath: path,
      },
    });
  }
  return result;
}

export function createGithubProvider(config: Config): IntegrationProvider {
  const configured = configuredApps(config);
  const legacyIds = new Set(
    (config.getOptionalConfig('capy.github.apps')?.keys() ?? []).map(
      role => `github-${role}`,
    ),
  );
  const byCredential = new Map(configured.map(x => [x.id, x.app]));
  const credentials = configured
    .filter(({ id }) => legacyIds.has(id))
    .map(({ id, app }) => ({
      id,
      name: `GitHub ${app.role}`,
      kind: 'connection' as const,
      provider: 'github',
      enabled: true,
      version: 1,
      config: { credential: id },
    }));
  const seed: Item[] = [...credentials];
  if (roles.every(role => legacyIds.has(`github-${role}`)))
    seed.push({
      id: 'github-default',
      name: 'GitHub repositories',
      kind: 'git',
      provider: 'github',
      enabled: true,
      version: 1,
      config: {
        centrala: 'github-centrala',
        developer: 'github-developer',
        reviewer: 'github-reviewer',
        repositories: [],
      },
    });
  const specsApps = new Map<string, GithubApps>();
  const provider: IntegrationProvider = {
    packageVersion,
    descriptor: {
      id: 'github',
      title: 'GitHub',
      version: 1,
      credentials: configured.map(({ id, app }) => ({
        id,
        label: `${id} (${app.role})`,
        role: app.role,
      })),
      fields: {
        connection: [
          {
            key: 'credential',
            label: 'Credential',
            type: 'credential',
            required: true,
          },
        ],
        git: [
          ...roles.map(role => ({
            key: role,
            label: `${role} connection`,
            type: 'connection' as const,
            required: true,
            role,
          })),
          {
            key: 'repositories',
            label: 'Repositories',
            type: 'list',
            default: [],
            help: 'owner/repo allowlist; empty means all repositories',
          },
        ],
      },
    },
    seed,
    validate(item, connections) {
      if (item.kind === 'connection') {
        const id = item.config.credential;
        if (typeof id !== 'string' || !byCredential.has(id))
          throw new Error('GitHub credential is not configured');
      }
      if (item.kind !== 'git') return;
      for (const role of roles) {
        const id = item.config[role];
        if (typeof id !== 'string')
          throw new Error(`Git setting requires ${role} connection`);
        const connection = connections.get(id);
        const credential =
          typeof connection?.config.credential === 'string'
            ? byCredential.get(connection.config.credential)
            : undefined;
        if (
          !connection ||
          connection.kind !== 'connection' ||
          connection.provider !== 'github' ||
          credential?.role !== role
        )
          throw new Error(
            `Git setting ${role} must reference a GitHub ${role} connection`,
          );
      }
      const repos = item.config.repositories;
      if (
        !Array.isArray(repos) ||
        repos.some(
          repo =>
            typeof repo !== 'string' ||
            !githubRepo(repo) ||
            githubRepo(repo) !== repo.toLowerCase(),
        )
      )
        throw new Error('GitHub repositories must be owner/repo slugs');
    },
    async test(connection) {
      const credential =
        typeof connection.config.credential === 'string'
          ? connection.config.credential
          : '';
      const app = byCredential.get(credential);
      if (!app) throw new Error('GitHub credential is not configured');
      const auth = createAppAuth({
        appId: app.appId,
        privateKey: app.privateKey,
      });
      const { token } = await auth({ type: 'app' });
      const result = await request('GET /app', {
        headers: { authorization: `bearer ${token}` },
        request: { signal: AbortSignal.timeout(15000) },
      });
      if (result.data?.id !== app.appId)
        throw new Error('GitHub App identity did not match configured App ID');
    },
    createSpecs(host, resolveConnection) {
      const integrations = ScmIntegrations.fromConfig(config);
      const integration = integrations.github.byHost(host);
      if (!integration) return undefined;
      const github =
        DefaultGithubCredentialsProvider.fromIntegrations(integrations);
      const apiBase = integration.config.apiBaseUrl ?? 'https://api.github.com';
      return createSpecsGithubProvider({
        apiBaseUrl: apiBase,
        async token(source, access) {
          if (source.host !== host) {
            throw new NotAllowedError('GitHub source host does not match');
          }
          if (source.connection === undefined) {
            return (
              await github.getCredentials({
                url: `https://${host}/${source.repo}`,
              })
            ).token;
          }

          // Ranch App credentials use GitHub's public API. Only hand their
          // installation tokens to that same endpoint.
          const api = new URL(apiBase);
          if (
            host !== 'github.com' ||
            api.origin !== 'https://api.github.com' ||
            !/^\/*$/u.test(api.pathname)
          ) {
            throw new NotAllowedError(
              'Shared GitHub App connections require the public GitHub API',
            );
          }
          const connection = await resolveConnection(source.connection);
          const credential = connection?.config.credential;
          const app =
            typeof credential === 'string'
              ? byCredential.get(credential)
              : undefined;
          if (
            connection?.id !== source.connection ||
            connection.kind !== 'connection' ||
            connection.provider !== 'github' ||
            !connection.enabled ||
            !app ||
            typeof credential !== 'string'
          ) {
            throw new NotAllowedError('GitHub connection is unavailable');
          }
          if (
            access === 'write' &&
            ROLE_PERMISSIONS[app.role].contents !== 'write'
          ) {
            throw new NotAllowedError('GitHub connection cannot write Specs');
          }
          let apps = specsApps.get(credential);
          if (!apps) {
            apps = new GithubApps([app]);
            specsApps.set(credential, apps);
          }
          return (
            await apps.token(app.role, source.repo, {
              contents: access,
              pull_requests: access,
            })
          ).token;
        },
      });
    },
    createGit(item, connections): GitRuntime {
      provider.validate(item, connections);
      const roleApps = roles
        .map(role => {
          const id = item.config[role];
          const connection =
            typeof id === 'string' ? connections.get(id) : undefined;
          const credentialId =
            typeof connection?.config.credential === 'string'
              ? connection.config.credential
              : '';
          return byCredential.get(credentialId);
        })
        .filter((app): app is GithubAppConfig => !!app);
      const apps = new GithubApps(roleApps);
      return {
        repositories: item.config.repositories as string[],
        apps,
        cloneUrl: repo => `https://github.com/${githubRepo(repo)}.git`,
        writer: new GithubWriter(
          async repo =>
            (await apps.token('developer', repo, { pull_requests: 'write' }))
              .token,
        ),
        reader: new GithubReader(
          async repo =>
            (
              await apps.token('centrala', repo, {
                contents: 'read',
                pull_requests: 'read',
              })
            ).token,
          fetch,
          async repo =>
            (
              await apps.token('centrala', repo, {
                contents: 'read',
                checks: 'read',
                statuses: 'read',
              })
            ).token,
          () => apps.developerBotLogin(),
        ),
      };
    },
  };
  return provider;
}

export { createSpecsGithubProvider, GithubReader, GithubWriter };

export default createBackendModule({
  pluginId: 'capy',
  moduleId: 'github',
  register(reg) {
    reg.registerInit({
      deps: {
        providers: capyIntegrationsExtensionPoint,
        config: coreServices.rootConfig,
      },
      async init({ providers, config }) {
        providers.register(createGithubProvider(config));
      },
    });
  },
});

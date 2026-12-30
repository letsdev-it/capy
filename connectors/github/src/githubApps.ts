import { createAppAuth } from '@octokit/auth-app';
import { request as octokitRequest } from '@octokit/request';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { Config } from '@backstage/config';
import {
  githubRepo,
  GithubAppError,
  GITHUB_APP_ROLES,
  ROLE_PERMISSIONS,
  ROLE_SCOPE,
  type GithubAppRole,
  type GithubPermissions,
  type Access,
  type InstallationToken,
} from '@letsdev-it/capy-node';

export type GithubAppConfig = {
  role: GithubAppRole;
  /** Numeric App ID, the JWT issuer for @octokit/auth-app. */
  appId: number;
  /** For reference and messages; GitHub shows it next to the App ID. */
  clientId: string;
  privateKey: string;
  /** For messages: the configured key path, never its content. */
  keyPath?: string;
};

/** Tokens expiring sooner than this are issued again. */
const MIN_LIFETIME_MS = 10 * 60_000;

/**
 * Reads `capy.github.apps.<role>` = `{ appId, clientId, privateKeyPath }`. A relative
 * key path is resolved against the working directory of the Backstage process
 * (packages/backend under `yarn start`).
 */
export function readGithubApps(
  config: Config,
  cwd = process.cwd(),
): GithubAppConfig[] {
  const apps = config.getOptionalConfig('capy.github.apps');
  if (!apps) return [];
  return apps.keys().map(role => {
    if (!GITHUB_APP_ROLES.includes(role as GithubAppRole)) {
      throw new GithubAppError(
        `Unknown GitHub App role capy.github.apps.${role}; expected one of ${GITHUB_APP_ROLES.join(
          ', ',
        )}`,
      );
    }
    const app = apps.getConfig(role);
    const appId = app.getNumber('appId');
    const clientId = app.getString('clientId');
    const keyPath = app.getString('privateKeyPath');
    const path = isAbsolute(keyPath) ? keyPath : resolve(cwd, keyPath);
    let privateKey: string;
    try {
      privateKey = readFileSync(path, 'utf8');
    } catch {
      throw new GithubAppError(
        `Cannot read the private key of GitHub App role ${role} at ${path} (relative paths start at ${cwd})`,
      );
    }
    if (!privateKey.includes('PRIVATE KEY-----')) {
      throw new GithubAppError(
        `The file for GitHub App role ${role} at ${path} is not a PEM private key`,
      );
    }
    return {
      role: role as GithubAppRole,
      appId,
      clientId,
      privateKey,
      keyPath: path,
    };
  });
}

type Request = typeof octokitRequest;
type App = { config: GithubAppConfig; auth: ReturnType<typeof createAppAuth> };

/** Issues installation tokens for the configured Apps. */
export class GithubApps {
  private readonly apps = new Map<GithubAppRole, App>();
  /** `role:owner/repo` → installation ID; dropped when GitHub denies it. */
  private readonly installations = new Map<string, number>();

  constructor(
    apps: GithubAppConfig[],
    private readonly request: Request = octokitRequest,
    private readonly now = () => Date.now(),
  ) {
    for (const config of apps) {
      this.apps.set(config.role, {
        config,
        auth: createAppAuth({
          appId: config.appId,
          privateKey: config.privateKey,
          request,
        }),
      });
    }
  }

  private readonly botLogins = new Map<GithubAppRole, string>();

  /** Match reviews to the configured App, independently of its display name. */
  reviewerBotLogin() {
    return this.botLogin('reviewer');
  }

  developerBotLogin() {
    return this.botLogin('developer');
  }

  private async botLogin(role: GithubAppRole) {
    const cached = this.botLogins.get(role);
    if (cached) return cached;
    const app = this.apps.get(role);
    if (!app) return undefined;
    const { token } = await app.auth({ type: 'app' });
    const { data } = await this.request('GET /app', {
      headers: { authorization: `bearer ${token}` },
      request: { signal: AbortSignal.timeout(15_000) },
    });
    if (!data?.slug || data.id !== app.config.appId) return undefined;
    const login = `${data.slug}[bot]`;
    this.botLogins.set(role, login);
    return login;
  }

  has(role: GithubAppRole) {
    return this.apps.has(role);
  }

  /**
   * A token with explicit permissions within the role's, for one repository
   * (DEV, REV) or for the whole installation that covers it (centrala). @octokit/auth-app caches tokens; one with less than
   * 10 minutes left is issued again.
   */
  async token(
    role: GithubAppRole,
    repo: string,
    permissions: GithubPermissions = role === 'centrala'
      ? { contents: 'read', pull_requests: 'read' }
      : ROLE_PERMISSIONS[role],
  ): Promise<InstallationToken> {
    const app = this.apps.get(role);
    if (!app) {
      throw new GithubAppError(
        `GitHub App for role ${role} is not configured (capy.github.apps.${role})`,
      );
    }
    const slug = githubRepo(repo);
    if (!slug) throw new GithubAppError(`Invalid GitHub repository ${repo}`);
    const allowed = ROLE_PERMISSIONS[role];
    const entries = Object.entries(permissions) as Array<
      [keyof GithubPermissions, Access]
    >;
    if (!entries.length) {
      throw new GithubAppError('A token needs explicit permissions');
    }
    for (const [name, access] of entries) {
      const max = allowed[name];
      if (!max || (access === 'write' && max !== 'write')) {
        throw new GithubAppError(
          `Role ${role} may not request ${name}: ${access}`,
        );
      }
    }
    const [owner, name] = slug.split('/');
    const label = `GitHub App ${app.config.appId} (${role})`;
    const installationId = await this.installation(app, label, owner, name);
    const scope = ROLE_SCOPE[role];
    const issue = async (refresh: boolean) => {
      try {
        return (await app.auth({
          type: 'installation',
          installationId,
          ...(scope === 'repository' ? { repositoryNames: [name] } : {}),
          permissions,
          refresh,
        })) as {
          token: string;
          expiresAt: string;
          repositoryNames?: string[];
        };
      } catch (error) {
        const status = statusOf(error);
        if (status === 404 || status === 401) {
          this.installations.delete(`${role}:${slug}`);
        }
        if (status === 422)
          throw new GithubAppError(
            `${label} cannot issue a token for ${slug} with ${JSON.stringify(
              permissions,
            )}: permissions exceed the installation`,
          );
        throw new GithubAppError(
          status === 401
            ? `${label} authentication failed: check its App ID and private key`
            : `${label} could not issue a token for ${slug}${
                status ? ` (HTTP ${status})` : ''
              }`,
        );
      }
    };
    let result = await issue(false);
    if (Date.parse(result.expiresAt) - this.now() < MIN_LIFETIME_MS) {
      result = await issue(true);
    }
    // Refuse a token that GitHub did not limit to exactly this repository.
    const names = result.repositoryNames?.map(n => n.toLowerCase());
    if (
      scope === 'repository' &&
      (!names || names.length !== 1 || names[0] !== name)
    ) {
      throw new GithubAppError(
        `${label} returned a token not limited to ${slug}`,
      );
    }
    return {
      token: result.token,
      expiresAt: result.expiresAt,
      repo: slug,
      scope,
      permissions,
    };
  }

  private async installation(
    app: App,
    label: string,
    owner: string,
    repo: string,
  ) {
    const key = `${app.config.role}:${owner}/${repo}`;
    const cached = this.installations.get(key);
    if (cached) return cached;
    let jwt: string;
    try {
      jwt = (await app.auth({ type: 'app' })).token;
    } catch {
      throw new GithubAppError(
        `${label} cannot sign its JWT: check the private key${
          app.config.keyPath ? ` at ${app.config.keyPath}` : ''
        }`,
      );
    }
    try {
      const { data } = await this.request(
        'GET /repos/{owner}/{repo}/installation',
        {
          owner,
          repo,
          headers: { authorization: `bearer ${jwt}` },
          request: { signal: AbortSignal.timeout(15_000) },
        },
      );
      this.installations.set(key, data.id);
      return data.id;
    } catch (error) {
      const status = statusOf(error);
      if (status === 404)
        throw new GithubAppError(
          `${label} is not installed on ${owner}/${repo}`,
        );
      throw new GithubAppError(
        status === 401
          ? `${label} authentication failed: check its App ID and private key`
          : `${label} could not look up its installation for ${owner}/${repo}${
              status ? ` (HTTP ${status})` : ''
            }`,
      );
    }
  }
}

function statusOf(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

import { request } from '@octokit/request';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigReader } from '@backstage/config';
import { GithubApps, readGithubApps } from './githubApps';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/** A fake GitHub: installation lookup and installation tokens. */
function fakeGithub(options: {
  installed?: boolean;
  lifetimesMs?: number[];
  tokenStatus?: number;
  identity?: { id: number; slug: string };
}) {
  const calls: Array<{
    method: string;
    url: string;
    body?: any;
    auth?: string;
  }> = [];
  const lifetimes = [...(options.lifetimesMs ?? [])];
  let issued = 0;
  const fetch = jest.fn(async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({
      method: init.method ?? 'GET',
      url,
      body,
      auth: headers.get('authorization') ?? undefined,
    });
    if (url.endsWith('/app'))
      return Response.json(options.identity ?? { id: 102, slug: 'capy-rev' });
    if (url.endsWith('/installation')) {
      return options.installed === false
        ? Response.json({ message: 'Not Found' }, { status: 404 })
        : Response.json({ id: 77 });
    }
    if (url.endsWith('/app/installations/77/access_tokens')) {
      if (options.tokenStatus) {
        return Response.json(
          { message: 'denied' },
          { status: options.tokenStatus },
        );
      }
      issued++;
      return Response.json(
        {
          token: `ghs_fixture_${issued}`,
          expires_at: new Date(
            Date.now() + (lifetimes.shift() ?? 60 * 60_000),
          ).toISOString(),
          permissions: body?.permissions,
          repository_selection: 'selected',
          repositories: [
            { id: 1, name: 'sample-service', full_name: 'example-org/sample-service' },
          ],
        },
        { status: 201 },
      );
    }
    return Response.json({ message: 'unexpected' }, { status: 500 });
  });
  return { calls, request: request.defaults({ request: { fetch } }) };
}

const app = (role: 'centrala' | 'developer' | 'reviewer') => ({
  role,
  appId: 100 + ['centrala', 'developer', 'reviewer'].indexOf(role),
  clientId: `Iv23-${role}`,
  privateKey,
});

it('issues a token for exactly one repository with explicit permissions', async () => {
  const github = fakeGithub({});
  const apps = new GithubApps([app('developer')], github.request);
  const token = await apps.token(
    'developer',
    'https://github.com/example-org/sample-service.git',
  );
  expect(token).toMatchObject({
    token: 'ghs_fixture_1',
    scope: 'repository',
    repo: 'example-org/sample-service',
  });
  const lookup = github.calls[0];
  expect(lookup.url).toBe(
    'https://api.github.com/repos/example-org/sample-service/installation',
  );
  expect(lookup.auth).toMatch(/^bearer ey/i); // the App JWT, not a token
  const claims = JSON.parse(
    Buffer.from(lookup.auth!.split('.')[1], 'base64url').toString(),
  );
  expect(String(claims.iss)).toBe('101');
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
  const issue = github.calls[1];
  expect(issue.method).toBe('POST');
  expect(issue.body).toEqual({
    repositories: ['sample-service'],
    permissions: {
      contents: 'write',
      pull_requests: 'write',
      checks: 'read',
      statuses: 'read',
    },
  });
  // Reused from the cache while it lives long enough.
  await apps.token('developer', 'example-org/sample-service');
  expect(github.calls).toHaveLength(2);
});

it('gives the centrala one read-only token for the whole installation', async () => {
  const github = fakeGithub({});
  const apps = new GithubApps(
    [app('centrala'), app('reviewer')],
    github.request,
  );
  const read = { contents: 'read', pull_requests: 'read' } as const;
  const token = await apps.token('centrala', 'example-org/sample-service', read);
  expect(token).toMatchObject({
    scope: 'installation',
    repo: 'example-org/sample-service',
  });
  expect(github.calls[1].body).toEqual({ permissions: read });
  // Another repository of the same installation reuses the token.
  const other = await apps.token('centrala', 'example-org/capy', read);
  expect(other.token).toBe(token.token);
  expect(
    github.calls.filter(c => c.url.endsWith('/access_tokens')),
  ).toHaveLength(1);
  await expect(
    apps.token('centrala', 'example-org/sample-service', { pull_requests: 'write' }),
  ).rejects.toThrow('may not request pull_requests: write');
  await expect(
    apps.token('reviewer', 'example-org/sample-service', { contents: 'write' }),
  ).rejects.toThrow('may not request contents: write');
  await expect(apps.token('centrala', 'example-org/sample-service', {})).rejects.toThrow(
    'explicit permissions',
  );
  await expect(apps.token('developer', 'example-org/sample-service')).rejects.toThrow(
    'not configured',
  );
  await expect(apps.token('centrala', 'not a repo')).rejects.toThrow(
    'Invalid GitHub repository',
  );
});

it('issues a new token when the cached one is about to expire', async () => {
  const github = fakeGithub({ lifetimesMs: [5 * 60_000, 60 * 60_000] });
  const apps = new GithubApps([app('reviewer')], github.request);
  const token = await apps.token('reviewer', 'example-org/sample-service');
  expect(token.token).toBe('ghs_fixture_2');
  expect(
    github.calls.filter(c => c.url.endsWith('/access_tokens')),
  ).toHaveLength(2);

  // Time passes: the cached token now has less than 10 minutes left.
  let now = Date.now();
  const later = new GithubApps(
    [app('reviewer')],
    fakeGithub({}).request,
    () => now,
  );
  const first = await later.token('reviewer', 'example-org/sample-service');
  now += 55 * 60_000;
  const second = await later.token('reviewer', 'example-org/sample-service');
  expect(second.token).not.toBe(first.token);
});

it('reports a missing installation and auth failures readably, without secrets', async () => {
  const missing = new GithubApps(
    [app('reviewer')],
    fakeGithub({ installed: false }).request,
  );
  const error = await missing.token('reviewer', 'example-org/other').then(
    () => {
      throw new Error('expected a failure');
    },
    (e: Error) => e,
  );
  expect(error.message).toBe(
    'GitHub App 102 (reviewer) is not installed on example-org/other',
  );
  const denied = new GithubApps(
    [app('developer')],
    fakeGithub({ tokenStatus: 422 }).request,
  );
  const deniedError = await denied.token('developer', 'example-org/sample-service').then(
    () => {
      throw new Error('expected a failure');
    },
    (e: Error) => e,
  );
  expect(deniedError.message).toContain('permissions exceed the installation');
  for (const message of [error.message, deniedError.message]) {
    expect(message).not.toContain('PRIVATE KEY');
    expect(message).not.toMatch(/ey[A-Za-z0-9_-]{10,}\./); // no JWT
  }
});

it('reads Client ID and key path pairs relative to the working directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'capy-keys-'));
  writeFileSync(join(dir, 'capy-app.pem'), privateKey);
  const config = (apps: object) =>
    new ConfigReader({ capy: { github: { apps } } });
  expect(
    readGithubApps(
      config({
        centrala: {
          appId: 1,
          clientId: 'Iv23-c',
          privateKeyPath: 'capy-app.pem',
        },
      }),
      dir,
    ),
  ).toEqual([
    expect.objectContaining({
      role: 'centrala',
      appId: 1,
      clientId: 'Iv23-c',
      keyPath: join(dir, 'capy-app.pem'),
    }),
  ]);
  expect(() =>
    readGithubApps(
      config({
        centrala: { appId: 1, clientId: 'x', privateKeyPath: 'missing.pem' },
      }),
      dir,
    ),
  ).toThrow(`relative paths start at ${dir}`);
  expect(() =>
    readGithubApps(
      config({
        admin: { appId: 1, clientId: 'x', privateKeyPath: 'capy-app.pem' },
      }),
      dir,
    ),
  ).toThrow('Unknown GitHub App role');
});

it('identifies the reviewer bot from the configured App', async () => {
  const github = fakeGithub({});
  const apps = new GithubApps([app('reviewer')], github.request);
  expect(await apps.reviewerBotLogin()).toBe('capy-rev[bot]');
  expect(await apps.reviewerBotLogin()).toBe('capy-rev[bot]');
  expect(github.calls).toHaveLength(1);
});

it('identifies only the configured developer app and caches its login independently', async () => {
  const github = fakeGithub({ identity: { id: 101, slug: 'capy-dev' } });
  const apps = new GithubApps(
    [app('developer'), app('reviewer')],
    github.request,
  );
  expect(await apps.developerBotLogin()).toBe('capy-dev[bot]');
  expect(await apps.developerBotLogin()).toBe('capy-dev[bot]');
  expect(await apps.reviewerBotLogin()).toBeUndefined();
  expect(github.calls).toHaveLength(2);
});

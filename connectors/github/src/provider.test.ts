import { ConfigReader } from '@backstage/config';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGithubProvider } from './index';
import { GithubApps } from './githubApps';
import type { Item } from '@letsdev-it/capy-node';

it('separates GitHub identities, supports multiple accounts per role and does not expose keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'capy-app-'));
  try {
    const privateKeyPath = join(dir, 'private.pem');
    writeFileSync(
      privateKeyPath,
      '-----BEGIN PRIVATE KEY-----\nnever-store-this',
    );
    const app = { appId: 1, clientId: 'id', privateKeyPath };
    const provider = createGithubProvider(
      new ConfigReader({
        capy: {
          github: { apps: { centrala: app, developer: app, reviewer: app } },
          credentials: {
            github: [{ ...app, id: 'github-second', role: 'developer' }],
          },
        },
      }),
    );
    expect(provider.descriptor.credentials).toHaveLength(4);
    expect(provider.seed).toHaveLength(4);
    expect(JSON.stringify([provider.seed, provider.descriptor])).not.toMatch(
      /never-store-this|private\.pem/,
    );
    const git = provider.seed.find(i => i.kind === 'git')!;
    const refs = new Map(provider.seed.map(i => [i.id, i]));
    expect(() => provider.validate(git, refs)).not.toThrow();
    expect(() =>
      provider.validate(
        { ...git, config: { ...git.config, reviewer: git.config.developer } },
        refs,
      ),
    ).toThrow('reviewer');
    expect(() =>
      provider.validate(
        {
          ...git,
          config: {
            ...git.config,
            repositories: ['https://other.invalid/repo'],
          },
        },
        refs,
      ),
    ).toThrow('owner/repo');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const source = {
  host: 'github.com',
  repo: 'example/docs',
  directory: 'docs',
  branch: 'main',
};
const pullsUrl =
  'https://api.github.com/repos/example/docs/pulls?state=all&base=main&per_page=100&page=1';

afterEach(() => jest.restoreAllMocks());

it('connects Specs with Backstage credentials without Ranch Apps', async () => {
  const fetcher = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json([]));
  const provider = createGithubProvider(
    new ConfigReader({
      integrations: { github: [{ host: 'github.com', token: 'specs-token' }] },
    }),
  );
  expect(provider.seed).toEqual([]);
  const resolveConnection = jest.fn();
  const specs = provider.createSpecs!(source.host, resolveConnection)!;
  await expect(specs.pulls(source)).resolves.toEqual([]);
  expect(resolveConnection).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledWith(
    pullsUrl,
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer specs-token' }),
    }),
  );
});

it('limits shared Specs credentials and denies unavailable connections', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'capy-app-'));
  try {
    const privateKeyPath = join(dir, 'private.pem');
    writeFileSync(privateKeyPath, '-----BEGIN PRIVATE KEY-----\ntest');
    const provider = createGithubProvider(
      new ConfigReader({
        capy: {
          github: {
            apps: { reviewer: { appId: 1, clientId: 'id', privateKeyPath } },
          },
        },
        integrations: {
          github: [{ host: 'github.com', token: 'backstage-token' }],
        },
      }),
    );
    const connection = provider.seed[0];
    const resolveConnection = jest.fn<Promise<Item | undefined>, [string]>();
    const token = jest.spyOn(GithubApps.prototype, 'token').mockResolvedValue({
      token: 'shared-token',
      expiresAt: '2027-01-01T00:00:00Z',
      repo: source.repo,
      permissions: { contents: 'read', pull_requests: 'read' },
      scope: 'repository',
    });
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json([]));
    const specs = provider.createSpecs!(source.host, resolveConnection)!;
    const shared = { ...source, connection: connection.id };

    resolveConnection.mockResolvedValue(connection);
    await expect(specs.pulls(shared)).resolves.toEqual([]);
    expect(resolveConnection).toHaveBeenCalledWith(connection.id);
    expect(token).toHaveBeenCalledWith('reviewer', source.repo, {
      contents: 'read',
      pull_requests: 'read',
    });
    expect(fetcher).toHaveBeenCalledWith(
      pullsUrl,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer shared-token',
        }),
      }),
    );

    await expect(
      specs.propose(shared, {
        path: 'example.md',
        revision: 'a'.repeat(40),
        content: '# Example',
        requestId: 'request',
        title: 'Update docs',
        actor: 'user:default/test',
      }),
    ).rejects.toThrow('cannot write Specs');
    resolveConnection.mockResolvedValue({ ...connection, enabled: false });
    await expect(specs.pulls(shared)).rejects.toThrow(
      'connection is unavailable',
    );
    resolveConnection.mockResolvedValue(undefined);
    await expect(specs.pulls(shared)).rejects.toThrow(
      'connection is unavailable',
    );
    expect(token).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

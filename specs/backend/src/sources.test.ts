import { access, resolveSource } from './sources';

const user = 'user:default/ada';
const grant = {
  entityRef: 'component:default/returns',
  host: 'github.com',
  repo: 'acme/shop',
  branch: 'main',
  directory: 'returns/docs',
  readers: [user],
};
const entity = (dir: string) => ({
  kind: 'Component',
  apiVersion: 'backstage.io/v1alpha1',
  metadata: {
    name: 'returns',
    annotations: {
      'backstage.io/managed-by-location':
        'url:https://github.com/acme/shop/blob/main/catalog-info.yaml',
      'backstage.io/techdocs-ref': `dir:${dir}`,
    },
  },
});
it('resolves each component under its own configured TechDocs root', async () => {
  const result = await resolveSource(grant, async () => entity('./returns'));
  expect(result).toEqual({
    repo: 'acme/shop',
    branch: 'main',
    host: 'github.com',
    directory: 'returns/docs',
  });
  await expect(
    resolveSource(grant, async () => entity('./other')),
  ).rejects.toThrow('path');
  await expect(
    resolveSource({ ...grant, host: 'git.example.org' }, async () =>
      entity('.'),
    ),
  ).rejects.toThrow('repository');
});

it('resolves a catalog descriptor at a GitHub tree URL and preserves TechDocs directory URLs', async () => {
  const source = { ...grant, directory: 'docs/specs' };
  const descriptor = {
    ...entity('./docs'),
    metadata: {
      ...entity('./docs').metadata,
      annotations: {
        'backstage.io/managed-by-location':
          'url:https://github.com/acme/shop/tree/main/catalog-info.yaml',
        'backstage.io/techdocs-ref': 'dir:./docs',
        'capy.dev/docs-dir': 'specs',
      },
    },
  };
  await expect(resolveSource(source, async () => descriptor)).resolves.toEqual({
    host: 'github.com',
    repo: 'acme/shop',
    branch: 'main',
    directory: 'docs/specs',
  });

  const directoryUrl = {
    ...descriptor,
    metadata: {
      ...descriptor.metadata,
      annotations: {
        'backstage.io/techdocs-ref':
          'url:https://github.com/acme/shop/tree/main/katalog',
      },
    },
  };
  await expect(
    resolveSource(
      { ...grant, directory: 'katalog/docs' },
      async () => directoryUrl,
    ),
  ).resolves.toMatchObject({ directory: 'katalog/docs', branch: 'main' });
});
it('follows indirect references, rejects cycles and distinguishes forbidden from missing sources', async () => {
  const alias = {
    ...entity(''),
    metadata: {
      name: 'alias',
      annotations: {
        'backstage.io/techdocs-entity': 'component:default/other',
      },
    },
  };
  await expect(
    resolveSource(grant, async ref =>
      ref === grant.entityRef ? alias : entity('returns'),
    ),
  ).resolves.toMatchObject({ directory: 'returns/docs' });
  await expect(resolveSource(grant, async () => alias)).rejects.toThrow(
    'Circular',
  );
  expect(access([grant], grant.entityRef, user)).toMatchObject({
    canPlan: false,
    writable: false,
  });
  expect(() => access([grant], grant.entityRef, 'user:default/eve')).toThrow(
    'No access',
  );
  expect(() => access([], grant.entityRef, user)).toThrow(
    'No Capy Specs source',
  );
});

it('accepts a custom location format only within the configured grant', async () => {
  const mapped = {
    host: grant.host,
    repo: grant.repo,
    branch: 'main',
    directory: grant.directory,
  };
  await expect(
    resolveSource(
      grant,
      async () => entity('other'),
      async () => mapped,
    ),
  ).resolves.toEqual(mapped);
  await expect(
    resolveSource(
      grant,
      async () => entity('other'),
      async () => ({ ...mapped, repo: 'outside/repo' }),
    ),
  ).rejects.toThrow('outside');
});

it('takes the provider connection only from the configured grant', async () => {
  const load = async () => entity('./returns');
  const configured = { ...grant, connection: 'acme-docs' };
  await expect(resolveSource(configured, load)).resolves.toMatchObject({
    connection: 'acme-docs',
  });
  const resolver = async () => ({ ...grant, connection: 'other-connection' });
  await expect(
    resolveSource(configured, load, resolver),
  ).resolves.toMatchObject({
    connection: 'acme-docs',
  });
  await expect(
    resolveSource(grant, load, resolver),
  ).resolves.not.toHaveProperty('connection');
});

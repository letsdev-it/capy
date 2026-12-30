import { createSpecsGithubProvider } from './specsGithub';
import type { Source } from '@letsdev-it/capy-specs-core';

const commit = 'a'.repeat(40);
const root = 'b'.repeat(40);
const docs = 'c'.repeat(40);
const blob = 'd'.repeat(40);
const next = 'e'.repeat(40);

const source: Source = {
  host: 'github.com',
  repo: 'example/repo',
  branch: 'main',
  directory: 'docs',
};

const pull = {
  number: 2,
  title: 'Update docs',
  html_url: 'https://github.com/example/repo/pull/2',
  state: 'open',
  changed_files: 2,
  base: { ref: 'main', sha: commit },
  head: { ref: 'proposal', sha: next, repo: { full_name: source.repo } },
};

function fixture(
  routes: Record<string, unknown> = {},
  handle?: (key: string, init?: RequestInit) => Response | undefined,
) {
  const mockFetch: typeof fetch = jest.fn(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.github.com');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer test-token' });
    expect(init?.redirect).toBe('error');
    const key = `${init?.method} ${url.pathname.replace(
      '/repos/example/repo',
      '',
    )}${url.search}`;
    const response = handle?.(key, init);
    if (response) return response;
    const defaults: Record<string, unknown> = {
      'GET ': { default_branch: 'main' },
      'GET /git/ref/heads/main': { object: { sha: commit } },
      [`GET /git/commits/${commit}`]: { tree: { sha: root } },
      [`GET /git/trees/${root}`]: {
        tree: [{ path: 'docs', type: 'tree', sha: docs }],
      },
      [`GET /git/trees/${docs}`]: {
        tree: [
          { path: 'guide.md', type: 'blob', mode: '100644', sha: blob },
          { path: 'alias.md', type: 'blob', mode: '120000', sha: blob },
          { path: 'image.png', type: 'blob', mode: '100644', sha: blob },
        ],
      },
      [`GET /git/blobs/${blob}`]: {
        encoding: 'base64',
        content: Buffer.from('Zasady\r\n').toString('base64'),
      },
    };
    const value = { ...defaults, ...routes }[key];
    if (value === undefined) throw new Error(`Unexpected request ${key}`);
    return Response.json(value);
  });
  const provider = createSpecsGithubProvider({
    apiBaseUrl: 'https://api.github.com',
    token: async () => 'test-token',
    fetch: mockFetch,
  });
  return { provider, mockFetch };
}

it('lists regular Markdown files at an immutable snapshot and reads only safe paths', async () => {
  const { provider, mockFetch } = fixture();
  expect(await provider.snapshot({ ...source, branch: '' })).toEqual({
    branch: 'main',
    revision: commit,
    files: ['guide.md'],
  });
  await expect(provider.read(source, 'guide.md', commit)).resolves.toBe(
    'Zasady\r\n',
  );
  await expect(provider.read(source, 'alias.md', commit)).rejects.toThrow(
    'was not found',
  );
  const calls = jest.mocked(mockFetch).mock.calls.length;
  await expect(provider.read(source, '../guide.md', commit)).rejects.toThrow(
    'Invalid documentation path',
  );
  await expect(provider.read(source, 'guide.md', 'main')).rejects.toThrow(
    'Git commit SHA',
  );
  expect(mockFetch).toHaveBeenCalledTimes(calls);
});

it('matches a mixed PR and renames out of the documentation directory', async () => {
  const { provider } = fixture({
    'GET /pulls?state=all&base=main&per_page=100&page=1': [
      pull,
      { ...pull, number: 3 },
      { ...pull, number: 4, merged_at: 'yesterday' },
    ],
    'GET /pulls/2/files?per_page=100&page=1': [
      { filename: 'src/index.ts' },
      { filename: 'docs/guide.md' },
    ],
    'GET /pulls/3/files?per_page=100&page=1': [
      { filename: 'docs-other/guide.md' },
    ],
    'GET /pulls/4/files?per_page=100&page=1': [
      { filename: 'archive/guide.md', previous_filename: 'docs/guide.md' },
    ],
    [`GET /commits?sha=${commit}&path=docs%2Fguide.md&per_page=100&page=1`]: [
      {
        sha: commit,
        html_url: 'https://github.com/example/repo/commit/1',
        commit: {
          message: `First line\nBody\n\nBackstage-User: user:default/ada\nCapy-Specs-Request: ${'a'.repeat(
            64,
          )}`,
          author: { name: 'GitHub App' },
          committer: { date: 'yesterday' },
        },
      },
    ],
  });
  expect(
    (await provider.pulls(source)).map(item => [item.number, item.state]),
  ).toEqual([
    [2, 'open'],
    [4, 'merged'],
  ]);
  expect(await provider.history(source, 'guide.md')).toEqual([
    {
      revision: commit,
      url: 'https://github.com/example/repo/commit/1',
      title: 'First line',
      date: 'yesterday',
      author: 'GitHub App',
      backstageUser: 'user:default/ada',
    },
  ]);
});

it('returns a complete diff only for the selected branch, revision and directory', async () => {
  const patch = '@@ -1 +1 @@\n-old\n+new';
  const files = [
    { filename: 'docs/guide.md', additions: 1, deletions: 1, patch },
    { filename: 'docs-other/guide.md', additions: 1, deletions: 1, patch },
  ];
  const { provider } = fixture({
    'GET /pulls/2': pull,
    'GET /pulls/2/files?per_page=100&page=1': files,
  });
  await expect(provider.compare!(source, 2, next)).resolves.toEqual([
    { path: 'guide.md', patch },
  ]);
  await expect(
    provider.compare!({ ...source, branch: 'other' }, 2, next),
  ).rejects.toThrow('does not target');
  await expect(provider.compare!(source, 2, commit)).rejects.toThrow(
    'revision changed',
  );

  const { provider: truncated } = fixture({
    'GET /pulls/2': pull,
    'GET /pulls/2/files?per_page=100&page=1': [
      { ...files[0], patch: undefined },
      files[1],
    ],
  });
  await expect(truncated.compare!(source, 2, next)).rejects.toThrow(
    'complete Markdown diff',
  );
});

it('creates an immutable proposal branch and reuses the PR on retry', async () => {
  const proposal = {
    actor: 'user:default/ada',
    requestId: 'request-1',
    revision: commit,
    path: 'guide.md',
    title: 'Update docs',
    content: 'New\n',
  };
  let branch = '';
  let marker = '';
  let created: unknown;
  const posts = new Map<string, Record<string, unknown>>();
  const { provider, mockFetch } = fixture({}, (key, init) => {
    if (init?.method === 'POST') posts.set(key, JSON.parse(String(init.body)));
    if (key.startsWith('GET /pulls?'))
      return Response.json(created ? [created] : []);
    if (key.startsWith('GET /git/ref/heads/capy-specs/'))
      return new Response(null, { status: 404 });
    if (key === 'POST /git/blobs') return Response.json({ sha: next });
    if (key === 'POST /git/trees') {
      return Response.json({ sha: root });
    }
    if (key === 'POST /git/commits') {
      const body = JSON.parse(String(init?.body));
      marker = body.message;
      return Response.json({ sha: next });
    }
    if (key === 'POST /git/refs') {
      const body = JSON.parse(String(init?.body));
      branch = body.ref.replace('refs/heads/', '');
      return Response.json({});
    }
    if (key === `GET /git/commits/${next}`)
      return Response.json({ message: marker });
    if (key === 'POST /pulls') {
      const body = JSON.parse(String(init?.body));
      created = {
        ...pull,
        body: body.body,
        head: { ...pull.head, ref: branch },
      };
      return Response.json(created);
    }
    return undefined;
  });
  const first = await provider.propose(source, proposal);
  expect(posts.get('POST /git/trees')).toEqual({
    base_tree: root,
    tree: [{ path: 'docs/guide.md', mode: '100644', type: 'blob', sha: next }],
  });
  expect(posts.get('POST /git/commits')?.parents).toEqual([commit]);
  expect(posts.get('POST /git/commits')?.message).toContain(
    'Backstage-User: user:default/ada',
  );
  expect(posts.get('POST /git/commits')).not.toHaveProperty('author');
  expect(posts.get('POST /git/commits')).not.toHaveProperty('committer');
  expect(posts.get('POST /git/refs')?.sha).toBe(next);
  expect(posts.get('POST /pulls')?.head).toBe(branch);
  expect(posts.get('POST /pulls')?.body).toContain('user:default/ada');
  expect(first).toMatchObject({ number: 2, revision: next, branch });
  await expect(provider.propose(source, proposal)).resolves.toEqual(first);
  await expect(
    provider.propose(source, { ...proposal, content: 'Different' }),
  ).rejects.toThrow('different proposal');
  expect(
    jest
      .mocked(mockFetch)
      .mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(5);
});

it('rejects a stale Markdown edit before mutating Git', async () => {
  const old = '1'.repeat(64);
  const oldTree = '2'.repeat(64);
  const oldDocs = '3'.repeat(64);
  const { provider, mockFetch } = fixture(
    {
      [`GET /git/commits/${old}`]: { tree: { sha: oldTree } },
      [`GET /git/trees/${oldTree}`]: {
        tree: [{ path: 'docs', type: 'tree', sha: oldDocs }],
      },
      [`GET /git/trees/${oldDocs}`]: {
        tree: [{ path: 'guide.md', type: 'blob', mode: '100644', sha: next }],
      },
    },
    key => {
      if (key.startsWith('GET /pulls?')) return Response.json([]);
      if (key.startsWith('GET /git/ref/heads/capy-specs/'))
        return new Response(null, { status: 404 });
      return undefined;
    },
  );
  await expect(
    provider.propose(source, {
      actor: 'user:default/ada',
      requestId: 'request-1',
      revision: old,
      path: 'guide.md',
      title: 'Update docs',
      content: 'New',
    }),
  ).rejects.toThrow('changed since it was read');
  expect(
    jest
      .mocked(mockFetch)
      .mock.calls.every(([, init]) => init?.method === 'GET'),
  ).toBe(true);
});

const draftBranch = 'capy-specs/draft-example';
const draftPull = {
  ...pull,
  draft: true,
  node_id: 'PR_draft',
  head: { ...pull.head, ref: draftBranch, sha: commit },
};
const draftFileList = 'GET /pulls/2/files?per_page=100&page=1';
const pushInput = {
  number: 2,
  revision: commit,
  files: [{ path: 'guide.md', content: 'Updated docs' }],
  title: 'Update docs',
  actor: 'user:default/editor',
  requestId: 'draft-push-1',
};

it('lists only open, same-repository Specs drafts with files in the documentation source', async () => {
  const { provider } = fixture({
    'GET /pulls?state=open&base=main&per_page=100&page=1': [
      draftPull,
      { ...draftPull, number: 3, draft: false },
      { ...draftPull, number: 4, state: 'closed' },
      { ...draftPull, number: 5, base: { ref: 'other' } },
      {
        ...draftPull,
        number: 6,
        head: { ...draftPull.head, repo: { full_name: 'fork/repo' } },
      },
      { ...draftPull, number: 7 },
    ],
    [draftFileList]: [{ filename: 'docs/guide.md' }],
    'GET /pulls/7/files?per_page=100&page=1': [{ filename: 'other/guide.md' }],
  });
  await expect(provider.drafts!(source)).resolves.toMatchObject([
    { number: 2, draft: true, branch: draftBranch, revision: commit },
  ]);
});

it('creates a shared draft with one complete commit and resumes an interrupted PR creation', async () => {
  let branch: string | undefined;
  let stagedMessage: string | undefined;
  let prAttempts = 0;
  const commits: unknown[] = [];
  const refs: unknown[] = [];
  const pullRequests: unknown[] = [];
  const { provider } = fixture({}, (key, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (key.startsWith('GET /pulls?state=all&head=')) return Response.json([]);
    if (key.startsWith('GET /git/ref/heads/capy-specs/')) {
      return branch
        ? Response.json({ object: { sha: next } })
        : new Response(null, { status: 404 });
    }
    if (key === `GET /git/commits/${next}`) {
      return Response.json({
        message: stagedMessage,
        parents: [{ sha: commit }],
      });
    }
    if (key === 'POST /git/blobs') return Response.json({ sha: next });
    if (key === 'POST /git/trees') return Response.json({ sha: root });
    if (key === 'POST /git/commits') {
      commits.push(body);
      stagedMessage = body.message;
      return Response.json({ sha: next });
    }
    if (key === 'POST /git/refs') {
      refs.push(body);
      branch = body.ref.replace('refs/heads/', '');
      return Response.json({});
    }
    if (key === 'POST /pulls') {
      pullRequests.push(body);
      prAttempts += 1;
      if (prAttempts === 1) return new Response(null, { status: 500 });
      return Response.json({
        ...draftPull,
        head: { ...draftPull.head, ref: branch, sha: next },
      });
    }
    return undefined;
  });
  const input = { ...pushInput, number: undefined };
  await expect(provider.pushDraft!(source, input)).rejects.toThrow('HTTP 500');
  await expect(provider.pushDraft!(source, input)).resolves.toMatchObject({
    draft: true,
    revision: next,
  });
  expect(commits).toEqual([
    expect.objectContaining({
      parents: [commit],
      message: expect.stringContaining('Backstage-User: user:default/editor'),
    }),
  ]);
  expect(refs).toEqual([{ ref: `refs/heads/${branch}`, sha: next }]);
  expect(pullRequests).toEqual(
    Array(2).fill(
      expect.objectContaining({
        title: pushInput.title,
        base: 'main',
        head: branch,
        draft: true,
      }),
    ),
  );
});

it('writes all edited and restored files in one commit and treats a competing ref update as a conflict', async () => {
  const competingRevision = 'f'.repeat(40);
  let headRevision = commit;
  let treeRequest: unknown;
  let refRequest: unknown;
  const { provider } = fixture(
    {
      'GET /pulls/2': draftPull,
      [draftFileList]: [{ filename: 'docs/guide.md' }],
      [`GET /git/commits/${competingRevision}`]: {
        message: 'A different update',
        parents: [{ sha: commit }],
      },
    },
    (key, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (key === `GET /git/ref/heads/${draftBranch}`)
        return Response.json({ object: { sha: headRevision } });
      if (key === 'POST /git/blobs') return Response.json({ sha: next });
      if (key === 'POST /git/trees') {
        treeRequest = body;
        return Response.json({ sha: root });
      }
      if (key === 'POST /git/commits') return Response.json({ sha: next });
      if (key === `PATCH /git/refs/heads/${draftBranch}`) {
        refRequest = body;
        headRevision = competingRevision;
        return new Response(null, { status: 422 });
      }
      return undefined;
    },
  );
  await expect(
    provider.pushDraft!(source, {
      ...pushInput,
      files: [
        ...pushInput.files,
        { path: 'restore.md', content: 'Restored', restore: true },
      ],
    }),
  ).rejects.toMatchObject({ name: 'ConflictError' });
  expect(treeRequest).toEqual({
    base_tree: root,
    tree: [
      { path: 'docs/guide.md', mode: '100644', type: 'blob', sha: next },
      { path: 'docs/restore.md', mode: '100644', type: 'blob', sha: next },
    ],
  });
  expect(refRequest).toEqual({ sha: next, force: false });
});

it('requires a current draft revision before marking the PR ready for review', async () => {
  let mutation: unknown;
  const { provider, mockFetch } = fixture(
    {
      'GET /pulls/2': draftPull,
      [draftFileList]: [{ filename: 'docs/guide.md' }],
      [`GET /git/ref/heads/${draftBranch}`]: { object: { sha: commit } },
    },
    (key, init) => {
      if (key === 'POST /graphql') {
        mutation = JSON.parse(String(init?.body));
        return Response.json({
          data: {
            markPullRequestReadyForReview: {
              pullRequest: { isDraft: false, headRefOid: commit },
            },
          },
        });
      }
      return undefined;
    },
  );
  await expect(provider.readyDraft!(source, 2, next)).rejects.toMatchObject({
    name: 'ConflictError',
  });
  expect(
    jest
      .mocked(mockFetch)
      .mock.calls.some(([url]) => String(url).endsWith('/graphql')),
  ).toBe(false);
  await expect(provider.readyDraft!(source, 2, commit)).resolves.toMatchObject({
    draft: false,
    revision: commit,
  });
  expect(mutation).toMatchObject({
    query: expect.stringContaining('markPullRequestReadyForReview'),
    variables: { id: draftPull.node_id },
  });
});

import knex from 'knex';
import {
  open,
  makeLinks,
  type Provider,
  type Session,
  type PlanningRequest,
} from './index';

const entity = 'component:default/refunds';
const revision = 'a'.repeat(40);
const next = 'b'.repeat(40);
const path = 'rules.md';
const pull = {
  number: 1,
  title: 'Allow 30 days',
  state: 'open',
  url: 'https://example.test/1',
  branch: 'change',
  revision: next,
};
const input = {
  requestId: 'request-01',
  title: pull.title,
  description: 'Extend returns',
  revision,
  path,
};
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: ':memory:' },
  useNullAsDefault: true,
});
afterAll(() => db.destroy());

async function fixture() {
  const plan = jest.fn(async (_body: PlanningRequest) => ({ goalId: 'first' }));
  const provider: Provider = {
    snapshot: async () => ({ revision, branch: 'main', files: [path] }),
    read: async () => '14 days',
    propose: async () => pull,
    pulls: async () => [pull],
    history: async () => [],
    compare: async () => [{ path, patch: '-14 days\n+30 days' }],
  };
  const session: Session = {
    user: 'user:default/ada',
    links: await makeLinks(db),
    plan,
    resolve: async ref => ({
      entityRef: ref,
      source: {
        host: 'example.test',
        repo: ref === entity ? 'shop/app' : 'shop/domain',
        branch: 'main',
        directory: 'docs',
      },
      writable: true,
      canPlan: true,
      related: ['domain:default/shop'],
    }),
    provider: () => provider,
  };
  return { plan, session, provider };
}

it('links the verified PR revision and related source to a single goal, even after restart', async () => {
  const { session, provider, plan } = await fixture();
  const api = await open(session, entity);
  const change = { ...input, revision: next, pullNumber: 1 };
  await api.goal(change);
  await (
    await open({ ...session, links: await makeLinks(db) }, entity)
  ).goal(change);
  expect(plan.mock.calls[0]).toEqual(plan.mock.calls[1]);
  const [request] = plan.mock.calls[0];
  expect(request.description).toContain('+30 days');
  expect(request.description).toContain(`shop/domain @ ${revision}`);
  expect(request.description).toContain(`shop/app @ ${next}`);
  expect(request.planning).toEqual({
    repo: 'shop/app',
    baseBranch: 'main',
    workflow: 'plan_with_code',
  });
  expect((await api.links()).links.map(l => l.status)).toEqual(['current']);
  provider.pulls = async () => [{ ...pull, revision }];
  expect((await api.links()).links[0].status).toBe('changed');
  provider.pulls = async () => [];
  expect((await api.links()).links[0].status).toBe('unknown');
});
it('loads the selected file for goal-first and rejects stale or out-of-scope input', async () => {
  const { session, plan } = await fixture();
  const api = await open(session, entity);
  await expect(api.goal({ ...input, revision: next })).rejects.toMatchObject({
    name: 'ConflictError',
  });
  await expect(api.document('../rules.md', revision)).rejects.toMatchObject({
    name: 'NotFoundError',
  });
  expect(plan).not.toHaveBeenCalled();
  await api.goal(input);
  expect(plan.mock.calls[0][0].description).toContain('14 days');
});
it('prevents a reader from proposing changes or planning and rejects an empty comparison', async () => {
  const { session, provider } = await fixture();
  const original = session.resolve;
  const api = await open(
    {
      ...session,
      resolve: async ref => ({
        ...(await original(ref)),
        writable: false,
        canPlan: false,
      }),
    },
    entity,
  );
  await expect(
    api.propose({ ...input, content: 'changed' }),
  ).rejects.toMatchObject({ name: 'NotAllowedError' });
  await expect(api.goal(input)).rejects.toMatchObject({
    name: 'NotAllowedError',
  });
  provider.compare = async () => [];
  await expect(
    (await open(session, entity)).goal({ ...input, pullNumber: 1 }),
  ).rejects.toThrow('No Markdown');
});

it('takes the proposal actor only from the authenticated session', async () => {
  const { session, provider } = await fixture();
  const submit = jest.spyOn(provider, 'propose');
  const api = await open(session, entity);
  const spoofed = {
    ...input,
    content: '30 days',
    actor: 'user:default/not-ada',
  };
  await api.propose(spoofed);
  expect(submit.mock.calls[0][1].actor).toBe(session.user);
});

it('pushes drafts with the authenticated actor and a scoped request id', async () => {
  const { session, provider } = await fixture();
  provider.pushDraft = jest.fn(async () => ({ ...pull, draft: true }));
  provider.readyDraft = jest.fn(async () => pull);
  provider.drafts = async () => [];
  const api = await open(session, entity);
  expect(api.source().draftsEnabled).toBe(true);
  const spoofed = {
    requestId: 'draft-1',
    revision,
    title: 'Update rules',
    files: [{ path, content: '30 days' }],
    actor: 'user:default/other',
  };
  await api.pushDraft(spoofed);
  const push = provider.pushDraft as jest.Mock;
  expect(push.mock.calls[0][1]).toMatchObject({
    actor: session.user,
    requestId: expect.stringMatching(/^specs-[a-f0-9]{64}$/),
  });
  await api.pushDraft(spoofed);
  expect(push.mock.calls[1][1].requestId).toBe(push.mock.calls[0][1].requestId);
  const other = await open({ ...session, user: 'user:default/other' }, entity);
  await other.pushDraft(spoofed);
  expect(push.mock.calls[2][1].requestId).not.toBe(
    push.mock.calls[0][1].requestId,
  );
});

it('validates draft paths and rejects duplicate or empty file lists', async () => {
  const { session, provider } = await fixture();
  provider.pushDraft = jest.fn(async () => pull);
  const api = await open(session, entity);
  const draft = { requestId: 'draft-1', revision, title: 'Update rules' };
  for (const invalid of [
    '',
    '../rules.md',
    '/rules.md',
    'a//b.md',
    'a/./b.md',
    'a\\b.md',
    'a%2fb.md',
    'a?b.md',
    'a#b.md',
    'a\nb.md',
    'rules.txt',
  ]) {
    await expect(
      api.pushDraft({ ...draft, files: [{ path: invalid, content: '' }] }),
    ).rejects.toMatchObject({ name: 'InputError' });
  }
  await expect(api.pushDraft({ ...draft, files: [] })).rejects.toMatchObject({
    name: 'InputError',
  });
  await expect(
    api.pushDraft({
      ...draft,
      files: [
        { path, content: 'one' },
        { path, content: 'two' },
      ],
    }),
  ).rejects.toMatchObject({ name: 'InputError' });
  expect(provider.pushDraft).not.toHaveBeenCalled();
});

it('requires write access for draft pushes and marking drafts ready', async () => {
  const { session, provider } = await fixture();
  provider.pushDraft = jest.fn(async () => pull);
  provider.readyDraft = jest.fn(async () => pull);
  const resolve = session.resolve;
  const api = await open(
    {
      ...session,
      resolve: async ref => ({
        ...(await resolve(ref)),
        writable: false,
      }),
    },
    entity,
  );
  await expect(
    api.pushDraft({
      requestId: 'draft-1',
      revision,
      title: 'Rules',
      files: [{ path, content: '' }],
    }),
  ).rejects.toMatchObject({ name: 'NotAllowedError' });
  await expect(api.readyDraft(1, next)).rejects.toMatchObject({
    name: 'NotAllowedError',
  });
  expect(provider.pushDraft).not.toHaveBeenCalled();
  expect(provider.readyDraft).not.toHaveBeenCalled();
  const writable = await open(session, entity);
  await writable.readyDraft(1, next);
  expect(provider.readyDraft).toHaveBeenCalledWith(
    expect.objectContaining({ branch: 'main' }),
    1,
    next,
  );
});

it('reads an open draft branch and rejects unavailable drafts', async () => {
  const { session, provider } = await fixture();
  provider.drafts = async () => [{ ...pull, draft: true }];
  const snapshot = jest
    .spyOn(provider, 'snapshot')
    .mockImplementation(async source => ({
      revision: next,
      branch: source.branch,
      files: [path],
    }));
  const read = jest.spyOn(provider, 'read');
  const api = await open(session, entity, 1);
  expect(snapshot).toHaveBeenCalledWith(
    expect.objectContaining({ branch: 'change' }),
  );
  await api.document(path, next);
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ branch: 'change' }),
    path,
    next,
  );
  await expect(api.document(path, revision)).rejects.toMatchObject({
    name: 'ConflictError',
  });
  await expect(open(session, entity, 2)).rejects.toMatchObject({
    name: 'NotFoundError',
  });
  provider.drafts = async () => [{ ...pull, draft: false }];
  await expect(open(session, entity, 1)).rejects.toMatchObject({
    name: 'NotFoundError',
  });
  provider.drafts = async () => [{ ...pull, draft: true, state: 'closed' }];
  await expect(open(session, entity, 1)).rejects.toMatchObject({
    name: 'NotFoundError',
  });
});

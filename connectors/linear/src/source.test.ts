import { ConfigReader } from '@backstage/config';
import { createLinearProvider } from './index';
import { LinearError } from './linear';
import { commentId, LinearSource } from './source';

const issue = (id: string, more: object = {}) => ({
  id,
  identifier: `WEB-${id}`,
  title: 'T',
  description: null,
  url: `https://linear.app/x/${id}`,
  team: { key: 'WEB' },
  state: { type: 'unstarted' },
  labels: { nodes: [{ name: 'Capy-Need' }] },
  ...more,
});
const page = (nodes: object[], endCursor?: string) => ({
  issues: { nodes, pageInfo: { hasNextPage: !!endCursor, endCursor } },
});
const source = (...answers: (object | Error)[]) => {
  const calls: [string, any][] = [];
  const graphql = async (query: string, variables: any, schema: any) => {
    calls.push([/(?:query|mutation) (\w+)/.exec(query)![1], variables]);
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return schema.parse(answer);
  };
  return {
    calls,
    linear: new LinearSource({ graphql } as any, {
      teams: ['WEB'],
      label: 'capy-need',
    }),
  };
};

describe('LinearSource', () => {
  it('reads all pages of open issues with the label', async () => {
    const { linear, calls } = source(
      page([issue('1')], 'c1'),
      page([
        issue('2', {
          state: { type: 'started' },
          labels: {
            nodes: [
              { name: 'capy-need' },
              { name: 'Acme/Shop' },
              { name: 'ui' },
            ],
          },
        }),
      ]),
    );
    expect(await linear.wanted()).toMatchObject([
      { ref: '1', key: 'WEB-1', stage: 'open', repo: null, wanted: true },
      { ref: '2', stage: 'started', repo: 'acme/shop', description: '' },
    ]);
    expect(calls[0][1].filter).toEqual({
      team: { key: { in: ['WEB'] } },
      labels: { some: { name: { eqIgnoreCase: 'capy-need' } } },
      state: { type: { nin: ['completed', 'canceled', 'duplicate'] } },
    });
    expect(calls[1][1].after).toBe('c1');
  });

  it('knows what is gone, and guesses no repository', async () => {
    const { linear } = source(
      page([
        issue('1', { labels: { nodes: [] }, state: { type: 'completed' } }),
        issue('2', { labels: { nodes: [{ name: 'a/b' }, { name: 'c/d' }] } }),
      ]),
    );
    const items = await linear.read(['1', '2', '3']);
    expect(items.get('1')).toMatchObject({ wanted: false, stage: 'done' });
    expect(items.get('2')!.repo).toBeNull();
    expect(items.get('3')).toBeNull();
  });

  const states = (...nodes: [string, string, number][]) => ({
    workflowStates: {
      nodes: nodes.map(([name, type, position]) => ({
        id: name,
        name,
        type,
        position,
      })),
    },
  });
  const move = async (
    all: object,
    to: 'started' | 'done' = 'started',
    statuses = {},
  ) => {
    const { linear, calls } = source(page([issue('1')]), all, {
      issueUpdate: { success: true },
    });
    Object.assign((linear as any).options, { statuses });
    await linear.move('1', to);
    return calls.at(-1)![1].stateId;
  };

  it('moves to the status by its name, whatever comes first', async () => {
    const team = states(
      ['Blocked', 'started', 1],
      ['In progress', 'started', 2],
      ['Released', 'completed', 1],
      ['Done', 'completed', 2],
    );
    expect(await move(team)).toBe('In progress');
    expect(await move(team, 'done')).toBe('Done');
    expect(await move(team, 'done', { done: 'released' })).toBe('Released');
  });

  it('guesses only when there is a single status', async () => {
    expect(await move(states(['Doing', 'started', 1]))).toBe('Doing');
    const two = states(['Blocked', 'started', 1], ['Doing', 'started', 2]);
    await expect(move(two)).rejects.toThrow('no started status “In Progress”');
    await expect(
      move(states(['Doing', 'started', 1]), 'started', { started: 'Work' }),
    ).rejects.toThrow('“Work”');
  });

  it('takes a comment that is there already for sent, and nothing else', async () => {
    const id = commentId('n:taken');
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(commentId('n:done')).not.toBe(id);
    const exists = new LinearError('Linear returned errors: taken', 'response');
    const sent = source(exists, { comment: { id } });
    await sent.linear.comment('1', 'text', 'n:taken');
    expect(sent.calls[0][1].input).toMatchObject({ id, issueId: '1' });
    await expect(
      source(exists, new Error('no')).linear.comment('1', 'x', 'k'),
    ).rejects.toBe(exists);
    const down = new LinearError('Linear request failed', 'request');
    await expect(source(down).linear.comment('1', 'x', 'k')).rejects.toBe(down);
  });
});

describe('settings of a source', () => {
  const provider = createLinearProvider(
    new ConfigReader({
      capy: { credentials: { linear: [{ id: 'cred', token: 'secret' }] } },
    }),
  );
  const item = (kind: 'connection' | 'source', config: object) => ({
    id: kind,
    name: kind,
    kind,
    provider: 'linear',
    enabled: true,
    version: 1,
    config: config as Record<string, unknown>,
  });
  const connections = new Map([
    ['c', item('connection', { credential: 'cred' })],
  ]);
  const config = {
    connection: 'c',
    teams: ['WEB'],
    label: 'capy-need',
    workflow: 'plan_with_code',
    repository: 'Acme/Shop',
    baseBranch: 'chore/new-site',
  };
  it('suggests capy-goal for new sources and accepts the legacy configured label', () => {
    expect(
      provider.descriptor.fields.source?.find(field => field.key === 'label'),
    ).toMatchObject({ default: 'capy-goal' });
    expect(() =>
      provider.validate(item('source', config), connections),
    ).not.toThrow();
  });
  it('makes one of valid settings only', () => {
    expect(
      provider.createSource!(item('source', config), connections),
    ).toMatchObject({
      workflow: 'plan_with_code',
      repo: 'acme/shop',
      baseBranch: 'chore/new-site',
      provider: 'linear',
    });
    for (const wrong of [
      { connection: 'x' },
      { teams: [] },
      { teams: ['a b'] },
      { label: ' ' },
      { repository: 'shop' },
      { repository: '' },
      { baseBranch: 'a b' },
    ])
      expect(() =>
        provider.validate(item('source', { ...config, ...wrong }), connections),
      ).toThrow();
  });
});

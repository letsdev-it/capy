import { GithubReader } from './reader';

const sha = 'a'.repeat(40);
const oldSha = 'b'.repeat(40);
const pr = { url: 'https://github.com/owner/repo/pull/12', number: 12, sha };
const user = (login: string, type = 'User') => ({ login, type });
const review = (
  id: number,
  login: string,
  state: string,
  commit_id = sha,
  type = 'User',
) => ({
  id,
  user: user(login, type),
  state,
  commit_id,
  body: `review-${id}`,
});
const comment = (
  id: number,
  login: string,
  pull_request_review_id: number,
  commit_id = sha,
) => ({
  id,
  user: user(login),
  pull_request_review_id,
  commit_id,
  body: `comment-${id}`,
  path: 'index.ts',
  line: 42,
});

function setup(
  decision: string | null,
  reviews: ReturnType<typeof review>[],
  comments: ReturnType<typeof comment>[] = [],
  head = sha,
  mergeable?: string | null,
  suites: { status: string; latest_check_runs_count: number }[] = [],
) {
  const request = jest.fn(async (url: URL, init: RequestInit) => {
    if (url.pathname === '/graphql') {
      expect(init.method).toBe('POST');
      const body = JSON.parse(String(init.body));
      expect(body.query).toContain('query PullRequestDecision');
      expect(body.query).not.toContain('mutation');
      expect(body.variables).toEqual({
        owner: 'owner',
        name: 'repo',
        number: 12,
      });
      return Response.json({
        data: {
          repository: {
            pullRequest: {
              headRefOid: head,
              reviewDecision: decision,
              mergeable,
            },
          },
        },
      });
    }
    expect(init.method).toBe('GET');
    if (url.pathname.endsWith('/reviews')) return Response.json(reviews);
    if (url.pathname.endsWith('/requested_reviewers'))
      return Response.json({
        users: [user('waiting')],
        teams: [{ slug: 'review-team' }],
      });
    if (url.pathname.endsWith('/pulls/12/comments'))
      return Response.json(comments);
    if (url.pathname.endsWith('/issues/12/comments'))
      return Response.json([
        { user: user('alice'), body: 'discussion' },
        { user: user('bot', 'Bot'), body: 'bot-comment' },
      ]);
    if (url.pathname.endsWith('/check-runs')) {
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer checks',
      );
      return Response.json({
        check_runs: [
          { name: 'test', status: 'completed', conclusion: 'success' },
        ],
      });
    }
    if (url.pathname.endsWith('/check-suites'))
      return Response.json({ check_suites: suites });
    if (url.pathname.endsWith('/statuses'))
      return Response.json([
        { context: 'build', state: 'pending' },
        { context: 'build', state: 'failure' },
      ]);
    throw new Error(`Unexpected request ${url}`);
  });
  return {
    reader: new GithubReader('fixture', request as typeof fetch, 'checks'),
    request,
  };
}

it.each([
  ['MERGEABLE', 'mergeable'],
  ['CONFLICTING', 'conflicting'],
  ['UNKNOWN', 'unknown'],
  [null, 'unknown'],
  [undefined, 'unknown'],
])('reports mergeability %s as %s', async (value, expected) => {
  const { reader, request } = setup('APPROVED', [], [], sha, value);
  await expect(reader.reviewSnapshot('owner/repo', pr)).resolves.toMatchObject({
    mergeable: expected,
  });
  expect(
    request.mock.calls.some(([, init]) =>
      String(init.body).includes('reviewDecision mergeable'),
    ),
  ).toBe(true);
});

it('uses provider decision and also requires a current human approval; bot and stale approval never suffice', async () => {
  const bot = review(1, 'capy[bot]', 'APPROVED', sha, 'Bot');
  const stale = review(2, 'alice', 'APPROVED', oldSha);
  for (const [decision, reviews, expected] of [
    ['APPROVED', [bot, stale], 'pending'],
    ['REVIEW_REQUIRED', [review(3, 'alice', 'APPROVED')], 'pending'],
    ['APPROVED', [bot, review(3, 'alice', 'APPROVED')], 'approved'],
    [null, [review(3, 'alice', 'APPROVED')], 'unknown'],
  ] as const) {
    const { reader } = setup(decision, [...reviews]);
    expect(await reader.reviewSnapshot('owner/repo', pr)).toMatchObject({
      decision: expected,
      checks: [
        { name: 'test', state: 'success' },
        { name: 'build', state: 'pending' },
      ],
      requests: [],
    });
  }
});

it('collects current human formal requests with contextual discussion, excluding bots and stale feedback', async () => {
  const { reader } = setup(
    'CHANGES_REQUESTED',
    [
      review(1, 'alice', 'CHANGES_REQUESTED'),
      review(2, 'bob', 'CHANGES_REQUESTED'),
      review(3, 'eve', 'COMMENTED'),
      review(4, 'capy[bot]', 'CHANGES_REQUESTED', sha, 'Bot'),
      review(5, 'old', 'CHANGES_REQUESTED', oldSha),
      review(6, 'alice', 'COMMENTED'),
    ],
    [
      comment(10, 'alice', 1),
      comment(11, 'bob', 2),
      comment(12, 'eve', 3),
      comment(13, 'old', 5, oldSha),
    ],
  );
  const snapshot = await reader.reviewSnapshot('owner/repo', pr);
  expect(snapshot.decision).toBe('changes_requested');
  expect(snapshot.reviewers).toContainEqual({
    name: 'waiting',
    state: 'PENDING',
  });
  expect(snapshot.requests.map(({ id, author }) => ({ id, author }))).toEqual([
    { id: '1', author: 'alice' },
    { id: '2', author: 'bob' },
  ]);
  expect(snapshot.requests[0].feedback).toContain('index.ts:42: comment-10');
  expect(snapshot.requests[0].feedback).toContain('review-3');
  expect(snapshot.requests[0].feedback).toContain('comment-12');
  expect(snapshot.requests[0].feedback).toContain('discussion');
  expect(snapshot.requests[1].feedback).toContain('comment-11');
  expect(snapshot.requests[1].feedback).not.toContain('discussion');
  expect(snapshot.requests.map(r => r.feedback).join()).not.toMatch(
    /review-4|review-5|comment-13|bot-comment/,
  );
});

it('does not act on a review whose head changed or a dismissed request', async () => {
  const { reader } = setup('APPROVED', [review(1, 'alice', 'DISMISSED')]);
  expect((await reader.reviewSnapshot('owner/repo', pr)).requests).toEqual([]);
  const changed = setup(
    'APPROVED',
    [review(1, 'alice', 'APPROVED')],
    [],
    oldSha,
  );
  await expect(changed.reader.reviewSnapshot('owner/repo', pr)).rejects.toThrow(
    'current revision',
  );
});

it('reads merged metadata separately from the closed pull request list and requires a boolean', async () => {
  const branches = { branch: 'capy/task', baseBranch: 'main' };
  const pulls = [
    {
      number: 12,
      state: 'closed',
      draft: false,
      head: { ref: branches.branch, sha, repo: { full_name: 'owner/repo' } },
      base: { ref: branches.baseBranch, repo: { full_name: 'owner/repo' } },
    },
  ];
  for (const merged of [true, false, undefined]) {
    const request = jest
      .fn()
      .mockResolvedValueOnce(Response.json(pulls))
      .mockResolvedValueOnce(
        Response.json({ state: 'closed', head: { sha }, merged }),
      );
    const result = await new GithubReader('fixture', request).check(
      'owner/repo',
      branches,
    );
    expect(result).toMatchObject(
      merged === undefined
        ? { state: 'unavailable' }
        : { state: 'closed', pr: { ...pr, merged } },
    );
  }
});

it('reads the latest authenticated developer bot response inside the execution time range only', async () => {
  const discussion = (
    id: number,
    login: string,
    type: string,
    created_at: string,
    body: string,
  ) => ({ id, user: user(login, type), body, created_at });
  const day = '2026-12-20T';
  const request = jest
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        [
          discussion(1, 'dev[bot]', 'Bot', `${day}10:59:59Z`, 'Stale'),
          discussion(
            2,
            'dev[bot]',
            'Bot',
            `${day}11:00:00Z`,
            'Earlier response',
          ),
        ],
        { headers: { link: '<next>; rel="next"' } },
      ),
    )
    .mockResolvedValueOnce(
      Response.json([
        discussion(
          3,
          'dev[bot]',
          'Bot',
          `${day}11:00:05Z`,
          'Unable to comply with review',
        ),
        discussion(
          4,
          'human',
          'User',
          `${day}11:00:06Z`,
          'Human impersonates response',
        ),
        discussion(5, 'reviewer[bot]', 'Bot', `${day}11:00:07Z`, 'Other app'),
        discussion(6, 'dev[bot]', 'User', `${day}11:00:08Z`, 'Impersonator'),
        discussion(7, 'dev[bot]', 'Bot', `${day}11:00:09Z`, '  '),
        discussion(
          8,
          'dev[bot]',
          'Bot',
          `${day}11:00:11Z`,
          'Following execution',
        ),
      ]),
    );
  const reader = new GithubReader(
    'fixture',
    request,
    undefined,
    async () => 'dev[bot]',
  );
  expect(
    await reader.developerResponse(
      'owner/repo',
      pr,
      new Date(`${day}11:00:00.500Z`),
      new Date(`${day}11:00:10.100Z`),
    ),
  ).toBe('Unable to comply with review');
  expect(request).toHaveBeenCalledTimes(2);
  expect(String(request.mock.calls[0][0])).toContain('/issues/12/comments');
  expect(
    request.mock.calls.every(([, options]) => options.method === 'GET'),
  ).toBe(true);
});

it('does not trust discussion if the developer app identity is unknown', async () => {
  const request = jest.fn();
  const reader = new GithubReader(
    'fixture',
    request,
    undefined,
    async () => undefined,
  );
  expect(
    await reader.developerResponse('owner/repo', pr, new Date()),
  ).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it('requires the assigned DEV Capy sign-off when its name is supplied', async () => {
  const request = jest.fn().mockResolvedValueOnce(
    Response.json([
      {
        id: 1,
        user: user('dev[bot]', 'Bot'),
        body: 'Correct response\n\nImplemented by capy-alice 🦫\n',
        created_at: '2026-12-20T11:00:01Z',
      },
      {
        id: 2,
        user: user('dev[bot]', 'Bot'),
        body: 'Wrong Capy\n\nImplemented by capy-bob 🦫',
        created_at: '2026-12-20T11:00:02Z',
      },
      {
        id: 3,
        user: user('dev[bot]', 'Bot'),
        body: 'Unsigned',
        created_at: '2026-12-20T11:00:03Z',
      },
    ]),
  );
  const reader = new GithubReader(
    'fixture',
    request,
    undefined,
    async () => 'dev[bot]',
  );
  expect(
    await reader.developerResponse(
      'owner/repo',
      pr,
      new Date('2026-12-20T11:00:00Z'),
      undefined,
      'capy-alice',
    ),
  ).toBe('Correct response\n\nImplemented by capy-alice 🦫');
});

describe('reviewerRequest', () => {
  const login = 'rev[bot]';
  const name = 'capy-alice';
  const since = new Date('2026-12-20T11:00:00.500Z');
  const formal = (id: number, overrides = {}) => ({
    ...review(id, login, 'CHANGES_REQUESTED', sha, 'Bot'),
    submitted_at: '2026-12-20T11:00:00Z',
    body: 'Fix the error.\n\nReviewed by capy-alice 🦫',
    ...overrides,
  });

  it('returns the latest authentic signed change request with its own inline comments', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(
        Response.json([formal(1)], { headers: { link: '<next>; rel="next"' } }),
      )
      .mockResolvedValueOnce(
        Response.json([
          formal(2),
          formal(3, { state: 'PENDING' }),
          formal(4, { user: user('other[bot]', 'Bot') }),
        ]),
      )
      .mockResolvedValueOnce(
        Response.json([
          { ...comment(10, login, 2), user: user(login, 'Bot') },
          { ...comment(11, login, 2, oldSha), user: user(login, 'Bot') },
          { ...comment(12, login, 1), user: user(login, 'Bot') },
          { ...comment(13, login, 2), user: user(login, 'User') },
        ]),
      );
    const reader = new GithubReader('fixture', request);
    const result = await reader.reviewerRequest(
      'owner/repo',
      pr,
      login,
      name,
      since,
    );
    expect(result).toEqual({
      id: '2',
      feedback:
        'Fix the error.\n\nReviewed by capy-alice 🦫\n\nindex.ts:42: comment-10',
    });
    expect(String(request.mock.calls[2][0])).toContain(
      '/pulls/12/reviews/2/comments',
    );
    expect(
      request.mock.calls.every(([, options]) => options.method === 'GET'),
    ).toBe(true);
  });

  it('rejects request superseded by approval, dismissal, another Capy, old revision or time', async () => {
    for (const overrides of [
      { state: 'APPROVED' },
      { state: 'DISMISSED' },
      { body: 'Reviewed by another-capy 🦫' },
      { commit_id: oldSha },
      { submitted_at: '2026-12-20T10:59:59Z' },
      { submitted_at: null },
    ]) {
      const request = jest
        .fn()
        .mockResolvedValueOnce(
          Response.json([formal(1), formal(2, overrides)]),
        );
      expect(
        await new GithubReader('fixture', request).reviewerRequest(
          'owner/repo',
          pr,
          login,
          name,
          since,
        ),
      ).toBeUndefined();
      expect(request).toHaveBeenCalledTimes(1);
    }
  });

  it('ignores a user with copied sign-off and app login', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(
        Response.json([formal(1, { user: user(login, 'User') })]),
      );
    expect(
      await new GithubReader('fixture', request).reviewerRequest(
        'owner/repo',
        pr,
        login,
        name,
        since,
      ),
    ).toBeUndefined();
  });
});

it('says which commit is the last one of a branch', async () => {
  const answers = [
    Response.json({ name: 'release/1', commit: { sha } }),
    new Response('', { status: 404 }),
    new Response('', { status: 503 }),
  ];
  const request = jest.fn(
    async (_url: URL, _init: RequestInit) => answers.shift()!,
  );
  const reader = new GithubReader('fixture', request as typeof fetch);
  expect(await reader.head('owner/repo', 'release/1')).toBe(sha);
  expect(String(request.mock.calls[0][0])).toContain('/branches/release%2F1');
  expect(await reader.head('owner/repo', 'gone')).toBeUndefined();
  await expect(reader.head('owner/repo', 'main')).rejects.toThrow('main');
});

it('says that CI goes on while a suite with checks is not completed', async () => {
  const read = async (...suites: [string, number][]) => {
    const { reader } = setup(
      null,
      [],
      [],
      sha,
      'MERGEABLE',
      suites.map(([status, count]) => ({
        status,
        latest_check_runs_count: count,
      })),
    );
    return (await reader.reviewSnapshot('owner/repo', pr)).checksRunning;
  };
  expect(await read(['in_progress', 1])).toBe(true);
  // An app that has nothing to say about the commit.
  expect(await read(['queued', 0], ['completed', 2])).toBeUndefined();
});

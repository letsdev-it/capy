import { developmentV1 } from '../domain';
import type { Board, BoardExecution, Task } from '../domain';
import type { WorkflowStep } from '../domain/workflow/types';
import type { GitDevCheck, GitReader } from '@letsdev-it/capy-core';
import { Steps } from '../telemetry/steps';
import { isObservable, observePullRequest } from './pullRequests';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const NOW = new Date('2026-12-23T12:00:00Z');
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);

const snapshot = {
  decision: 'pending' as const,
  reviewers: [],
  checks: [],
  requests: [],
  mergeable: 'mergeable' as const,
};

/** A task whose last step was done by `anna` and ended five minutes ago. */
function boardWith(
  definition: 'implement' | 'review' | 'fix',
  {
    step = {},
    run = {},
    pr = null,
  }: {
    step?: Partial<WorkflowStep>;
    run?: Partial<BoardExecution>;
    pr?: Task['pr'];
  } = {},
): Board {
  const role = definition === 'review' ? 'reviewer' : 'developer';
  return {
    goals: [],
    dependencies: [],
    tasks: [
      {
        id: 't',
        goalId: 'n',
        title: 't',
        description: '',
        repo: 'acme/api',
        baseBranch: null,
        pr,
        status: 'in_progress',
        statusReason: null,
        outcome: null,
        supersededBy: null,
        version: 1,
      },
    ],
    assignments: [
      {
        id: 'as',
        taskId: 't',
        role,
        herd: 'herd',
        startedAt: minutesAgo(10),
        endedAt: null,
        endReason: null,
      },
    ],
    capies: [
      {
        capyId: 'c',
        assignmentId: 'as',
        name: 'anna',
        herd: 'herd',
        host: 'host',
        status: 'idle',
        waitingFor: null,
        statusChangedAt: minutesAgo(5),
        acceptedAt: null,
        retiredAt: null,
      },
    ],
    executions: [
      {
        id: 'run',
        assignmentId: 'as',
        stepId: 's',
        state: 'succeeded',
        revision: definition === 'review' ? A : null,
        error: null,
        startedAt: minutesAgo(10),
        endedAt: minutesAgo(5),
        ...run,
      },
    ],
    runs: [
      {
        id: 'r',
        taskId: 't',
        number: 1,
        workflow: developmentV1,
        state: 'running',
        startedAt: minutesAgo(11),
        endedAt: null,
        endReason: null,
      },
    ],
    steps: [
      {
        id: 's',
        taskId: 't',
        runId: 'r',
        definition,
        sequence: 1,
        iteration: 1,
        state: 'settling',
        problem: null,
        problemDetail: null,
        input:
          definition === 'implement' ? {} : { pullRequest: 1, revision: A },
        output: null,
        assignmentId: 'as',
        evidence: null,
        readyAt: minutesAgo(11),
        sealedAt: minutesAgo(10),
        startedAt: minutesAgo(10),
        endedAt: null,
        endReason: null,
        ...step,
      },
    ],
  };
}

function reader(
  check: Partial<GitDevCheck> | Error,
  more: Partial<GitReader> = {},
) {
  return {
    check: jest.fn(async () => {
      if (check instanceof Error) throw check;
      return { state: 'missing' as const, checkedAt: '', ...check };
    }),
    approvedReview: jest.fn(async () => undefined as number | undefined),
    ...more,
  };
}
const observe = (
  board: Board,
  provider: GitReader,
  login: string | undefined = 'bot',
) =>
  observePullRequest(
    () => ({
      reader: provider,
      apps: { reviewerBotLogin: async () => login },
    }),
    board,
    board.tasks[0],
    new Steps(),
  );
const open = (sha = A, number = 1) => ({
  state: 'open' as const,
  pr: { number, sha, url: 'https://example.org/1' },
});

describe('observePullRequest', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['nothing there', { state: 'missing' }, 'missing'],
    ['an outage', { state: 'unavailable', error: 'HTTP 503' }, 'unavailable'],
    ['a broken connection', new Error('socket'), 'unavailable'],
    ['an answer without a change', { state: 'open' }, 'undetermined'],
    [
      'a closed change nobody can tell the end of',
      { ...open(), state: 'closed' },
      'undetermined',
    ],
    ['an open change', open(), 'confirmed'],
  ])('tells %s apart', async (_name, check, kind) => {
    const o = await observe(
      boardWith('implement'),
      reader(check as Partial<GitDevCheck>),
    );
    expect(o).toMatchObject({ kind, at: NOW });
  });

  it('reports an integration that was removed as an outage', async () => {
    const board = boardWith('implement');
    const o = await observePullRequest(
      () => {
        throw new Error('no integration');
      },
      board,
      board.tasks[0],
      new Steps(),
    );
    expect(o).toEqual({
      kind: 'unavailable',
      at: NOW,
      reason: 'no integration',
    });
  });

  it('takes the time before the first question', async () => {
    const provider = reader(open(), {
      reviewSnapshot: async () => {
        jest.advanceTimersByTime(30_000);
        return snapshot;
      },
    });
    expect((await observe(boardWith('implement'), provider)).at).toEqual(NOW);
  });

  it.each([
    [true, 'merged'],
    [false, 'closed'],
  ])('reports the end of a change (merged: %s)', async (merged, state) => {
    const provider = reader(
      { state: 'closed', pr: { ...open().pr, merged } },
      { reviewSnapshot: jest.fn() },
    );
    expect(await observe(boardWith('review'), provider)).toEqual({
      kind: 'confirmed',
      at: NOW,
      pr: { ...open().pr, state },
    });
    expect(provider.reviewSnapshot).not.toHaveBeenCalled();
  });

  it('settles nothing when the commit changes between two questions', async () => {
    const provider = reader(open(), {
      reviewSnapshot: async () => {
        throw new Error('Review decision is unavailable for this revision');
      },
    });
    expect(await observe(boardWith('review'), provider)).toMatchObject({
      kind: 'undetermined',
      reason: expect.stringContaining('revision'),
    });
  });

  it('does not take another pull request for the one of the task', async () => {
    const pr = { ...open().pr, state: 'open' as const };
    expect(
      await observe(boardWith('review', { pr }), reader(open(B, 2))),
    ).toMatchObject({ kind: 'undetermined' });
  });

  describe('the verdict of REV', () => {
    it('is asked for the commit of the review, also when the head moved', async () => {
      const provider = reader(open(B), {
        approvedReview: jest.fn(async () => 7),
      });
      const o = await observe(boardWith('review'), provider);
      expect(o).toMatchObject({
        pr: { sha: B },
        verdict: {
          executionId: 'run',
          revision: A,
          decision: 'approved',
          reviewId: '7',
        },
      });
      expect(provider.approvedReview).toHaveBeenCalledWith(
        'acme/api',
        expect.objectContaining({ sha: A }),
        'bot',
        'anna',
        minutesAgo(10),
      );
    });

    it('carries the requested changes', async () => {
      const provider = reader(open(), {
        reviewerRequest: async () => ({ id: '9', feedback: 'Add a test' }),
      });
      expect(await observe(boardWith('review'), provider)).toMatchObject({
        verdict: {
          decision: 'changes_requested',
          reviewId: '9',
          feedback: 'Add a test',
        },
      });
    });

    it('is null when it is not there and absent when nobody could look', async () => {
      const found = await observe(boardWith('review'), reader(open()));
      expect(found).toHaveProperty('verdict', null);
      const board = boardWith('review');
      const unknown = await observePullRequest(
        () => ({
          reader: reader(open()),
          apps: { reviewerBotLogin: async () => undefined },
        }),
        board,
        board.tasks[0],
        new Steps(),
      );
      expect(unknown).not.toHaveProperty('verdict');
      const running = boardWith('review', {
        run: { state: 'running', endedAt: null },
      });
      expect(await observe(running, reader(open()))).not.toHaveProperty(
        'verdict',
      );
    });
  });

  describe('the answer of DEV', () => {
    const answering = () =>
      reader(open(), { developerResponse: jest.fn(async () => 'Not needed') });

    it('is read when the commit did not change', async () => {
      const provider = answering();
      expect(await observe(boardWith('fix'), provider)).toMatchObject({
        refusal: { executionId: 'run', reason: 'Not needed' },
      });
      expect(provider.developerResponse).toHaveBeenCalledWith(
        'acme/api',
        expect.objectContaining({ sha: A }),
        minutesAgo(10),
        minutesAgo(5),
        'anna',
      );
    });

    it.each([
      ['there is a new commit', { step: { input: { revision: B } } }],
      ['the runner already told', { run: { refusalReason: 'No' } }],
      ['the turn failed', { run: { state: 'failed' as const } }],
    ])('is not needed when %s', async (_name, over) => {
      const provider = answering();
      expect(
        await observe(boardWith('fix', over), provider),
      ).not.toHaveProperty('refusal');
      expect(provider.developerResponse).not.toHaveBeenCalled();
    });
  });

  it('asks only about tasks that can have a change', () => {
    const observable = (board: Board) => isObservable(board, board.tasks[0]);
    expect(observable(boardWith('implement'))).toBe(true);
    const running = { run: { state: 'running' as const, endedAt: null } };
    expect(observable(boardWith('implement', running))).toBe(false);
    expect(
      observable(boardWith('fix', { ...running, pr: { ...open().pr } })),
    ).toBe(true);
    const done = boardWith('implement');
    done.tasks[0].status = 'done';
    expect(observable(done)).toBe(false);
  });
});

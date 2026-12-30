import type { Knex } from 'knex';
import { acceptPlan, type Board } from '../domain';
import { Draft } from '../domain/board/draft';
import { EVIDENCE_LIMIT_MS } from '../domain/workflow/blocks/capy/codeSteps';
import {
  advanceTask,
  issueStep,
  startReadyTasks,
} from '../domain/workflow/engine';
import type { GitDevCheck } from '@letsdev-it/capy-core';
import { listEvents, readBoard } from '../store/read';
import { developmentV4 } from '../domain';
import { memoryDatabase, publish } from '../testUtils';
import { ForemanInbox } from './foremanInbox';
import { Decisions } from './decisions';

const anna = { kind: 'human' as const, id: 'anna' };

describe('Decisions', () => {
  let db: Knex;
  let inbox: ForemanInbox;
  let check: Partial<GitDevCheck>;
  let decisions: Decisions;
  const reads = jest.fn();
  const change = (work: (draft: Draft) => void) =>
    inbox.submit(board => {
      const draft = new Draft(board);
      work(draft);
      return { ok: true, changes: draft.changes() };
    });
  beforeEach(async () => {
    db = await memoryDatabase();
    await publish(db, developmentV4);
    inbox = new ForemanInbox(db);
    check = { state: 'missing' };
    reads.mockReset();
    decisions = new Decisions({
      knex: db,
      inbox,
      git: () => ({
        apps: { reviewerBotLogin: async () => 'bot' },
        reader: {
          check: async () => {
            reads();
            return { state: 'missing', checkedAt: '', ...check };
          },
          approvedReview: async () => undefined,
        },
      }),
    });
    await inbox.submit(b =>
      acceptPlan(
        b,
        {
          goal: { id: 'n', title: 'n', description: '' },
          tasks: [
            {
              id: 't',
              title: 't',
              description: '',
              repo: 'acme/api',
              baseBranch: null,
            },
          ],
          dependencies: [],
        },
        { repoProblems: () => [] },
        { kind: 'planner' },
      ),
    );
    await change(startReadyTasks);
  });
  afterEach(() => db.destroy());

  const task = async () => (await readBoard(db)).tasks[0];
  /** The first attempt ends, with a result nobody can find or with an error. */
  const stuck = async (state: 'succeeded' | 'failed') => {
    await change(draft => {
      const assignment = {
        id: 'as',
        taskId: 't',
        role: 'developer',
        herd: 'herd',
        startedAt: draft.now,
        endedAt: null,
        endReason: null,
      };
      draft.addAssignment(assignment, { kind: 'foreman' });
      const run = issueStep(draft, draft.board.steps![0], {
        assignment,
        capy: { name: 'c' },
        executionId: 'run',
      });
      draft.executions.set('run', { ...run, state, endedAt: draft.now });
      const at = (ms: number) => new Date(draft.now.getTime() + ms);
      advanceTask(draft, 't', { kind: 'missing', at: at(0) });
      advanceTask(draft, 't', { kind: 'missing', at: at(EVIDENCE_LIMIT_MS) });
    });
  };
  const ask = async (over: { version?: number } = {}) => ({
    taskId: 't',
    stepId: 't:1',
    version: (await task()).version,
    ...over,
  });
  const steps = (board: Board) =>
    board.steps!.map(s => `${s.definition} ${s.state}`);

  it('asks the provider before it accepts that nothing changes', async () => {
    await stuck('succeeded');
    const done = await decisions.decide('no_change', await ask(), anna);
    expect(done.ok).toBe(true);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(await task()).toMatchObject({
      status: 'done',
      outcome: 'no_change',
    });
    expect(await listEvents(db, { kind: 'task', id: 't' })).toContainEqual(
      expect.objectContaining({
        kind: 'human.decided',
        actor: { kind: 'human', id: 'anna' },
        data: expect.objectContaining({ decision: 'no_change', stepId: 't:1' }),
      }),
    );
  });

  it.each(['retry', 'no_change'] as const)(
    'goes on with a pull request found instead of %s',
    async action => {
      await stuck('succeeded');
      check = {
        state: 'open',
        pr: { number: 1, sha: 'a'.repeat(40), url: 'https://example.org/1' },
      };
      const result = await decisions.decide(action, await ask(), anna);
      expect(result).toMatchObject({
        ok: false,
        rejections: [{ code: 'result_found' }],
      });
      expect(steps(await readBoard(db))).toEqual([
        'implement completed',
        'review ready',
      ]);
    },
  );

  it('waits with the decision while the provider does not answer', async () => {
    await stuck('succeeded');
    const before = await readBoard(db);
    check = { state: 'unavailable', error: 'HTTP 503' };
    for (const action of ['retry', 'no_change'] as const) {
      expect(await decisions.decide(action, await ask(), anna)).toMatchObject({
        ok: false,
        rejections: [{ code: 'provider_unavailable' }],
      });
    }
    expect(await readBoard(db)).toEqual(before);
  });

  it('retries a failure without asking and accepts only one of two clicks', async () => {
    await stuck('failed');
    const request = await ask();
    const results = await Promise.all([
      decisions.decide('retry', request, anna),
      decisions.decide('retry', request, anna),
    ]);
    expect(results.map(r => r.ok)).toEqual([true, false]);
    expect(results[1]).toMatchObject({
      rejections: [{ code: 'stale_version' }],
    });
    expect(reads).not.toHaveBeenCalled();
    expect(steps(await readBoard(db))).toEqual(['implement ready']);
  });

  it('refuses a decision when the task changed during the reading', async () => {
    await stuck('succeeded');
    const request = await ask();
    reads.mockImplementation(() => change(draft => draft.touchTask('t')));
    expect(await decisions.decide('no_change', request, anna)).toMatchObject({
      ok: false,
      rejections: [{ code: 'stale_version' }],
    });
    expect((await task()).status).toBe('needs_human');
  });
});

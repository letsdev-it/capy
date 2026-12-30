import type { Knex } from 'knex';
import { acceptPlan, developmentV1, developmentV5 } from '../domain';
import { Draft } from '../domain/board/draft';
import type { StepCause } from '../domain/workflow/types';
import { advanceTask, issueStep, moveStep } from '../domain/workflow/engine';
import { memoryDatabase } from '../testUtils';
import * as workflowSteps from './migrations/20261223000000_workflow_steps';
import * as workflowDefinitions from './migrations/20261223000001_workflow_definitions';
import * as answers from './migrations/20261223000002_answers';
import * as restarts from './migrations/20261223000003_restarts';
import * as workflowDrafts from './migrations/20261224000004_workflow_drafts';
import { listEvents, readBoard } from './read';
import { applyChanges, BoardConflictError } from './write';

describe('storage of workflow steps', () => {
  let db: Knex;
  beforeEach(async () => {
    db = await memoryDatabase();
    const plan = acceptPlan(
      await readBoard(db),
      {
        goal: { id: 'n', title: 'n', description: '' },
        tasks: [
          {
            id: 't',
            title: 'Task',
            description: '',
            repo: 'acme/api',
            baseBranch: null,
          },
        ],
        dependencies: [],
      },
      { repoProblems: () => [] },
      { kind: 'planner' },
    );
    if (plan.ok) await applyChanges(db, plan.changes);
  });
  afterEach(() => db.destroy());

  const change = async (work: (draft: Draft) => void) => {
    const draft = new Draft(await readBoard(db));
    work(draft);
    await applyChanges(db, draft.changes());
  };
  const step = async () => (await readBoard(db)).steps![0];
  const cause = (over: Partial<StepCause> = {}): StepCause => ({
    taskId: 't',
    runId: 't:run:1',
    source: 'human',
    scope: 'pr:1',
    externalId: '7',
    stepId: null,
    author: 'alice',
    content: 'Change it',
    revision: 'a'.repeat(40),
    observedAt: new Date('2026-12-23T10:00:00Z'),
    withdrawnAt: null,
    ...over,
  });
  /** The step of the task goes to a DEV. */
  const issue = () =>
    change(draft => {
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
      issueStep(draft, draft.board.steps![0], {
        assignment,
        capy: { name: 'anna' },
        executionId: 'run',
      });
    });

  it('keeps a step with its attempts and the complete order', async () => {
    await issue();
    const board = await readBoard(db);
    expect(board.steps).toEqual([
      {
        id: 't:1',
        taskId: 't',
        runId: 't:run:1',
        definition: 'implement',
        sequence: 1,
        iteration: 1,
        state: 'active',
        problem: null,
        problemDetail: null,
        input: {},
        output: null,
        variables: null,
        question: null,
        action: null,
        allowedAt: null,
        assignmentId: 'as',
        evidence: null,
        readyAt: expect.any(Date),
        sealedAt: expect.any(Date),
        startedAt: null,
        endedAt: null,
        endReason: null,
      },
    ]);
    expect(board.executions).toEqual([
      expect.objectContaining({
        id: 'run',
        stepId: 't:1',
        prompt: expect.stringContaining('Task'),
      }),
    ]);
    await change(draft => {
      const run = draft.board.executions![0];
      draft.executions.set('run', {
        ...run,
        state: 'succeeded',
        endedAt: draft.now,
      });
      advanceTask(draft, 't', { kind: 'missing', at: draft.now });
    });
    expect(await step()).toMatchObject({
      state: 'settling',
      evidence: { missingMs: 0, lastMissingAt: expect.any(String) },
    });
    const kinds = (await listEvents(db, { kind: 'task', id: 't' })).map(
      e => e.kind,
    );
    expect(kinds).toEqual(
      expect.arrayContaining(['step.opened', 'step.changed']),
    );
  });

  it('stores a cause once and gives it to one step', async () => {
    await change(draft => draft.setCause(cause()));
    await change(draft => draft.setCause(cause({ stepId: 't:1' })));
    // The same number means something else in another pull request.
    await change(draft => draft.setCause(cause({ scope: 'pr:2' })));
    await change(draft =>
      draft.setCause(cause({ scope: 'task', externalId: '7' })),
    );
    const { causes } = await readBoard(db);
    expect(causes).toHaveLength(3);
    expect(causes).toContainEqual(cause({ stepId: 't:1' }));
    await expect(
      db('board_step_causes').insert({
        task_id: 't',
        source: 'human',
        scope: 'task',
        external_id: '7',
        content: '',
        observed_at: new Date(),
      }),
    ).rejects.toHaveProperty('message', expect.stringMatching(/UNIQUE/));
  });

  it('writes nothing of a decision made on an old version', async () => {
    const old = await readBoard(db);
    await issue();
    const draft = new Draft(old);
    moveStep(draft, old.steps![0], { state: 'canceled' });
    draft.setCause(cause());
    const before = await readBoard(db);
    await expect(applyChanges(db, draft.changes())).rejects.toThrow(
      BoardConflictError,
    );
    expect(await readBoard(db)).toEqual(before);
  });

  it('rolls everything back when a later write fails', async () => {
    const before = await readBoard(db);
    const draft = new Draft(before);
    moveStep(draft, before.steps![0], { state: 'canceled' });
    draft.setCause(cause());
    await expect(
      applyChanges(db, draft.changes(), new Date(), async () => {
        throw new Error('disk full');
      }),
    ).rejects.toThrow('disk full');
    expect(await readBoard(db)).toEqual(before);
    expect(
      (await listEvents(db, { kind: 'task', id: 't' })).filter(e =>
        e.kind.startsWith('step.'),
      ),
    ).toHaveLength(1);
  });

  it('keeps the version a run started with', async () => {
    const [run] = (await readBoard(db)).runs!;
    expect(run).toMatchObject({
      id: 't:run:1',
      number: 1,
      state: 'running',
      workflow: developmentV5,
    });
    // Parsed once, so its policy is built once as well.
    expect((await readBoard(db)).runs![0].workflow).toBe(run.workflow);
    const replaced = {
      ...run,
      state: 'interrupted' as const,
      pullRequest: { number: 7, url: 'https://example.org/7', state: 'open' },
      cleanup: 'close' as const,
    };
    await change(draft => draft.setRun(replaced));
    expect((await readBoard(db)).runs![0]).toEqual(replaced);
    expect(await db('board_workflows')).toHaveLength(1);
  });

  it('refuses another content under the same version', async () => {
    const changed = { ...developmentV5, title: 'Changed' };
    await expect(
      change(draft =>
        draft.setRun({ ...draft.board.runs![0], workflow: changed }),
      ),
    ).rejects.toThrow('changed without a new version');
    expect((await readBoard(db)).runs![0].workflow).toEqual(developmentV5);
  });

  describe('migration to runs', () => {
    beforeEach(async () => {
      await issue();
      await change(draft => draft.setCause(cause()));
      await workflowDrafts.down(db);
      await restarts.down(db);
      await answers.down(db);
      await workflowDefinitions.down(db);
    });

    it('gives work in progress a first run', async () => {
      await workflowDefinitions.up(db);
      await answers.up(db);
      await restarts.up(db);
      await workflowDrafts.up(db);
      const board = await readBoard(db);
      expect(board.runs).toEqual([
        expect.objectContaining({
          id: 't:run:1',
          number: 1,
          state: 'running',
          endedAt: null,
          workflow: developmentV1,
        }),
      ]);
      expect(board.steps![0].runId).toBe('t:run:1');
      expect(board.causes![0].runId).toBe('t:run:1');
    });

    it('ends the run of a finished task', async () => {
      await db('board_tasks').update({ status: 'done', category: 'completed' });
      await workflowDefinitions.up(db);
      await answers.up(db);
      await restarts.up(db);
      await workflowDrafts.up(db);
      expect((await readBoard(db)).runs![0]).toMatchObject({
        state: 'completed',
        endedAt: expect.any(Date),
      });
    });
  });

  describe('migration', () => {
    beforeEach(async () => {
      await workflowDrafts.down(db);
      await restarts.down(db);
      await answers.down(db);
      await workflowDefinitions.down(db);
      await workflowSteps.down(db);
    });

    it('keeps finished work as it was', async () => {
      await db('board_tasks').update({ status: 'done', category: 'completed' });
      await db('board_executions').insert({
        id: 'old',
        assignment_id: 'as',
        state: 'succeeded',
        started_at: new Date(),
        human_context: 'alice: change',
      });
      const rows = await db('board_executions');
      await workflowSteps.up(db);
      await workflowDefinitions.up(db);
      await answers.up(db);
      await restarts.up(db);
      await workflowDrafts.up(db);
      expect(await db('board_executions')).toEqual(
        rows.map(r => ({ ...r, step_id: null, prompt: null, answer: null })),
      );
      const board = await readBoard(db);
      expect(board.steps).toEqual([]);
      expect(board.executions![0].stepId).toBeUndefined();
    });

    it('refuses work in progress before it changes anything', async () => {
      await db('board_tasks').update({
        status: 'in_review',
        category: 'in_progress',
      });
      await expect(workflowSteps.up(db)).rejects.toThrow('Task (t, in_review)');
      expect(await db.schema.hasTable('board_steps')).toBe(false);
      expect(await db.schema.hasColumn('board_executions', 'step_id')).toBe(
        false,
      );
    });
  });
});

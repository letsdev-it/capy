import type { Knex } from 'knex';
import {
  acceptAction,
  advanceTask,
  type Board,
  type CommandResult,
  retryStep,
} from '../domain';
import {
  registerAction,
  type ActionResult,
} from '../domain/workflow/blocks/actions';
import { Sim } from '../domain/workflow/sim';
import { taskWorkflow } from '../domain/workflow/position';
import { reviewedTextV3, developmentV3 } from '../domain/workflow/workflows';
import {
  type WorkflowDefinition,
  workflowProblems,
} from '../domain/workflow/definition';
import { z } from 'zod/v3';
import { readBoard } from '../store/read';
import { applyChanges } from '../store/write';
import { memoryDatabase } from '../testUtils';
import { Actions } from './actions';
import { ForemanInbox } from './foremanInbox';

const by = { kind: 'human' as const, id: 'anna' };
let results: (ActionResult | (() => Promise<ActionResult>))[];
let calls: { key: string; request: unknown; signal: AbortSignal }[];

const register = (type: string, repeatable: boolean) =>
  registerAction({
    type,
    version: 1,
    title: 'Mail',
    description: '',
    config: z.object({ to: z.string() }).strict(),
    fields: [{ kind: 'text', key: 'to', label: 'To', variables: true }],
    initial: { to: '' },
    describe: () => [],
    templates: ({ to }) => [to],
    outputs: [{ id: 'done', label: '' }],
    variables: { id: 'number' },
    save: (_previous, { id }) => ({ id }),
    target: () => 'post',
    repeatable: () => repeatable,
    prepare: ({ to }, fill) => ({ to: fill.text(to) }),
    run: async (request, { key, signal }) => {
      calls.push({ key, request, signal });
      const next = results.shift()!;
      return typeof next === 'function' ? next() : next;
    },
  });

register('test_mail', false);
register('test_ping', true);

describe('Actions', () => {
  let db: Knex;
  let inbox: ForemanInbox;
  let actions: Actions;
  const start = () =>
    new Actions({
      knex: db,
      inbox,
      connection: () => undefined,
      warn: jest.fn(),
    });
  beforeEach(async () => {
    db = await memoryDatabase();
    inbox = new ForemanInbox(db);
    actions = start();
    results = [];
    calls = [];
  });
  afterEach(() => db.destroy());

  const mail = (type = 'test_mail', failed?: string): WorkflowDefinition => {
    const w = JSON.parse(JSON.stringify(reviewedTextV3));
    w.start = 'send';
    w.blocks = {
      send: {
        type,
        version: 1,
        title: 'Send',
        config: { to: '{{task.title}}' },
        next: { done: 'done', ...(failed ? { failed } : {}) },
      },
      done: w.blocks.done,
      ...(failed ? { failed: w.blocks.failed } : {}),
    };
    delete w.constants;
    expect(workflowProblems(w)).toEqual([]);
    return w;
  };
  /** Stores a task that has just come to the action. */
  const seed = async (
    w: WorkflowDefinition,
    s = new Sim({ t: [] }, w, 'reviewed_text'),
  ) => {
    const { limits: _, ...board } = s.board;
    await applyChanges(db, {
      ...board,
      goals: board.goals.map(n => ({ ...n, version: 1 })),
      tasks: board.tasks.map(t => ({ ...t, version: 1 })),
      events: [],
    } as any);
  };
  const look = async () => {
    const board = await readBoard(db);
    return {
      board,
      task: board.tasks[0],
      step: board.steps!.at(-1)!,
    };
  };
  const drain = async () => {
    await actions.drain();
    await actions.settled();
    return look();
  };
  /** As if the pause before the next attempt were over. */
  const later = async () => {
    const { step } = await look();
    await db('board_steps')
      .where({ id: step.id })
      .update({ action: JSON.stringify({ ...step.action, nextAt: null }) });
  };
  const command = async (
    run: (
      board: Board,
      cmd: { taskId: string; version: number; stepId: string },
    ) => CommandResult,
  ) => {
    const { task, step } = await look();
    return inbox.submit(b =>
      run(b, { taskId: 't', version: task.version, stepId: step.id }),
    );
  };

  it('does the work and goes on with what it gave', async () => {
    await seed(mail());
    results = [{ kind: 'done', output: { id: 7 } }];
    const { task, step, board } = await drain();
    expect(calls).toMatchObject([{ key: 't:1', request: { to: 't' } }]);
    expect(step).toMatchObject({
      state: 'completed',
      output: { exit: 'done', id: 7 },
      variables: { id: 7 },
      action: { tries: [{ result: 'done' }] },
    });
    expect(task.status).toBe('done');
    expect(taskWorkflow(board, task)!.moves.map(m => m.block)).toEqual([
      'send',
      'done',
    ]);
    await drain();
    expect(calls).toHaveLength(1);
  });

  it('stores the attempt before it starts', async () => {
    await seed(mail());
    results = [
      async () => {
        expect((await look()).step).toMatchObject({
          state: 'active',
          action: { tries: [{ startedAt: expect.any(String) }] },
        });
        expect((await look()).task.status).toBe('in_progress');
        return { kind: 'done', output: {} };
      },
    ];
    expect((await drain()).task.status).toBe('done');
  });

  it('repeats a sure failure after a pause, then asks a person', async () => {
    await seed(mail());
    results = Array.from({ length: 5 }, () => ({
      kind: 'failed' as const,
      reason: 'Busy',
      retry: true,
    }));
    let now = await drain();
    expect(now.task).toMatchObject({
      status: 'waiting',
      statusReason: 'retry',
      waitingOn: 'provider:post',
    });
    await drain();
    expect(calls).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      await later();
      now = await drain();
    }
    expect(calls).toHaveLength(4);
    expect(new Set(calls.map(c => c.key)).size).toBe(1);
    expect(now.step).toMatchObject({
      problem: 'failed',
      problemDetail: 'Busy',
    });
    expect(now.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'error',
    });
    expect((await command((b, c) => retryStep(b, c, by))).ok).toBe(true);
    results = [{ kind: 'done', output: {} }];
    expect((await drain()).task.status).toBe('done');
  });

  it('goes the way for failures when there is one', async () => {
    await seed(mail('test_mail', 'failed'));
    results = [{ kind: 'failed', reason: 'No such address' }];
    const { task, step } = await drain();
    expect(task.status).toBe('failed');
    expect(step.variables).toEqual({ error: 'No such address' });
  });

  it('never repeats by itself what may have happened', async () => {
    await seed(mail('test_mail', 'failed'));
    results = [{ kind: 'unknown', reason: 'Cut off' }];
    let { task } = await drain();
    expect(task).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
      waitingOn: 'human:operator',
    });
    await drain();
    expect(calls).toHaveLength(1);
    expect((await command((b, c) => acceptAction(b, c, by))).ok).toBe(true);
    ({ task } = await look());
    expect(task.status).toBe('done');
    expect(calls).toHaveLength(1);
  });

  it('repeats what is safe to repeat', async () => {
    await seed(mail('test_ping'));
    results = [
      { kind: 'unknown', reason: 'Cut off' },
      { kind: 'done', output: {} },
    ];
    expect((await drain()).task.statusReason).toBe('retry');
    await later();
    expect((await drain()).task.status).toBe('done');
  });

  it('does not know what came of an attempt a restart of Capy cut off', async () => {
    await seed(mail());
    let finish = (_: ActionResult) => {};
    results = [
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    ];
    await actions.drain();
    const old = actions;
    actions = start();
    const { step } = await drain();
    expect(step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'unknown',
      problemDetail: 'Capy was restarted in the meantime',
    });
    // The late result of the old process changes nothing.
    finish({ kind: 'done', output: { id: 1 } });
    await old.settled();
    expect((await look()).step.problem).toBe('unknown');
  });

  it('asks before a new run does again what an earlier one did', () => {
    const s = new Sim({ t: [] }, mail(), 'reviewed_text');
    const [first] = s.board.steps!;
    s.board.runs!.unshift({
      ...s.board.runs![0],
      id: 'old',
      number: 0,
      state: 'completed',
    });
    s.board.steps = [
      {
        ...first,
        id: 'old:1',
        runId: 'old',
        sequence: 0,
        state: 'completed',
        output: { exit: 'done', id: 7 },
      },
    ];
    s.board.tasks = s.board.tasks.map(t => ({ ...t, status: 'planned' }));
    s.change(draft => advanceTask(draft, 't'));
    expect(s.step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'repeated',
    });
    expect(
      s.command((b, now) =>
        acceptAction(
          b,
          { taskId: 't', version: s.task.version, stepId: s.step!.id },
          by,
          now,
        ),
      ),
    ).toEqual([]);
    // It goes on with what the earlier run got.
    expect(s.board.steps!.at(-1)!.variables).toMatchObject({ id: 7 });
    expect(s.task.status).toBe('done');
  });

  it('says so when an action breaks its word', async () => {
    await seed(mail());
    results = [
      async () => {
        throw new Error('secret in here');
      },
    ];
    const { step } = await drain();
    expect(step).toMatchObject({
      problem: 'unknown',
      problemDetail: 'The action stopped with an error',
    });
  });

  it('works after a merge, between DEV and REV and with DEV after it', () => {
    const w: WorkflowDefinition = JSON.parse(JSON.stringify(developmentV3));
    w.triggers[0].to = 'send';
    w.blocks.send = {
      type: 'test_mail',
      version: 1,
      title: 'Send',
      config: { to: 'x' },
      next: { done: 'done', failed: 'done' },
    };
    w.blocks.check = {
      type: 'test_ping',
      version: 1,
      title: 'Check',
      config: { to: 'x' },
      next: { done: 'review', failed: 'fix' },
    };
    w.blocks.developer.next.changed = 'check';
    expect(workflowProblems(w)).toEqual([]);
  });
});

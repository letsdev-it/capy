import type { Server } from 'node:http';
import express from 'express';
import type { Knex } from 'knex';
import request from 'supertest';
import { BoardConflictError, ForemanInbox } from '../application/foremanInbox';
import type { Decisions } from '../application/decisions';
import { Herds } from '../application/herds';
import { ConflictError, InputError, NotFoundError } from '@letsdev-it/capy-core';
import {
  closeServers,
  memoryDatabase,
  publish,
  registration,
  serve,
} from '../testUtils';
import { createBoardRouter } from './boardRouter';
import { readBoard } from '../store/read';
import { acceptPlan, advanceTask, parseWorkflow } from '../domain';
import { Draft } from '../domain/board/draft';

jest.setTimeout(60_000);

const user = 'Bearer user';
const service = 'Bearer service';

class HttpError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

/** Authentication is the business of the host: a stub for the header. */
const requireReader = async (req: express.Request) => {
  if (!req.headers.authorization) throw new HttpError('no credentials', 401);
};
const requireOperator = async (req: express.Request) => {
  await requireReader(req);
  if (req.headers.authorization !== user) {
    throw new HttpError('users only', 403);
  }
  return 'user:default/ada';
};

/** What an error handler of a host does: it maps errors by their name. */
const statusOf = (error: Error & { statusCode?: number }) =>
  error.statusCode ??
  { InputError: 400, NotFoundError: 404, ConflictError: 409 }[error.name] ??
  500;

describe('createBoardRouter', () => {
  let db: Knex;
  beforeEach(async () => {
    db = await memoryDatabase();
  });
  afterEach(async () => {
    await closeServers();
    await db.destroy();
  });

  const setup = async (
    options: {
      problems?: string[];
      herds?: boolean;
      inbox?: Pick<ForemanInbox, 'submit'>;
      afterDecision?: () => Promise<void>;
      decide?: Decisions['decide'];
    } = {},
  ) => {
    const inbox = new ForemanInbox(db);
    const herds = new Herds(db, inbox);
    if (options.herds ?? true) {
      await herds.register('host', registration([{ name: 'herd' }]));
    }
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const app = express();
    app.use(
      createBoardRouter({
        knex: db,
        inbox: (options.inbox ?? inbox) as ForemanInbox,
        herds,
        requireOperator,
        requireReader,
        repoProblems: () => options.problems ?? [],
        logger,
        heartbeatTimeoutMs: 60_000,
        decisions: { decide: options.decide ?? jest.fn() },
        afterDecision: options.afterDecision,
      }),
    );
    app.use(
      (
        error: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(statusOf(error)).json({
          error: { name: error.name, message: error.message },
        });
      },
    );
    return { app: await serve(app), logger, herds };
  };
  const body = {
    title: 'Goal',
    tasks: [
      { key: 'a', title: 'A', repo: 'acme/api' },
      { key: 'b', title: 'B', repo: 'acme/api', baseBranch: 'dev' },
    ],
    dependencies: [
      {
        dependent: { kind: 'task', key: 'b' },
        prerequisite: { kind: 'task', key: 'a' },
      },
    ],
  };

  it('serves the workflow of a task and where the task is on it', async () => {
    const { app } = await setup();
    const get = (path: string) =>
      request(app).get(path).set('Authorization', user);
    const created = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    const { a, b } = created.body.taskIds;
    const ready = await get(`/board/tasks/${a}/workflow`);
    expect(ready.body).toMatchObject({
      workflow: {
        id: 'development',
        version: 5,
        start: 'implement',
        layout: null,
      },
      run: { number: 1, state: 'running' },
      current: 'developer',
      waiting: true,
      steps: [
        { block: 'implement', worker: 'developer', state: 'ready', capy: null },
      ],
    });
    expect((await get(`/board/tasks/${b}/workflow`)).body).toMatchObject({
      run: null,
      current: null,
      visits: {},
      steps: [],
    });
    expect((await get('/board/tasks/nobody/workflow')).status).toBe(404);
  });

  it('restarts a task and serves each of its runs', async () => {
    const afterDecision = jest.fn(async () => {});
    const { app } = await setup({ afterDecision });
    const created = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    const { a, b } = created.body.taskIds;
    const get = (path: string) =>
      request(app).get(`/board/tasks/${path}`).set('Authorization', user);
    const post = (id: string, version: number) =>
      request(app)
        .post(`/board/tasks/${id}/restart`)
        .set('Authorization', user)
        .send({ version });
    expect((await get(`${a}/workflow`)).body.restart).toEqual({
      workflow: { title: 'Development', version: 5 },
      interrupts: true,
      closes: null,
    });
    expect((await get(`${b}/workflow`)).body.restart).toBeNull();
    const { version } = (await readBoard(db)).tasks.find(t => t.id === a)!;
    expect((await post(a, version - 1)).status).toBe(409);
    expect((await post(b, 1)).status).toBe(400);
    expect((await post(a, version)).status).toBe(200);
    expect(afterDecision).toHaveBeenCalledTimes(1);
    const latest = (await get(`${a}/workflow`)).body;
    expect(latest.run.number).toBe(2);
    expect(latest.runs).toEqual([
      { number: 1, state: 'interrupted', version: 5, pullRequest: null },
      { number: 2, state: 'running', version: 5, pullRequest: null },
    ]);
    expect((await get(`${a}/workflow?run=1`)).body.run.number).toBe(1);
    expect((await get(`${a}/workflow?run=x`)).status).toBe(400);
  });

  it('takes a task without a repository for a workflow that has none', async () => {
    const { app } = await setup();
    const post = (task: object) =>
      request(app)
        .post('/board/goals')
        .set('Authorization', user)
        .send({ title: 'N', tasks: [{ key: 'a', title: 'A?', ...task }] });
    const created = await post({ workflow: 'second_opinion' });
    expect(created.status).toBe(201);
    const [task] = (await readBoard(db)).tasks;
    expect(task).toMatchObject({ repo: null, workflowId: 'second_opinion' });
    expect((await post({})).status).toBe(400);
  });

  it('creates a goal with tasks and a dependency by key', async () => {
    const { app } = await setup();
    const created = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    expect(created.status).toBe(201);
    const { goalId, taskIds } = created.body;
    const board = (
      await request(app).get('/board').set('Authorization', service)
    ).body;
    expect(board.goals.map((n: any) => n.id)).toEqual([goalId]);
    const status = (id: string) =>
      board.tasks.find((t: any) => t.id === id).status;
    expect(status(taskIds.a)).toBe('waiting');
    expect(board.parallel).toContainEqual({
      workflow: 'development',
      title: 'Development',
      running: 1,
      limit: 5,
    });
    expect(status(taskIds.b)).toBe('planned');
    expect(board.dependencies).toEqual([
      {
        dependent: { kind: 'task', id: taskIds.b },
        prerequisite: { kind: 'task', id: taskIds.a },
      },
    ]);
  });

  it('rejects an unknown key with 400', async () => {
    const { app } = await setup();
    const res = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send({
        ...body,
        dependencies: [
          {
            dependent: { kind: 'task', key: 'zzz' },
            prerequisite: { kind: 'task', key: 'a' },
          },
        ],
      });
    expect(res.status).toBe(400);
  });

  it('rejects a repository the environment refuses', async () => {
    const { app } = await setup({ problems: ['nope'] });
    const res = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('rejected');
    expect(res.body.rejections[0].code).toBe('repo_not_executable');
  });

  it('answers 409 to a withdrawal on a stale version', async () => {
    const { app } = await setup();
    const { goalId } = (
      await request(app)
        .post('/board/goals')
        .set('Authorization', user)
        .send(body)
    ).body;
    const res = await request(app)
      .post('/board/withdraw')
      .set('Authorization', user)
      .send({
        item: { kind: 'goal', id: goalId },
        version: 99,
        as: 'canceled',
      });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('stale_version');
  });

  it('shows the work and what it waits for', async () => {
    const { app, herds } = await setup();
    const { taskIds } = (
      await request(app)
        .post('/board/goals')
        .set('Authorization', user)
        .send(body)
    ).body;
    const work = async () =>
      (await request(app).get('/board').set('Authorization', user)).body.work;
    expect(await work()).toEqual([
      {
        taskId: taskIds.a,
        order: 'implement',
        title: 'Write the code',
        stepId: `${taskIds.a}:1`,
        step: 'implement',
        iteration: 1,
        attempt: 0,
        question: null,
        role: 'developer',
        capy: null,
        readyAt: expect.any(String),
        startedAt: null,
        waiting: { kind: 'hosts_offline' },
        problem: null,
        problemDetail: null,
        causes: [],
        actions: [],
      },
    ]);
    await herds.recordHeartbeat('host');
    expect((await work())[0].waiting).toEqual({ kind: 'free_place' });
    await herds.setEnabled('herd', 'herd', false);
    expect((await work())[0].waiting).toEqual({ kind: 'herds_disabled' });
    await herds.setEnabled('herd', 'herd', true);
    await herds.setEnabled('host', 'host', false);
    expect((await work())[0].waiting).toEqual({ kind: 'herds_disabled' });
    await herds.register(
      'host',
      registration([{ name: 'herd', role: 'reviewer' }]),
    );
    expect((await work())[0].waiting).toEqual({ kind: 'no_herd' });
  });

  it('lists the events of a goal', async () => {
    const { app } = await setup();
    const { goalId } = (
      await request(app)
        .post('/board/goals')
        .set('Authorization', user)
        .send(body)
    ).body;
    const res = await request(app)
      .get(`/board/goals/${goalId}/events`)
      .set('Authorization', user);
    expect(res.status).toBe(200);
    expect(res.body.events.map((e: any) => e.kind)).toContain('goal.accepted');
    expect(res.body.events[0].actor.kind).toBe('human');
  });

  it('rejects a plan when no active herd has the developer role', async () => {
    const none = await setup({ herds: false });
    const res = await request(none.app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.rejections)).toContain(
      'no herd with the developer role',
    );
    // A withdrawn herd does not count.
    const { app, herds } = await setup();
    await herds.register(
      'host',
      registration([{ name: 'other', role: 'reviewer' }]),
    );
    const withdrawn = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    expect(withdrawn.status).toBe(400);
  });

  it('lists the reasons of the Git integration before the herd problem', async () => {
    const { app } = await setup({ herds: false, problems: ['no Git'] });
    const res = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    expect(res.status).toBe(400);
    const text = JSON.stringify(res.body.rejections);
    expect(text).toContain('no Git');
    expect(text.indexOf('no Git')).toBeLessThan(
      text.indexOf('no herd with the developer role'),
    );
  });

  it('answers 400 to an invalid body with the list of issues', async () => {
    const { app } = await setup();
    const res = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send({ title: '', tasks: [] });
    expect(res.status).toBe(400);
    expect(res.body.error.name).toBe('InputError');
    expect(res.body.error.message).toMatch(/^Invalid request: title: /);
  });

  it('answers 409 with ConflictError when the version moved during the write', async () => {
    const { app } = await setup({
      inbox: {
        submit: async () => {
          throw new BoardConflictError({ kind: 'task', id: 't' }, 3);
        },
      },
    });
    const res = await request(app)
      .post('/board/goals')
      .set('Authorization', user)
      .send(body);
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      name: 'ConflictError',
      message: 'task t is no longer at version 3',
    });
  });

  describe('decisions about a step', () => {
    const accepted = {
      ok: true as const,
      changes: {
        goals: [],
        tasks: [],
        dependencies: [],
        assignments: [],
        capies: [],
        events: [],
      },
    };
    const send = (
      app: Server,
      path: string,
      content: object = { version: 3, stepId: 't:1' },
      who = user,
    ) =>
      request(app)
        .post(`/board/tasks/t/${path}`)
        .set('Authorization', who)
        .send(content);

    it.each([
      ['retry', 'retry'],
      ['no-change', 'no_change'],
    ])(
      'passes %s on with its author and runs the hook',
      async (path, action) => {
        const afterDecision = jest.fn(async () => {});
        const decide = jest.fn(async () => accepted);
        const { app } = await setup({ decide, afterDecision });
        await send(app, path).expect(200);
        expect(decide).toHaveBeenCalledWith(
          action,
          { taskId: 't', version: 3, stepId: 't:1' },
          { kind: 'human', id: 'user:default/ada' },
        );
        expect(afterDecision).toHaveBeenCalledTimes(1);
      },
    );

    it('is for operators and needs what the person was looking at', async () => {
      const decide = jest.fn(async () => accepted);
      const { app } = await setup({ decide });
      await send(app, 'retry', undefined, service).expect(403);
      await send(app, 'retry', { version: 3 }).expect(400);
      await send(app, 'no-change', { stepId: 't:1' }).expect(400);
      expect(decide).not.toHaveBeenCalled();
    });

    it.each([
      ['stale_version', 409],
      ['step_changed', 409],
      ['result_found', 409],
      ['provider_unavailable', 400],
    ])('answers %s with %s and the reason', async (code, status) => {
      const { app } = await setup({
        decide: async () => ({
          ok: false,
          rejections: [{ code, message: 'why' }],
        }),
      });
      const res = await send(app, 'retry').expect(status);
      expect(res.body.rejections).toEqual([{ code, message: 'why' }]);
    });
  });

  it('names its errors like the ones the Backstage handler maps', () => {
    expect(new InputError('x').name).toBe('InputError');
    expect(new ConflictError('x').name).toBe('ConflictError');
    expect(new NotFoundError('x').name).toBe('NotFoundError');
    expect(new InputError('x')).toBeInstanceOf(Error);
  });

  it('does not let a service principal write', async () => {
    const { app } = await setup();
    const res = await request(app)
      .post('/board/goals')
      .set('Authorization', service)
      .send(body);
    expect(res.status).toBe(403);
  });

  it('lets a service principal read the board', async () => {
    const { app } = await setup();
    const read = await request(app).get('/board').set('Authorization', service);
    expect(read.status).toBe(200);
    expect((await request(app).get('/board')).status).toBe(401);
  });

  it('gives the address of a signal only to the operator who asks', async () => {
    const { app } = await setup();
    await publish(
      db,
      parseWorkflow({
        id: 'deploy',
        version: 1,
        format: 2,
        title: 'Deploy',
        start: 'deployed',
        blocks: {
          deployed: {
            type: 'signal',
            version: 1,
            title: 'Deployed',
            config: { data: { type: 'boolean' } },
            next: { yes: 'done', no: 'done' },
          },
          done: {
            type: 'end',
            version: 2,
            title: 'Done',
            config: { status: 'done' },
            next: {},
          },
        },
        triggers: [],
      }),
    );
    const address = 'https://capy.example.org/signals';
    await new ForemanInbox(db, { signalAddress: address }).submit(b =>
      acceptPlan(
        b,
        {
          goal: { id: 'n', title: 'n', description: '' },
          tasks: [
            {
              id: 't',
              title: 't',
              description: '',
              repo: null,
              workflowId: 'deploy',
            } as any,
          ],
          dependencies: [],
        },
        { repoProblems: () => [] },
        { kind: 'planner' },
      ),
    );
    const get = (path: string, as: string) =>
      request(app).get(path).set('Authorization', as);
    const { secret } = (await readBoard(db)).runs![0].signals!;
    const { body: given } = await get('/board/tasks/t/signal', user);
    expect(given.url).toMatch(`${address}/`);
    const token = given.url.split('/').at(-1);

    expect((await get('/board/tasks/t/signal', service)).status).toBe(403);
    expect((await get('/board/tasks/x/signal', user)).status).toBe(404);
    for (const path of [
      '/board',
      '/board/tasks/t/workflow',
      '/board/tasks/t/events',
    ]) {
      const { status, text } = await get(path, user);
      expect(status).toBe(200);
      expect(text).not.toContain(secret);
      expect(text).not.toContain(token);
    }
  });

  it('shows the inbox to readers and lets operators put results away', async () => {
    const { app } = await setup();
    const inbox = () => request(app).get('/board/inbox');
    expect((await inbox()).status).toBe(401);
    expect((await inbox().set('Authorization', service)).body).toEqual({
      items: [],
    });
    const read = (as: string, sent: object) =>
      request(app)
        .post('/board/inbox/read')
        .set('Authorization', as)
        .send(sent);
    expect((await read(service, { ids: [] })).status).toBe(403);
    expect((await read(user, { ids: ['x'] })).status).toBe(200);
    expect((await read(user, {})).status).toBe(400);
  });

  it('creates a Planning goal once for concurrent retries with the same requestId', async () => {
    const { app } = await setup();
    const goal = {
      title: 'Shop',
      requestId: 'shop/plan',
      planning: { workflow: 'plan_without_code' },
    };
    const create = (input: object) =>
      request(app).post('/board/goals').set('Authorization', user).send(input);

    const attempts = await Promise.all([create(goal), create(goal)]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 201]);
    expect(attempts[0].body).toEqual(attempts[1].body);
    const { goalId, taskIds } = attempts[0].body;
    const board = await readBoard(db);
    expect(board.goals.map(g => g.id)).toEqual([goalId]);
    expect(board.tasks.map(t => t.id)).toEqual([taskIds.planning]);

    expect((await create({ ...goal, title: 'Another goal' })).status).toBe(409);
    expect((await create({ ...goal, requestId: '' })).status).toBe(400);
    await request(app)
      .get(`/board/goals/${goalId}`)
      .set('Authorization', user)
      .expect(200)
      .expect(({ body: found }) => {
        expect(found).toMatchObject({ id: goalId, title: 'Shop' });
      });
  });

  it('lets a workflow divide a goal and makes the tasks once accepted', async () => {
    const { app } = await setup();
    const post = (path: string, sent: object, as = user) =>
      request(app).post(path).set('Authorization', as).send(sent);
    const goal = { title: 'Shop', planning: { workflow: 'plan_without_code' } };
    expect((await post('/board/goals', { ...goal, ...body })).status).toBe(400);
    expect((await post('/board/goals', { title: 'Shop' })).status).toBe(400);
    const wrong = await post('/board/goals', {
      ...goal,
      planning: { workflow: 'reviewed_text' },
    });
    expect(wrong.body.rejections[0].code).toBe('wrong_kind');
    const { taskIds } = (await post('/board/goals', goal)).body;
    const id = taskIds.planning;
    // The Capy has answered.
    const board = await readBoard(db);
    const [planned] = board.steps!;
    await db('board_steps')
      .where({ id: planned.id })
      .update({
        state: 'completed',
        ended_at: new Date(),
        sealed_at: new Date(),
        output: JSON.stringify({ exit: 'done', value: {} }),
        variables: JSON.stringify({
          result: {
            summary: 'One task.',
            tasks: [
              {
                key: 'a',
                title: 'Write',
                description: 'All',
                workflow: 'reviewed_text',
              },
            ],
          },
        }),
      });
    await new ForemanInbox(db).submit(b => {
      const draft = new Draft(b);
      advanceTask(draft, id);
      return { ok: true, changes: draft.changes() };
    });
    const read = async () =>
      (await request(app).get('/board').set('Authorization', user)).body;
    const [work] = (await read()).work;
    expect(work.proposal).toMatchObject({
      value: { summary: 'One task.' },
      problems: [],
    });
    const { version } = (await read()).tasks[0];
    const decision = { version, stepId: work.stepId };
    const path = `/board/tasks/${id}/tasks`;
    expect(
      (await post(path, { ...decision, accept: true }, service)).status,
    ).toBe(403);
    expect((await post(path, { ...decision, accept: false })).status).toBe(400);
    expect((await post(path, { ...decision, accept: true })).status).toBe(200);
    // A second click makes no second task.
    expect((await post(path, { ...decision, accept: true })).status).toBe(409);
    const { tasks, goals } = await read();
    expect(tasks.map((t: any) => [t.title, t.status])).toEqual([
      ['Plan: Shop', 'done'],
      ['Write', 'waiting'],
    ]);
    expect(goals[0].status).toBe('in_progress');
  });
});

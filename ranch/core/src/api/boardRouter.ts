import express from 'express';
import { goalBody, Goals } from '../application/goals';
import { readGoalLinks } from '../application/goalSources';
import { readInbox, readNotices } from '../application/notices';
import { planEnvironment } from '../application/planEnvironment';
import Router from 'express-promise-router';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod/v3';
import {
  answerQuestion,
  awaitedSignal,
  Board,
  CommandResult,
  decideTasks,
  withdraw,
  type WorkflowLimits,
  workView,
  restartPreview,
  restartTask,
  runsOf,
  parallelRuns,
  taskWorkflow,
  waitsAt,
  workflowView,
} from '../domain';
import { BoardConflictError, ForemanInbox } from '../application/foremanInbox';
import type { Decisions } from '../application/decisions';
import type { Herds } from '../application/herds';
import { listEvents, readBoard, readLayout } from '../store/read';
import { ConflictError, NotFoundError } from '@letsdev-it/capy-core';
import { parse } from './parse';
import type { Logger } from '@letsdev-it/capy-core';

const decisionBody = z
  .object({ version: z.number().int(), stepId: z.string().min(1) })
  .strict();

const answerBody = decisionBody.extend({
  value: z.union([z.boolean(), z.string(), z.number()]),
  comment: z.string().max(10_000).optional(),
});

const tasksBody = z.union([
  decisionBody.extend({
    accept: z.literal(true),
    proposal: z.unknown().optional(),
  }),
  decisionBody.extend({
    accept: z.literal(false),
    comment: z.string().max(10_000),
  }),
]);

const restartBody = z.object({ version: z.number().int() }).strict();

const runQuery = z.object({
  run: z.coerce.number().int().positive().optional(),
});

const withdrawBody = z.object({
  item: z.object({ kind: z.enum(['task', 'goal']), id: z.string().min(1) }),
  version: z.number().int(),
  as: z.enum(['canceled', 'superseded', 'failed']),
  supersededBy: z.string().optional(),
  reason: z.string().optional(),
});

const MOVED_ON = ['stale_version', 'step_changed', 'result_found'];

export type BoardRouterOptions = {
  knex: Knex;
  inbox: ForemanInbox;
  herds: Herds;
  /** The id of the signed-in human; throws when the request has none. */
  requireOperator: (req: express.Request) => Promise<string>;
  /** Throws unless the request may read the board. */
  requireReader: (req: express.Request) => Promise<void>;
  /** Problems that keep a repository from being executed (Git integration). */
  repoProblems: (repo: string) => string[];
  logger: Logger;
  decisions: Pick<Decisions, 'decide'>;
  /** A host silent for longer is offline. */
  heartbeatTimeoutMs: number;
  workflowLimits?: WorkflowLimits;
  afterDecision?: () => Promise<void>;
};

/**
 * HTTP API of the board for humans and the Ranch Planner. It only sends
 * commands: they go to the Ranch Foreman inbox, which decides and writes. Reads go
 * straight to `store/read`. Errors are thrown as `InputError`,
 * `ConflictError` and `NotFoundError`, which the host maps to 400, 409 and
 * 404 by name; rejected commands are answered here with their reasons.
 */
export function createBoardRouter(options: BoardRouterOptions): express.Router {
  const {
    knex,
    inbox,
    herds,
    requireOperator,
    requireReader,
    repoProblems,
    logger,
  } = options;
  const router = Router();
  router.use(express.json());

  /** Waits for a command; a rejection or a lost race becomes the HTTP error. */
  const answer = async <T extends object>(
    res: express.Response,
    command: Promise<CommandResult<T>> | CommandResult<T>,
  ): Promise<(CommandResult<T> & { ok: true }) | undefined> => {
    let result: CommandResult<T>;
    try {
      result = await command;
    } catch (error) {
      if (error instanceof BoardConflictError) {
        throw new ConflictError(error.message);
      }
      throw error;
    }
    if (result.ok) return result;
    // The board moved on while the person was looking at it.
    const stale = result.rejections.every(r => MOVED_ON.includes(r.code));
    res.status(stale ? 409 : 400).json({
      error: stale ? 'stale_version' : 'rejected',
      rejections: result.rejections,
    });
    return undefined;
  };
  const run = <T extends object>(
    res: express.Response,
    command: (board: Board) => CommandResult<T>,
  ) => answer(res, inbox.submit(command));

  /** Herds are read before the command runs, since the check is sync. */
  const environment = async () => {
    return planEnvironment(herds, repoProblems);
  };

  const goalService = new Goals({ knex, inbox, environment });

  router.get('/board', async (req, res) => {
    await requireReader(req);
    const [board, hosts, allHerds] = await Promise.all([
      readBoard(knex),
      herds.hosts(),
      herds.allHerds(),
    ]);
    const links = new Map((await readGoalLinks(knex)).map(l => [l.goalId, l]));
    const { goals, tasks, dependencies, assignments, capies } = board;
    const work = workView(
      board,
      hosts,
      allHerds,
      options.heartbeatTimeoutMs,
      new Date(),
    );
    const parallel = parallelRuns({
      runs: board.runs,
      workflows: board.workflows,
      deletedWorkflows: board.deletedWorkflows,
      limits: options.workflowLimits,
    });
    res.json({
      goals: goals.map(n => {
        const from = links.get(n.id);
        return from
          ? {
              ...n,
              source: {
                provider: from.provider,
                key: from.key,
                url: from.url,
              },
            }
          : n;
      }),
      tasks: tasks.map(t => ({ ...t, waitsAt: waitsAt(board, t.id) })),
      dependencies,
      assignments,
      capies,
      work,
      parallel,
    });
  });

  router.get('/board/inbox', async (req, res) => {
    await requireReader(req);
    res.json({ items: await readInbox(knex) });
  });

  router.post('/board/inbox/read', async (req, res) => {
    await requireOperator(req);
    const { ids } = parse(
      z.object({ ids: z.array(z.string()).max(1000) }).strict(),
      req.body,
    );
    await readNotices(knex, ids);
    res.json({});
  });

  router.get('/board/tasks/:taskId/workflow', async (req, res) => {
    await requireReader(req);
    const board = await readBoard(knex);
    const task = board.tasks.find(t => t.id === req.params.taskId);
    if (!task) throw new NotFoundError('Unknown task');
    const { run: wanted } = parse(runQuery, req.query);
    const known = taskWorkflow(board, task, wanted);
    if (!known) {
      res.json({ workflow: null });
      return;
    }
    const { definition, ...position } = known;
    res.json({
      workflow: {
        ...workflowView(definition),
        layout: await readLayout(knex, definition),
      },
      ...position,
      runs: runsOf(board, task.id).map(x => ({
        number: x.number,
        state: x.state,
        version: x.workflow.version,
        pullRequest: x.pullRequest
          ? { number: x.pullRequest.number, url: x.pullRequest.url }
          : null,
      })),
      restart: restartPreview(board, task),
    });
  });

  router.get('/board/tasks/:taskId/events', async (req, res) => {
    await requireReader(req);
    res.json({
      events: await listEvents(knex, { kind: 'task', id: req.params.taskId }),
    });
  });

  router.get('/board/goals/:goalId', async (req, res) => {
    await requireReader(req);
    res.json(await goalService.get(req.params.goalId));
  });

  router.get('/board/goals/:goalId/events', async (req, res) => {
    await requireReader(req);
    res.json({
      events: await listEvents(knex, { kind: 'goal', id: req.params.goalId }),
    });
  });

  router.post('/board/goals', async (req, res) => {
    const user = await requireOperator(req);
    const { result, goalId, taskIds, replayed } = await goalService.create(
      parse(goalBody, req.body),
      user,
    );
    if (!result || (await answer(res, result))) {
      res.status(replayed ? 200 : 201).json({ goalId, taskIds });
    }
  });

  for (const [path, action] of [
    ['retry', 'retry'],
    ['no-change', 'no_change'],
    ['continue', 'continue'],
    ['accept', 'accept'],
    ['raise', 'raise'],
  ] as const) {
    router.post(`/board/tasks/:taskId/${path}`, async (req, res) => {
      const user = await requireOperator(req);
      const body = parse(decisionBody, req.body);
      const done = await answer(
        res,
        options.decisions.decide(
          action,
          { taskId: req.params.taskId, ...body },
          { kind: 'human', id: user },
        ),
      );
      logger.info(
        `Decision ${action} on task ${req.params.taskId} by ${user}: ${
          done ? 'accepted' : 'rejected'
        }`,
      );
      if (!done) return;
      await options.afterDecision?.();
      res.json({});
    });
  }

  // Not part of the board: whoever has the address may move the run.
  router.get('/board/tasks/:taskId/signal', async (req, res) => {
    await requireOperator(req);
    const url = awaitedSignal(await readBoard(knex), req.params.taskId);
    if (!url) throw new NotFoundError('the task waits for no signal');
    res.set('Cache-Control', 'no-store').json({ url });
  });

  router.post('/board/tasks/:taskId/answer', async (req, res) => {
    const user = await requireOperator(req);
    const body = parse(answerBody, req.body);
    const done = await run(res, board =>
      answerQuestion(
        board,
        { taskId: req.params.taskId, ...body },
        { kind: 'human', id: user },
      ),
    );
    if (!done) return;
    logger.info(`Question of task ${req.params.taskId} answered by ${user}`);
    await options.afterDecision?.();
    res.json({});
  });

  router.post('/board/tasks/:taskId/tasks', async (req, res) => {
    const user = await requireOperator(req);
    const body = parse(tasksBody, req.body);
    const env = await environment();
    const done = await run(res, board =>
      decideTasks(
        board,
        { taskId: req.params.taskId, ...body },
        env,
        randomUUID,
        { kind: 'human', id: user },
      ),
    );
    if (!done) return;
    logger.info(
      `Proposal of task ${req.params.taskId} ${
        body.accept ? 'accepted' : 'sent back'
      } by ${user}`,
    );
    await options.afterDecision?.();
    res.json({});
  });

  router.post('/board/tasks/:taskId/restart', async (req, res) => {
    const user = await requireOperator(req);
    const { version } = parse(restartBody, req.body);
    const done = await run(res, board =>
      restartTask(
        board,
        { taskId: req.params.taskId, version },
        { kind: 'human', id: user },
      ),
    );
    if (!done) return;
    logger.info(`Task ${req.params.taskId} restarted by ${user}`);
    await options.afterDecision?.();
    res.json({});
  });

  router.post('/board/withdraw', async (req, res) => {
    const user = await requireOperator(req);
    const body = parse(withdrawBody, req.body);
    const done = await run(res, board =>
      withdraw(board, body, { kind: 'human', id: user }),
    );
    if (!done) return;
    // Its place in the limit may have gone to another task.
    await options.afterDecision?.();
    res.json({});
  });

  return router;
}

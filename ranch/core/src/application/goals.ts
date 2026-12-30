import { createHash, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod/v3';
import {
  acceptPlan,
  type ItemRef,
  type PlanEnvironment,
  type PlanInput,
} from '../domain';
import { ConflictError, InputError, NotFoundError } from '@letsdev-it/capy-core';
import { readGoal } from '../store/read';
import { BoardConflictError, type ForemanInbox } from './foremanInbox';

const refSchema = z.union([
  z.object({ kind: z.literal('goal'), id: z.string().min(1).optional() }),
  z.object({
    kind: z.literal('task'),
    key: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
  }),
]);

export const goalFields = z.object({
  requestId: z.string().min(1).max(255).optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  tasks: z
    .array(
      z.object({
        key: z.string().min(1),
        title: z.string().min(1),
        description: z.string().optional(),
        repo: z.string().min(1).nullable().optional(),
        workflow: z.string().min(1).optional(),
        baseBranch: z.string().nullable().optional(),
      }),
    )
    .min(1)
    .optional(),
  /** Instead of tasks: a Planning workflow that proposes them. */
  planning: z
    .object({
      workflow: z.string().min(1),
      repo: z.string().min(1).nullable().optional(),
      baseBranch: z.string().nullable().optional(),
    })
    .strict()
    .optional(),
  dependencies: z
    .array(z.object({ dependent: refSchema, prerequisite: refSchema }))
    .optional(),
});

export const goalBody = goalFields.refine(
  b => !b.tasks !== !b.planning,
  'either tasks or planning',
);

type GoalRequest = {
  user_id: string;
  request_id: string;
  input_digest: string;
  goal_id: string;
  task_ids: string;
};

class GoalRequestRecorded extends Error {}

export class Goals {
  constructor(
    private readonly options: {
      knex: Knex;
      inbox: ForemanInbox;
      environment: () => Promise<PlanEnvironment>;
    },
  ) {}

  async get(goalId: string) {
    const goal = await readGoal(this.options.knex, goalId);
    if (!goal) throw new NotFoundError('Goal not found');
    return goal;
  }

  async create(
    { requestId, planning, ...body }: z.infer<typeof goalBody>,
    user: string,
  ) {
    const { knex, inbox, environment } = this.options;
    const key =
      requestId === undefined
        ? undefined
        : { user_id: user, request_id: requestId };
    const digest = key
      ? createHash('sha256')
          .update(JSON.stringify({ planning, ...body }))
          .digest('hex')
      : undefined;
    const requests = (db: Knex | Knex.Transaction) =>
      db<GoalRequest>('board_goal_requests');
    const previous = () =>
      key ? requests(knex).where(key).first() : undefined;
    const goalId = randomUUID();
    const wanted = planning
      ? [
          {
            key: 'planning',
            title: `Plan: ${body.title}`,
            description: body.description,
            ...planning,
          },
        ]
      : body.tasks!;
    const taskIds: Record<string, string> = Object.create(null);
    for (const t of wanted) {
      if (t.key in taskIds) {
        throw new InputError(`Duplicate task key: ${t.key}`);
      }
      taskIds[t.key] = randomUUID();
    }
    const resolve = (ref: z.infer<typeof refSchema>): ItemRef => {
      if (ref.kind === 'goal') return { kind: 'goal', id: ref.id ?? goalId };
      if (ref.key !== undefined) {
        if (!(ref.key in taskIds)) {
          throw new InputError(`Unknown task key: ${ref.key}`);
        }
        return { kind: 'task', id: taskIds[ref.key] };
      }
      if (ref.id !== undefined) return { kind: 'task', id: ref.id };
      throw new InputError('A task reference needs a key or an id');
    };
    const plan: PlanInput = {
      goal: {
        id: goalId,
        title: body.title,
        description: body.description ?? '',
      },
      ...(planning ? { divide: true } : {}),
      tasks: wanted.map(t => ({
        id: taskIds[t.key],
        title: t.title,
        description: t.description ?? '',
        repo: t.repo ?? null,
        workflowId: t.workflow ?? null,
        baseBranch: t.baseBranch ?? null,
      })),
      dependencies: (body.dependencies ?? []).map(d => ({
        dependent: resolve(d.dependent),
        prerequisite: resolve(d.prerequisite),
      })),
    };
    try {
      const result = await inbox.submit(
        async board => {
          if (await previous()) throw new GoalRequestRecorded();
          return acceptPlan(board, plan, await environment(), {
            kind: 'human',
            id: user,
          });
        },
        key && digest
          ? async trx => {
              const inserted = await requests(trx)
                .insert({
                  ...key,
                  input_digest: digest,
                  goal_id: goalId,
                  task_ids: JSON.stringify(taskIds),
                })
                .onConflict(['user_id', 'request_id'])
                .ignore()
                .returning('request_id');
              // Roll back the Goal if a concurrent transaction claimed the request.
              if (!inserted.length) throw new GoalRequestRecorded();
            }
          : undefined,
      );
      return { result, goalId, taskIds, replayed: false } as const;
    } catch (error) {
      if (error instanceof BoardConflictError)
        throw new ConflictError(error.message);
      if (!(error instanceof GoalRequestRecorded)) throw error;
      const recorded = await previous();
      if (!recorded || recorded.input_digest !== digest) {
        throw new ConflictError(
          'Goal requestId was already used with a different input',
        );
      }
      return {
        result: undefined,
        goalId: recorded.goal_id,
        taskIds: JSON.parse(recorded.task_ids) as Record<string, string>,
        replayed: true,
      } as const;
    }
  }
}

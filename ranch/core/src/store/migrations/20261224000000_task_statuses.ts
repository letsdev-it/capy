import type { Knex } from 'knex';

/**
 * Statuses that follow from the workflow. The reason becomes the type of
 * waiting and `waiting_on` says for whom. The log keeps the old names, as it
 * records what was shown then.
 */

/** Old status and reason, and what they are now. */
const MOVED: [
  from: { status: string; status_reason?: string },
  to: { status: string; status_reason: string | null; waiting_on?: string },
][] = [
  [
    { status: 'in_human_review' },
    {
      status: 'needs_human',
      status_reason: 'pr_review',
      waiting_on: 'human:maintainer',
    },
  ],
  [
    { status: 'approved' },
    {
      status: 'needs_human',
      status_reason: 'merge',
      waiting_on: 'human:maintainer',
    },
  ],
  ...['question', 'permission', 'decision'].map(
    (reason): (typeof MOVED)[number] => [
      { status: 'waiting_for_human', status_reason: reason },
      {
        status: 'needs_human',
        status_reason: reason,
        waiting_on: 'human:operator',
      },
    ],
  ),
  [
    { status: 'blocked', status_reason: 'error' },
    {
      status: 'needs_human',
      status_reason: 'error',
      waiting_on: 'human:operator',
    },
  ],
  // Which herd or host it is follows with the first check of the board.
  ...['quota', 'retry', 'host_offline'].map(
    (reason): (typeof MOVED)[number] => [
      { status: 'blocked', status_reason: reason },
      { status: 'waiting', status_reason: reason },
    ],
  ),
  [
    { status: 'superseded' },
    { status: 'canceled', status_reason: 'superseded' },
  ],
];

const started = (knex: Knex) =>
  knex('board_runs').where({ state: 'running' }).select('task_id');

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_tasks', table => {
    table.text('waiting_on').nullable();
  });
  for (const [from, to] of MOVED) {
    await knex('board_tasks').where(from).update(to);
  }
  // `ready` used to be also a step that waits for a Capy. Now the run of such
  // a task has started, and `ready` waits for a place in the limit.
  await knex('board_tasks')
    .where({ status: 'ready' })
    .whereIn('id', started(knex))
    .update({
      status: 'waiting',
      status_reason: 'capy',
      category: 'in_progress',
    });
}

export async function down(knex: Knex): Promise<void> {
  const tasks = () => knex('board_tasks');
  await tasks()
    .where({ status: 'waiting' })
    .whereIn('status_reason', ['capy', 'dependency'])
    .update({ status: 'ready', status_reason: null, category: 'not_started' });
  await tasks()
    .where({ status: 'waiting', status_reason: 'result' })
    .update({ status: 'in_progress', status_reason: null });
  await tasks()
    .where({ status: 'failed' })
    .update({ status: 'canceled', status_reason: null });
  for (const [from, to] of MOVED) {
    await tasks()
      .where({ status: to.status, status_reason: to.status_reason })
      .update({ status_reason: null, ...from });
  }
  await knex.schema.alterTable('board_tasks', table => {
    table.dropColumn('waiting_on');
  });
}

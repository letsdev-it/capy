import type { Knex } from 'knex';

/**
 * CPM is now the Ranch Planner and CEM the Ranch Foreman. Only the ids
 * of actors and of one effect move: the code compares them. Orders already
 * given to Capies and published workflows stay as they were.
 */
const ACTORS = [
  ['cpm', 'planner'],
  ['cem', 'foreman'],
] as const;
const EFFECT = ['"type":"notify_cpm"', '"type":"notify_planner"'] as const;

const replace = (
  knex: Knex,
  table: string,
  column: string,
  from: string,
  to: string,
) =>
  knex(table)
    .where(column, 'like', `%${from}%`)
    .update({ [column]: knex.raw('replace(??, ?, ?)', [column, from, to]) });

export async function up(knex: Knex): Promise<void> {
  for (const [from, to] of ACTORS) {
    await knex('board_task_events')
      .where({ actor_kind: from })
      .update({ actor_kind: to });
    await replace(
      knex,
      'board_escalations',
      'events',
      `"actor":"${from}"`,
      `"actor":"${to}"`,
    );
  }
  await replace(knex, 'board_effects', 'payload', EFFECT[0], EFFECT[1]);
}

export async function down(knex: Knex): Promise<void> {
  for (const [from, to] of ACTORS) {
    await knex('board_task_events')
      .where({ actor_kind: to })
      .update({ actor_kind: from });
    await replace(
      knex,
      'board_escalations',
      'events',
      `"actor":"${to}"`,
      `"actor":"${from}"`,
    );
  }
  await replace(knex, 'board_effects', 'payload', EFFECT[1], EFFECT[0]);
}

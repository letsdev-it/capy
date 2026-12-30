import type { Knex } from 'knex';

export type GoalLink = {
  goalId: string;
  sourceId: string;
  provider: string;
  ref: string;
  /** As people know it, e.g. `WEB-12`. */
  key: string;
  url: string;
  /** The task that divides the goal. */
  taskId: string;
  /** A digest of the text that was taken. */
  content: string;
  /** It was closed or taken back there while the goal goes on. */
  gone: boolean;
  moved: 'started' | 'done' | null;
};

export async function readLinks(
  knex: Knex | Knex.Transaction,
): Promise<GoalLink[]> {
  const rows = await knex('board_goal_sources').orderBy('created_at');
  return rows.map(r => ({
    goalId: r.goal_id,
    sourceId: r.source_id,
    provider: r.provider,
    ref: r.ref,
    key: r.key,
    url: r.url,
    taskId: r.task_id,
    content: r.content,
    gone: !!r.gone,
    moved: r.moved,
  }));
}

export async function addLink(
  trx: Knex.Transaction,
  link: GoalLink,
  now: Date,
) {
  await trx('board_goal_sources').insert({
    goal_id: link.goalId,
    source_id: link.sourceId,
    provider: link.provider,
    ref: link.ref,
    key: link.key,
    url: link.url,
    task_id: link.taskId,
    content: link.content,
    gone: link.gone,
    moved: link.moved,
    created_at: now,
  });
}

export async function changeLink(
  knex: Knex | Knex.Transaction,
  goalId: string,
  patch: Partial<Pick<GoalLink, 'content' | 'gone' | 'moved'>>,
) {
  await knex('board_goal_sources').where({ goal_id: goalId }).update(patch);
}

export async function sentReports(knex: Knex): Promise<Set<string>> {
  const rows = await knex('board_source_reports').select('goal_id', 'key');
  return new Set(rows.map(r => `${r.goal_id}/${r.key}`));
}

export async function markSent(
  knex: Knex,
  goalId: string,
  key: string,
  now: Date,
) {
  await knex('board_source_reports')
    .insert({ goal_id: goalId, key, sent_at: now })
    .onConflict(['goal_id', 'key'])
    .ignore();
}

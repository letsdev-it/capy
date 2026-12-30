import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { NoticeCategory, NoticeChange } from '../domain';

/** Older ones are only history; those that still matter are always given. */
const RECENT = 100;

export type InboxItem = {
  id: string;
  taskId: string;
  title: string;
  goalTitle: string | null;
  repo: string | null;
  category: NoticeCategory;
  reason: string;
  detail: string | null;
  pullRequest: { number: number; url: string } | null;
  createdAt: string;
  /** Somebody has to do something, or has not seen the result yet. */
  open: boolean;
};

/** Written with the changes it comes from, so neither is there alone. */
export async function writeNotices(
  trx: Knex.Transaction,
  changes: readonly NoticeChange[],
  now: Date,
): Promise<void> {
  for (const { taskId, notice } of changes) {
    // A result is over as well once the task is started again.
    await trx('board_notices')
      .where({ task_id: taskId, ended_at: null })
      // What changed at another board is over once somebody has read it.
      .whereNot('reason', 'like', 'source_%')
      .update({ ended_at: now });
    if (!notice) continue;
    await trx('board_notices').insert({
      id: randomUUID(),
      task_id: taskId,
      category: notice.category,
      reason: notice.reason,
      detail: notice.detail,
      created_at: now,
    });
  }
}

/** Something to know about a task besides its state. */
export async function addNotice(
  trx: Knex.Transaction,
  notice: {
    taskId: string;
    category: NoticeCategory;
    reason: string;
    detail: string;
  },
  now: Date,
): Promise<void> {
  await trx('board_notices').insert({
    id: randomUUID(),
    task_id: notice.taskId,
    category: notice.category,
    reason: notice.reason,
    detail: notice.detail,
    created_at: now,
  });
}

export async function readInbox(knex: Knex): Promise<InboxItem[]> {
  const query = () =>
    knex('board_notices as n')
      .join('board_tasks as t', 't.id', 'n.task_id')
      .leftJoin('board_goals as d', 'd.id', 't.goal_id')
      .select(
        'n.*',
        't.title as title',
        't.repo as repo',
        't.pull_request as pull_request',
        'd.title as goal_title',
      )
      .orderBy('n.created_at', 'desc')
      .orderBy('n.id');
  const [open, over] = await Promise.all([
    query().whereNull('n.ended_at').whereNull('n.read_at'),
    query()
      .where(q => q.whereNotNull('n.ended_at').orWhereNotNull('n.read_at'))
      .limit(RECENT),
  ]);
  return [...open, ...over].map((row): InboxItem => {
    const pr = row.pull_request ? JSON.parse(row.pull_request) : null;
    return {
      id: row.id,
      taskId: row.task_id,
      title: row.title,
      goalTitle: row.goal_title,
      repo: row.repo,
      category: row.category,
      reason: row.reason,
      detail: row.detail,
      pullRequest: pr && { number: pr.number, url: pr.url },
      createdAt: new Date(row.created_at).toISOString(),
      open: !row.ended_at && !row.read_at,
    };
  });
}

/** Only what asks for nothing; the rest is over when the task is helped. */
export async function markRead(
  knex: Knex,
  ids: readonly string[],
  now = new Date(),
): Promise<void> {
  await knex('board_notices')
    .whereNull('read_at')
    .where(q =>
      q.where({ category: 'result' }).orWhere('reason', 'like', 'source_%'),
    )
    .whereIn('id', [...ids])
    .update({ read_at: now });
}

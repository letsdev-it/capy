import type { Knex } from 'knex';

const CATEGORY: Record<string, string> = {
  question: 'question',
  permission: 'question',
  decision: 'question',
  pr_review: 'review',
  merge: 'review',
};

/** What people are told in the Inbox. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('board_notices', table => {
    table.comment('What people were told about tasks');
    table.text('id').primary();
    table.text('task_id').notNullable().index();
    table.text('category').notNullable();
    table.text('reason').notNullable();
    table.text('detail').nullable();
    table.dateTime('created_at').notNullable().index();
    table.dateTime('ended_at').nullable().comment('Nobody is needed any more');
    table.dateTime('read_at').nullable();
  });
  // Tasks that wait for a person already.
  const waiting = await knex('board_tasks')
    .where({ status: 'needs_human' })
    .whereNotNull('status_reason');
  for (const task of waiting) {
    await knex('board_notices').insert({
      id: `${task.id}:first`,
      task_id: task.id,
      category: CATEGORY[task.status_reason] ?? 'problem',
      reason: task.status_reason,
      detail: null,
      created_at: task.updated_at,
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_notices');
}

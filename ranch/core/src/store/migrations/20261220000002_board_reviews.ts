import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_tasks', table => {
    table.text('review_snapshot').nullable();
    table.text('handled_requests').nullable();
  });
}
export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_tasks', table => {
    table.dropColumn('handled_requests');
    table.dropColumn('review_snapshot');
  });
}

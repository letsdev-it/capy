import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_tasks', table => {
    table.text('refusal_reason').nullable();
  });
  await knex.schema.alterTable('board_executions', table => {
    table.text('feedback_revision').nullable();
    table.text('refusal_reason').nullable();
  });
}
export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_executions', table => {
    table.dropColumn('feedback_revision');
    table.dropColumn('refusal_reason');
  });
  await knex.schema.alterTable('board_tasks', table => {
    table.dropColumn('refusal_reason');
  });
}

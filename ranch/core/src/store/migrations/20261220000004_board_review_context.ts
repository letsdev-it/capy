import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_executions', table => {
    table.text('human_context').nullable();
  });
}
export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_executions', table => {
    table.dropColumn('human_context');
  });
}

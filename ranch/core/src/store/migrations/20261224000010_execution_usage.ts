import type { Knex } from 'knex';

/** What attempts have used, and why the runner ended them. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_executions', table => {
    table.text('usage').nullable();
    table.text('stopped').nullable();
  });
  await knex.schema.alterTable('board_steps', table => {
    table.integer('raised').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_steps', table => {
    table.dropColumn('raised');
  });
  await knex.schema.alterTable('board_executions', table => {
    table.dropColumn('usage');
    table.dropColumn('stopped');
  });
}

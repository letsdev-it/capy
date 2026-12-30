import type { Knex } from 'knex';

/** The workflow a task was given and the answers of Capies. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_tasks', table => {
    table.text('workflow_id').nullable();
  });
  await knex.schema.alterTable('board_executions', table => {
    table.text('answer').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_executions', table => {
    table.dropColumn('answer');
  });
  await knex.schema.alterTable('board_tasks', table => {
    table.dropColumn('workflow_id');
  });
}

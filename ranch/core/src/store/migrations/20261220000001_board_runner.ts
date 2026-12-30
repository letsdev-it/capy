import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_tasks', table => {
    table.text('pull_request').nullable();
  });
  await knex.schema.alterTable('board_executions', table => {
    table.text('feedback').nullable();
  });
  await knex.schema.createTable('board_effects', table => {
    table.increments('id').primary();
    table.text('task_id').notNullable();
    table.integer('version').notNullable();
    table.text('payload').notNullable();
    table.timestamp('completed_at', { useTz: true }).nullable();
  });
}
export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_effects');
  await knex.schema.alterTable('board_executions', table =>
    table.dropColumn('feedback'),
  );
  await knex.schema.alterTable('board_tasks', table =>
    table.dropColumn('pull_request'),
  );
}

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('board_escalations', table => {
    table.text('id').primary();
    table.text('task_id').notNullable().index();
    table.text('capy_id').notNullable().index();
    table.text('assignment_id').notNullable().index();
    table.text('execution_id').notNullable();
    table.text('category').notNullable();
    table.text('status').notNullable().index();
    table.text('request_id').notNullable();
    table.text('request').notNullable();
    table.text('answer').nullable();
    table.text('answered_by').nullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.text('target').notNullable();
    table.integer('version').notNullable();
    table.text('events').notNullable();
    table.unique(['execution_id', 'category', 'request_id']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_escalations');
}

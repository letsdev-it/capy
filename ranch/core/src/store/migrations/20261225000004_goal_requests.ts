import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('board_goal_requests', table => {
    table.text('user_id').notNullable();
    table.string('request_id', 255).notNullable();
    table.string('input_digest', 64).notNullable();
    table.string('goal_id').notNullable();
    table.text('task_ids').notNullable();
    table.primary(['user_id', 'request_id']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_goal_requests');
}

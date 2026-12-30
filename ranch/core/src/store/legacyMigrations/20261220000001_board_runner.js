exports.up = async function up(knex) {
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
};
exports.down = async function down(knex) {
  await knex.schema.dropTable('board_effects');
  await knex.schema.alterTable('board_executions', table =>
    table.dropColumn('feedback'),
  );
  await knex.schema.alterTable('board_tasks', table =>
    table.dropColumn('pull_request'),
  );
};

exports.up = async function up(knex) {
  await knex.schema.alterTable('board_tasks', table => {
    table.text('refusal_reason').nullable();
  });
  await knex.schema.alterTable('board_executions', table => {
    table.text('feedback_revision').nullable();
    table.text('refusal_reason').nullable();
  });
};
exports.down = async function down(knex) {
  await knex.schema.alterTable('board_executions', table => {
    table.dropColumn('feedback_revision');
    table.dropColumn('refusal_reason');
  });
  await knex.schema.alterTable('board_tasks', table => {
    table.dropColumn('refusal_reason');
  });
};

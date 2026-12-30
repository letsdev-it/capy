exports.up = async function up(knex) {
  await knex.schema.alterTable('board_executions', table => {
    table.text('human_context').nullable();
  });
};
exports.down = async function down(knex) {
  await knex.schema.alterTable('board_executions', table => {
    table.dropColumn('human_context');
  });
};

exports.up = async function up(knex) {
  await knex.schema.alterTable('board_tasks', table => {
    table.text('review_snapshot').nullable();
    table.text('handled_requests').nullable();
  });
};
exports.down = async function down(knex) {
  await knex.schema.alterTable('board_tasks', table => {
    table.dropColumn('handled_requests');
    table.dropColumn('review_snapshot');
  });
};

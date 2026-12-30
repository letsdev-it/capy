import type { Knex } from 'knex';

/** Signals from other systems and the secret of their addresses. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_runs', table => {
    table.text('signals').nullable();
  });
  await knex.schema.createTable('board_signals', table => {
    table.comment('What other systems sent to a block of a run');
    table.text('run_id').notNullable();
    table.text('block').notNullable();
    table.integer('round').notNullable();
    table.text('value').notNullable();
    table.dateTime('received_at').notNullable();
    table.primary(['run_id', 'block', 'round']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_signals');
  await knex.schema.alterTable('board_runs', table => {
    table.dropColumn('signals');
  });
}

import type { Knex } from 'knex';

/** The pull request of a replaced run and what is left to do about it. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_runs', table => {
    table.text('pull_request').nullable();
    table.text('cleanup').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_runs', table => {
    table.dropColumn('cleanup');
    table.dropColumn('pull_request');
  });
}

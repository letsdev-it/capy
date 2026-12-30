import type { Knex } from 'knex';

/** The commit a run that only reads a repository looks at. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_runs', table => {
    table.text('source').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_runs', table => {
    table.dropColumn('source');
  });
}

import type { Knex } from 'knex';

/** The version people went back to; null for the newest one. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_workflow_places', table => {
    table.integer('current_version').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_workflow_places', table => {
    table.dropColumn('current_version');
  });
}

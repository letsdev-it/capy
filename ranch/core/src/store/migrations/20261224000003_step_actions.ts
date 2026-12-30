import type { Knex } from 'knex';

/** The request and the attempts of a step the system does itself. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_steps', table => {
    table.text('action').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_steps', table => {
    table.dropColumn('action');
  });
}

import type { Knex } from 'knex';

/** What a step gave to later blocks, and when a person let its run go on. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_steps', table => {
    table.text('variables').nullable();
    table.timestamp('allowed_at', { useTz: true }).nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_steps', table => {
    table.dropColumn('allowed_at');
    table.dropColumn('variables');
  });
}

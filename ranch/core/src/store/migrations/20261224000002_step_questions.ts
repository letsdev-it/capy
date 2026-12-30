import type { Knex } from 'knex';

/** What a person was asked at a step of a workflow. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_steps', table => {
    table.text('question').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_steps', table => {
    table.dropColumn('question');
  });
}

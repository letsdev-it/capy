import type { Knex } from 'knex';

/** Needs that came from another board, and what was said there. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('board_need_sources', table => {
    table.comment('Where a need came from');
    table.text('need_id').primary();
    table.text('source_id').notNullable().comment('Of the settings');
    table.text('provider').notNullable();
    table.text('ref').notNullable();
    table.text('key').notNullable();
    table.text('url').notNullable();
    table.text('task_id').notNullable().comment('The one that divides it');
    table.text('content').notNullable().comment('A digest of what was taken');
    table.boolean('gone').notNullable().defaultTo(false);
    table.text('moved').nullable().comment('The last stage set there');
    table.dateTime('created_at').notNullable();
    // One item is never two needs.
    table.unique(['provider', 'ref']);
  });
  await knex.schema.createTable('board_source_reports', table => {
    table.comment('Comments that are there already');
    table.text('need_id').notNullable();
    table.text('key').notNullable();
    table.dateTime('sent_at').notNullable();
    table.primary(['need_id', 'key']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_source_reports');
  await knex.schema.dropTable('board_need_sources');
}

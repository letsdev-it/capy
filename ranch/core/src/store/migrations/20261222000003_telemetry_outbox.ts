import type { Knex } from 'knex';

/** Spans waiting for the export; exported ones keep only their key. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('telemetry_outbox', table => {
    table.increments('id');
    table.text('span_key').notNullable().unique();
    table.text('payload').notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('exported_at', { useTz: true }).nullable().index();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('telemetry_outbox');
}

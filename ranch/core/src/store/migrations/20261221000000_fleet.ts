import type { Knex } from 'knex';

/**
 * The fleet: hosts with their registration and liveness, and herds with
 * the limits from the runner's report. Core is the source of truth; the
 * Backstage catalog is a projection of it.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('fleet_hosts', table => {
    table.comment('Hosts registered by their runners');
    table.text('name').primary();
    table.text('registration').notNullable(); // JSON
    table.timestamp('registered_at', { useTz: true }).notNullable();
    table.timestamp('last_heartbeat_at', { useTz: true }).nullable();
  });
  await knex.schema.createTable('fleet_herds', table => {
    table.comment('Herds of hosts; withdrawn herds are kept');
    table.text('name').primary();
    table.text('host').notNullable().index();
    table.text('tool').notNullable();
    table.text('model').nullable();
    table.text('capabilities').notNullable(); // JSON
    table.text('roles').notNullable(); // JSON
    table.integer('max_capies').notNullable();
    table.integer('max_concurrency').notNullable();
    table.timestamp('withdrawn_at', { useTz: true }).nullable();
    table.timestamp('updated_at', { useTz: true }).notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('fleet_herds');
  await knex.schema.dropTable('fleet_hosts');
}

import type { Knex } from 'knex';

/** Drops the "fleet" prefix; earlier migrations keep the names they ran with. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('fleet_herds', table => {
    table.dropIndex(['host']);
  });
  await knex.schema.renameTable('fleet_hosts', 'hosts');
  await knex.schema.renameTable('fleet_herds', 'herds');
  await knex.schema.alterTable('herds', table => {
    table.index(['host']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('herds', table => {
    table.dropIndex(['host']);
  });
  await knex.schema.renameTable('herds', 'fleet_herds');
  await knex.schema.renameTable('hosts', 'fleet_hosts');
  await knex.schema.alterTable('fleet_herds', table => {
    table.index(['host']);
  });
}

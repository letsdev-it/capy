import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  for (const name of ['fleet_hosts', 'fleet_herds']) {
    await knex.schema.alterTable(name, table => {
      table.boolean('enabled').notNullable().defaultTo(true);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const name of ['fleet_hosts', 'fleet_herds']) {
    await knex.schema.alterTable(name, table => {
      table.dropColumn('enabled');
    });
  }
}

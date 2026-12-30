import type { Knex } from 'knex';

/**
 * The description and skills of a herd, so that the catalog projection of a
 * withdrawn herd keeps what the runner reported before.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('fleet_herds', table => {
    table.text('description').nullable();
    table.text('skills').nullable(); // JSON
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('fleet_herds', table => {
    table.dropColumn('skills');
    table.dropColumn('description');
  });
}

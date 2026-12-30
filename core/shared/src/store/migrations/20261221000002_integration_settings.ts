import type { Knex } from 'knex';

const table = 'integration_settings';
/** The table of the settings before they moved into Core. Kept as history. */
const legacyTable = 'capy_integration_settings';
/** Kinds of integrations that no longer exist; their items are not copied. */
const RETIRED_KINDS = ['board'];

/**
 * Integration settings: one row holding the revision of the whole
 * graph, the items and the list of providers whose seeds were imported.
 * Databases that kept them in `capy_integration_settings` get a copy of the
 * row without the items of retired kinds. The old table is left as it was.
 */
export async function up(knex: Knex): Promise<void> {
  // Older installations created this table with the board migrations.
  if (await knex.schema.hasTable(table)) return;
  await knex.schema.createTable(table, t => {
    t.integer('id').primary();
    t.integer('revision').notNullable();
    t.text('items').notNullable();
    t.text('imported').notNullable();
  });
  if (!(await knex.schema.hasTable(legacyTable))) return;
  const old = await knex(legacyTable).where({ id: 1 }).first();
  if (!old) return;
  let items: string = old.items;
  try {
    const parsed: unknown = JSON.parse(old.items);
    if (Array.isArray(parsed)) {
      items = JSON.stringify(
        parsed.filter(
          item =>
            !(
              typeof item === 'object' &&
              item !== null &&
              RETIRED_KINDS.includes(String((item as { kind?: unknown }).kind))
            ),
        ),
      );
    }
  } catch {
    // Not JSON: copied as it is; the settings refuse to start on it.
  }
  await knex(table).insert({
    id: 1,
    revision: old.revision,
    items,
    imported: old.imported,
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable(table);
}

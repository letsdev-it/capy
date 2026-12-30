import type { Knex } from 'knex';

/** Creates the empty settings row if the database has none yet. */
export async function ensureSettingsRecord(knex: Knex): Promise<void> {
  await knex('integration_settings')
    .insert({ id: 1, revision: 0, items: '[]', imported: '[]' })
    .onConflict('id')
    .ignore();
}

/**
 * Writes the settings if they are still at `previousRevision`; returns
 * whether it did. `imported` is left as it is when not given.
 */
export async function saveSettingsRecord(
  knex: Knex,
  previousRevision: number,
  next: { revision: number; items: unknown[]; imported?: string[] },
): Promise<boolean> {
  const updated = await knex('integration_settings')
    .where({ id: 1, revision: previousRevision })
    .update({
      revision: next.revision,
      items: JSON.stringify(next.items),
      ...(next.imported ? { imported: JSON.stringify(next.imported) } : {}),
    });
  return updated > 0;
}

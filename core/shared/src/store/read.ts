import type { Knex } from 'knex';

/** The stored integration settings: the revision, items and imported seeds. */
export type SettingsRecord = {
  revision: number;
  items: unknown[];
  imported: string[];
};

export async function readSettingsRecord(
  knex: Knex | Knex.Transaction,
): Promise<SettingsRecord | undefined> {
  const row = await knex('integration_settings').where({ id: 1 }).first();
  return (
    row && {
      revision: Number(row.revision),
      items: JSON.parse(row.items),
      imported: JSON.parse(row.imported),
    }
  );
}

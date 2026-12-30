import type { Knex } from 'knex';
import * as settings from './migrations/20261221000002_integration_settings';

// Use a separate migration history so Core can start without the Ranch schema.
export async function migrateSettings(db: Knex): Promise<void> {
  await db.migrate.latest({
    tableName: 'knex_capy_core_migrations',
    migrationSource: {
      getMigrations: async () => ['20261221000002_integration_settings.js'],
      getMigrationName: (name: string) => name,
      getMigration: async () => settings,
    },
  });
}

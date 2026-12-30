import knex, { Knex } from 'knex';
import { IntegrationSettings } from './settings';
import type { IntegrationProvider, Item } from '../integrations';
import { migrateSettings as migrate } from '../store/migrate';
import * as settingsMigration from '../store/migrations/20261221000002_integration_settings';

const connect = () =>
  knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });

const connection: Item = {
  id: 'team',
  name: 'Team',
  provider: 'demo',
  kind: 'connection',
  enabled: true,
  version: 1,
  config: { credential: 'allowed' },
};
const board = {
  id: 'linear-main',
  name: 'linear-main',
  kind: 'board',
  provider: 'demo',
  enabled: true,
  version: 1,
  config: { connection: 'team', dispatch: true },
};

const demo = (): IntegrationProvider & { seed: Item[] } => ({
  descriptor: {
    id: 'demo',
    title: 'Demo',
    version: 1,
    credentials: [{ id: 'allowed', label: 'Allowed' }],
    fields: {
      connection: [
        {
          key: 'credential',
          type: 'credential',
          label: 'Credential',
          required: true,
        },
      ],
    },
  },
  seed: [{ ...connection, id: 'seeded' }],
  validate: jest.fn(),
  test: jest.fn().mockResolvedValue(undefined),
});

/** What a database left by the settings of capy-backend looks like. */
async function legacy(db: Knex, row: Record<string, unknown> | undefined) {
  await db.schema.createTable('capy_integration_settings', t => {
    t.integer('id').primary();
    t.integer('revision').notNullable();
    t.text('items').notNullable();
    t.text('imported').notNullable();
  });
  if (row) await db('capy_integration_settings').insert(row);
}

describe('integration settings migration', () => {
  let db: Knex;
  beforeEach(() => {
    db = connect();
  });
  afterEach(() => db.destroy());

  it('preserves existing settings and does not create Ranch tables', async () => {
    await settingsMigration.up(db);
    await db('integration_settings').insert({
      id: 1,
      revision: 6,
      items: JSON.stringify([connection]),
      imported: '[]',
    });
    await migrate(db);
    await migrate(db);
    const settings = new IntegrationSettings(db, [demo()]);
    await settings.init();
    expect(settings.read().items).toContainEqual(connection);
    expect(await db.schema.hasTable('board_tasks')).toBe(false);
  });

  it('copies the old settings without the items of retired kinds', async () => {
    // The state before the migration: everything else is migrated already.
    await migrate(db);
    await settingsMigration.down(db);
    await db('knex_capy_core_migrations')
      .where({ name: '20261221000002_integration_settings.js' })
      .delete();
    const items = [connection, board];
    await legacy(db, {
      id: 1,
      revision: 7,
      items: JSON.stringify(items),
      imported: JSON.stringify(['demo', 'other']),
    });

    await migrate(db);

    const row = await db('integration_settings').where({ id: 1 }).first();
    expect(row.revision).toBe(7);
    expect(JSON.parse(row.items)).toEqual([connection]);
    expect(JSON.parse(row.imported)).toEqual(['demo', 'other']);
    // The old table stays as history.
    const old = await db('capy_integration_settings').where({ id: 1 }).first();
    expect(JSON.parse(old.items)).toEqual(items);
    expect(old.revision).toBe(7);
  });

  it('does not import the seeds of providers already imported, after a restart', async () => {
    await migrate(db);
    await settingsMigration.down(db);
    await db('knex_capy_core_migrations')
      .where({ name: '20261221000002_integration_settings.js' })
      .delete();
    await legacy(db, {
      id: 1,
      revision: 3,
      items: JSON.stringify([connection, board]),
      imported: JSON.stringify(['demo']),
    });
    await migrate(db);

    const first = new IntegrationSettings(db, [demo()]);
    await first.init();
    expect(first.read().revision).toBe(3);
    expect(first.read().items).toEqual([connection]);

    // A second start: nothing is migrated or imported again.
    await migrate(db);
    const second = new IntegrationSettings(db, [demo()]);
    await second.init();
    expect(second.read().revision).toBe(3);
    expect(second.read().items).toEqual([connection]);
    const row = await db('integration_settings').where({ id: 1 }).first();
    expect(JSON.parse(row.imported)).toEqual(['demo']);
  });

  it('starts empty on a fresh database and imports the seeds once', async () => {
    await migrate(db);
    expect(await db.schema.hasTable('capy_integration_settings')).toBe(false);
    expect(await db('integration_settings')).toEqual([]);

    const first = new IntegrationSettings(db, [demo()]);
    await first.init();
    expect(first.read().items.map(i => i.id)).toEqual(['seeded']);
    expect(first.read().revision).toBe(1);

    const second = new IntegrationSettings(db, [demo()]);
    await second.init();
    expect(second.read().revision).toBe(1);
    expect(second.read().items.map(i => i.id)).toEqual(['seeded']);
  });
});

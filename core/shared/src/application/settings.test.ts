import knex, { type Knex } from 'knex';
import type { GitRuntime, IntegrationProvider, Item } from '../integrations';
import { migrateSettings } from '../store/migrate';
import { IntegrationSettings } from './settings';

async function memoryDatabase() {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await migrateSettings(db);
  return db;
}

const connection: Item = {
  id: 'team',
  name: 'Team',
  provider: 'demo',
  kind: 'connection',
  enabled: true,
  version: 1,
  config: { credential: 'allowed' },
};
const git: Item = {
  id: 'repos',
  name: 'repos',
  kind: 'git',
  provider: 'demo',
  enabled: false,
  version: 1,
  config: { connection: 'team' },
};
function demo(): IntegrationProvider {
  return {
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
        git: [
          {
            key: 'connection',
            type: 'connection',
            label: 'Connection',
            required: true,
          },
        ],
      },
    },
    seed: [connection, git],
    validate: jest.fn(),
    test: jest.fn().mockResolvedValue(undefined),
    createGit: item => ({ repositories: [item.id] } as unknown as GitRuntime),
  };
}

describe('settings lifecycle', () => {
  let db: Knex;
  beforeEach(async () => {
    db = await memoryDatabase();
  });
  afterEach(() => db.destroy());
  it('imports once, activates Git runtimes, rejects stale saves and preserves deletion', async () => {
    const provider = demo();
    const settings = new IntegrationSettings(db, [provider]);
    await settings.init();
    expect(settings.active.git).toHaveLength(0);
    const start = {
      revision: settings.read().revision,
      items: [{ ...git, enabled: true }, connection],
    };
    const saved = await settings.save(start);
    expect(settings.active.git[0].repositories).toEqual(['repos']);
    await expect(settings.save(start)).rejects.toThrow('changed');
    const restarted = new IntegrationSettings(db, [provider]);
    await restarted.init();
    expect(restarted.active.git).toHaveLength(1);
    await restarted.save({ revision: saved.revision, items: [] });
    const empty = new IntegrationSettings(db, [provider]);
    await empty.init();
    expect(empty.read().items).toEqual([]);
  });
  it('refuses arbitrary secrets, unknown references and invalid links without replacing the snapshot', async () => {
    const settings = new IntegrationSettings(db, [demo()]);
    await settings.init();
    const { revision } = settings.read();
    for (const items of [
      [git],
      [connection, connection],
      [
        { ...connection, enabled: false },
        { ...git, enabled: true },
      ],
      [{ ...connection, config: { credential: 'allowed', token: 'secret' } }],
      [
        {
          ...connection,
          config: { credential: 'allowed', url: 'https://other.invalid' },
        },
      ],
      [{ ...connection, config: { credential: 'backend.auth' } }],
      [{ ...connection, provider: 'not-installed' }],
      [{ ...connection, kind: 'board' }],
    ]) {
      await expect(settings.save({ revision, items })).rejects.toThrow();
    }
    expect(settings.read().revision).toBe(revision);
    expect(settings.read().items).toEqual([connection, git]);
  });
  it('tests activation before commit and suppresses raw provider failures', async () => {
    const p = demo();
    p.seed = [];
    const settings = new IntegrationSettings(db, [p]);
    await settings.init();
    p.test = jest.fn().mockRejectedValue(new Error('private response'));
    await expect(
      settings.save({ revision: 0, items: [connection] }),
    ).rejects.toThrow(
      /^Connection test failed\. Check credentials and provider availability\.$/,
    );
    expect(settings.read().items).toEqual([]);
    const disabled = { ...connection, enabled: false };
    await settings.save({ revision: 0, items: [disabled] });
    expect(p.test).toHaveBeenCalledTimes(1);
    p.test = jest.fn().mockResolvedValue(undefined);
    await settings.save({ revision: 1, items: [connection] });
    expect(p.test).toHaveBeenCalledTimes(1);
  });
  it('keeps records but does not run them if a provider is removed', async () => {
    const settings = new IntegrationSettings(db, [demo()]);
    await settings.init();
    const unavailable = new IntegrationSettings(db, []);
    await unavailable.init();
    expect(unavailable.read().items).toEqual([connection, git]);
    expect(unavailable.read().warnings).toHaveLength(2);
    expect(unavailable.active.git).toHaveLength(0);
  });
});

describe('settings storage', () => {
  it('rejects a retired kind of integration', async () => {
    const db = await memoryDatabase();
    try {
      const settings = new IntegrationSettings(db, [demo()]);
      await settings.init();
      await expect(
        settings.save({
          revision: settings.read().revision,
          items: [{ ...connection, id: 'board', kind: 'board' }],
        }),
      ).rejects.toThrow('Invalid integration settings');
    } finally {
      await db.destroy();
    }
  });

  it('throws the error classes of Core', async () => {
    const db = await memoryDatabase();
    try {
      const settings = new IntegrationSettings(db, [demo()]);
      await settings.init();
      await expect(
        settings.save({ revision: 99, items: [] }),
      ).rejects.toMatchObject({ name: 'ConflictError' });
      await expect(settings.save({ nope: true })).rejects.toMatchObject({
        name: 'InputError',
      });
    } finally {
      await db.destroy();
    }
  });
});

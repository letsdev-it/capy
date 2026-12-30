import knex from 'knex';
import { HostRegistration, registerHost } from '../domain';
import { migrate } from './migrate';
import * as hostsWithHerds from './migrations/20261221000000_fleet';
import * as hostsAndHerds from './migrations/20261222000002_hosts_and_herds';
import * as herdRole from './migrations/20261222000001_herd_role';
import * as herdsEnabled from './migrations/20261222000000_fleet_enabled';
import * as herdDetails from './migrations/20261221000001_fleet_herd_details';
import { readHost, readHerd, readHerds } from './read';
import { saveRegistration, saveEnabled } from './write';

const connect = () =>
  knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });

const registration: HostRegistration = {
  host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
  herds: [
    {
      name: 'workers',
      tool: 'codex',
      tags: [],
      role: 'DEV',
      maxCapies: 2,
      maxConcurrency: 1,
    },
  ],
};

const register = async (
  db: ReturnType<typeof connect>,
  report: HostRegistration = registration,
) => {
  const now = new Date();
  const result = registerHost(await readHerds(db), 'runner', report, now);
  if (!result.ok) throw new Error('registration conflict');
  await saveRegistration(db, 'runner', report, result.herds, now);
};

describe('dispatch switches of hosts and herds', () => {
  it('enables existing hosts and herds when upgrading the database', async () => {
    const db = connect();
    try {
      await hostsWithHerds.up(db);
      await herdDetails.up(db);
      const { role, ...old } = registration.herds[0];
      const herd = { ...old, roles: [role] };
      await db('fleet_hosts').insert({
        name: 'runner',
        registered_at: new Date(),
        registration: JSON.stringify({ ...registration, herds: [herd] }),
      });
      await db('fleet_herds').insert({
        name: old.name,
        host: 'runner',
        tool: old.tool,
        capabilities: '[]',
        roles: JSON.stringify([role]),
        max_capies: 2,
        max_concurrency: 1,
        updated_at: new Date(),
      });
      await herdsEnabled.up(db);
      await herdRole.up(db);
      await hostsAndHerds.up(db);
      expect((await readHost(db, 'runner'))?.enabled).toBe(true);
      expect((await readHost(db, 'runner'))?.registration).toEqual(
        registration,
      );
      expect(await readHerd(db, 'workers')).toMatchObject({
        role,
        enabled: true,
      });
    } finally {
      await db.destroy();
    }
  });

  it('defaults to enabled and preserves switches across re-registration and withdrawal', async () => {
    const db = connect();
    try {
      await migrate(db);
      await register(db);
      expect((await readHost(db, 'runner'))?.enabled).toBe(true);
      expect((await readHerd(db, 'workers'))?.enabled).toBe(true);
      expect(await saveEnabled(db, 'host', 'runner', false)).toBe(true);
      expect(await saveEnabled(db, 'herd', 'workers', false)).toBe(true);
      expect(await saveEnabled(db, 'host', 'unknown', false)).toBe(false);
      expect(await saveEnabled(db, 'herd', 'unknown', false)).toBe(false);

      await register(db, { ...registration, herds: [] });
      expect((await readHerd(db, 'workers'))?.withdrawnAt).not.toBeNull();
      expect((await readHerd(db, 'workers'))?.enabled).toBe(false);
      await register(db);
      expect((await readHost(db, 'runner'))?.enabled).toBe(false);
      expect((await readHerd(db, 'workers'))?.enabled).toBe(false);
      expect((await readHerd(db, 'workers'))?.withdrawnAt).toBeNull();

      expect(await saveEnabled(db, 'host', 'runner', true)).toBe(true);
      expect(await saveEnabled(db, 'herd', 'workers', true)).toBe(true);
      expect((await readHost(db, 'runner'))?.enabled).toBe(true);
      expect((await readHerd(db, 'workers'))?.enabled).toBe(true);
    } finally {
      await db.destroy();
    }
  });
});

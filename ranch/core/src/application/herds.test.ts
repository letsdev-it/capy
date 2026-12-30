import type { Knex } from 'knex';
import { memoryDatabase, registration } from '../testUtils';
import { ForemanInbox } from './foremanInbox';
import { Herds } from './herds';

jest.setTimeout(60_000);

describe('Herds', () => {
  let db: Knex;
  let herds: Herds;
  const now = new Date('2026-12-21T10:00:00Z');
  beforeEach(async () => {
    db = await memoryDatabase();
    herds = new Herds(db, new ForemanInbox(db));
  });
  afterEach(() => db.destroy());

  it('stores a registration and returns the snapshot for the catalog', async () => {
    const result = await herds.register(
      'h1',
      registration([{ name: 'a' }, { name: 'b', role: 'reviewer' }]),
      now,
    );
    expect(result).toMatchObject({
      ok: true,
      snapshot: {
        host: { name: 'h1', registeredAt: now, lastHeartbeatAt: null },
        herds: [
          { name: 'a', host: 'h1', role: 'developer', withdrawnAt: null },
          { name: 'b', role: 'reviewer', maxCapies: 4, maxConcurrency: 2 },
        ],
      },
    });
    expect((await herds.host('h1'))?.registration.host.os).toBe('linux');
    expect((await herds.herd('b'))?.model).toBe('m');
    expect((await herds.ofHost('h1')).map(h => h.name)).toEqual(['a', 'b']);
  });

  it('refuses a herd of another host and stores nothing', async () => {
    await herds.register('h1', registration([{ name: 'a' }]), now);
    const result = await herds.register(
      'h2',
      registration([{ name: 'c' }, { name: 'a' }]),
      now,
    );
    expect(result).toEqual({
      ok: false,
      conflicts: [{ herd: 'a', host: 'h1' }],
    });
    expect(await herds.host('h2')).toBeUndefined();
    expect(await herds.herd('c')).toBeUndefined();
  });

  it('withdraws missing herds, keeps them and activates them again', async () => {
    await herds.register(
      'h1',
      registration([{ name: 'a' }, { name: 'b' }]),
      now,
    );
    const later = new Date(now.getTime() + 60_000);
    const result = await herds.register(
      'h1',
      registration([{ name: 'a' }]),
      later,
    );
    expect(result.ok && result.snapshot.herds).toMatchObject([
      { name: 'a', withdrawnAt: null },
      { name: 'b', withdrawnAt: later },
    ]);
    // Persisted: a restart (new service on the same database) sees it.
    const again = new Herds(db, new ForemanInbox(db));
    expect((await again.herd('b'))?.withdrawnAt).toEqual(later);
    await herds.register(
      'h1',
      registration([{ name: 'a' }, { name: 'b' }]),
      new Date(later.getTime() + 1),
    );
    expect((await herds.herd('b'))?.withdrawnAt).toBeNull();
  });

  it('records heartbeats, keeps them over re-registration and lists offline hosts', async () => {
    await herds.register('h1', registration([{ name: 'a' }]), now);
    await herds.register('h2', registration([{ name: 'b' }]), now);
    await herds.register('h3', registration([{ name: 'c' }]), now);
    await herds.recordHeartbeat('h1', new Date(now.getTime() - 60_000));
    await herds.recordHeartbeat('h2', new Date(now.getTime() - 1_000));
    await herds.recordHeartbeat('unknown', now);
    expect((await herds.host('h1'))?.lastHeartbeatAt).toEqual(
      new Date(now.getTime() - 60_000),
    );
    // h3 never reported: not offline, just not seen yet.
    expect(await herds.offlineHosts(30_000, now)).toEqual(['h1']);
    await herds.register('h1', registration([{ name: 'a' }]), now);
    expect(await herds.offlineHosts(30_000, now)).toEqual(['h1']);
    await herds.recordHeartbeat('h1', now);
    expect(await herds.offlineHosts(30_000, now)).toEqual([]);
  });

  it('serializes concurrent registrations through the inbox queue', async () => {
    const results = await Promise.all([
      herds.register('h1', registration([{ name: 'a' }]), now),
      herds.register('h2', registration([{ name: 'a' }]), now),
    ]);
    expect(results.map(r => r.ok)).toEqual([true, false]);
  });
});

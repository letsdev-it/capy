import {
  assignableRole,
  herdProfile,
  Herd,
  HostRegistration,
  isHostOnline,
  registerHost,
} from './herds';

const reg = (...names: string[]): HostRegistration => ({
  host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
  herds: names.map(name => ({
    name,
    tool: 'opencode',
    tags: ['node'],
    role: 'developer',
    maxCapies: 2,
    maxConcurrency: 1,
  })),
});

const herd = (name: string, host: string, withdrawnAt: Date | null = null) =>
  ({
    name,
    host,
    enabled: true,
    tool: 'opencode',
    model: null,
    tags: [],
    role: 'developer',
    maxCapies: 2,
    maxConcurrency: 1,
    withdrawnAt,
  } satisfies Herd);

const now = new Date('2026-12-21T10:00:00Z');

describe('registerHost', () => {
  it('creates herds of a new host', () => {
    const result = registerHost([], 'h1', reg('a', 'b'), now);
    expect(result).toEqual({
      ok: true,
      herds: [
        expect.objectContaining({
          name: 'a',
          host: 'h1',
          model: null,
          tags: ['node'],
          maxCapies: 2,
          withdrawnAt: null,
        }),
        expect.objectContaining({ name: 'b', host: 'h1' }),
      ],
    });
  });

  it('refuses a herd name that belongs to another host', () => {
    const result = registerHost(
      [herd('a', 'h2'), herd('c', 'h2')],
      'h1',
      reg('a', 'b'),
      now,
    );
    expect(result).toEqual({
      ok: false,
      conflicts: [{ herd: 'a', host: 'h2' }],
    });
  });

  it('marks herds missing from the registration as withdrawn', () => {
    const earlier = new Date('2026-12-01T00:00:00Z');
    const result = registerHost(
      [
        herd('a', 'h1'),
        herd('gone', 'h1'),
        herd('old', 'h1', earlier),
        herd('other', 'h2'),
      ],
      'h1',
      reg('a'),
      now,
    );
    expect(result.ok && result.herds).toEqual([
      expect.objectContaining({ name: 'a', withdrawnAt: null }),
      expect.objectContaining({ name: 'gone', withdrawnAt: now }),
      // An earlier withdrawal time is kept.
      expect.objectContaining({ name: 'old', withdrawnAt: earlier }),
    ]);
  });

  it('activates a withdrawn herd that is reported again', () => {
    const result = registerHost(
      [herd('a', 'h1', new Date('2026-12-01T00:00:00Z'))],
      'h1',
      reg('a'),
      now,
    );
    expect(result.ok && result.herds[0].withdrawnAt).toBeNull();
  });
});

describe('liveness and roles', () => {
  const timeout = 30_000;
  it('is online only after a recent heartbeat', () => {
    const at = (ms: number) => ({
      lastHeartbeatAt: new Date(now.getTime() - ms),
    });
    expect(isHostOnline({ lastHeartbeatAt: null }, timeout, now)).toBe(false);
    expect(isHostOnline(at(1_000), timeout, now)).toBe(true);
    expect(isHostOnline(at(timeout), timeout, now)).toBe(true);
    expect(isHostOnline(at(timeout + 1), timeout, now)).toBe(false);
  });

  it('gives no assignable roles to a withdrawn herd', () => {
    expect(assignableRole(herd('a', 'h'))).toBe('developer');
    expect(assignableRole(herd('a', 'h', now))).toBeNull();
  });
});

it('resolves current host facts and manual tags without modifying any herd', () => {
  const host = {
    name: 'box',
    enabled: true,
    registration: reg('a', 'b'),
    registeredAt: now,
    lastHeartbeatAt: null,
  };
  host.registration.host.tags = ['local', 'trusted'];
  host.registration.host.capabilities = ['linux', 'docker'];
  const a = { ...herd('a', 'box'), tags: ['trusted', 'junior-dev'] };
  const b = herd('b', 'box');
  expect(herdProfile(a, host)).toEqual({
    ownTags: ['trusted', 'junior-dev'],
    inheritedTags: ['local', 'trusted'],
    tags: ['local', 'trusted', 'junior-dev'],
    capabilities: ['linux', 'docker'],
  });
  expect(herdProfile(b, host).tags).toEqual(['local', 'trusted']);
  host.registration.host.tags = ['office'];
  expect(herdProfile(a, host).tags).toEqual([
    'office',
    'trusted',
    'junior-dev',
  ]);
  expect(herdProfile(b, host).tags).toEqual(['office']);
  expect(herdProfile(herd('other', 'elsewhere'), host).tags).toEqual([]);
  expect(a.tags).toEqual(['trusted', 'junior-dev']);
});

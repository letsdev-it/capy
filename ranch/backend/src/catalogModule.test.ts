import { mockServices } from '@backstage/backend-test-utils';
import {
  HostSnapshot,
  Herd,
  HostRegistration,
  registerHost,
} from '@letsdev-it/capy-ranch-core';
import { CapyEntityProvider } from './catalogModule';
import { WITHDRAWN_ANNOTATION } from './capyModel';

const herd = (name: string, maxCapies = 2) => ({
  name,
  tool: 'claude',
  tags: [],
  role: 'developer',
  maxCapies,
  maxConcurrency: 1,
});

const registration = (...herds: ReturnType<typeof herd>[]) =>
  ({
    host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
    herds,
  } as HostRegistration);

/** What Core hands over after a registration. */
function register(
  host: string,
  reg: HostRegistration,
  current: Herd[] = [],
  now = new Date('2026-12-21T10:00:00Z'),
): HostSnapshot {
  const result = registerHost(current, host, reg, now);
  if (!result.ok) throw new Error('conflict');
  return {
    host: {
      name: host,
      enabled: true,
      registration: reg,
      registeredAt: now,
      lastHeartbeatAt: null,
    },
    herds: result.herds,
  };
}

function setup() {
  const provider = new CapyEntityProvider(mockServices.logger.mock());
  const connection = { applyMutation: jest.fn(), refresh: jest.fn() };
  return { provider, connection };
}

const names = (mutation: any) =>
  mutation.added.map((a: any) => `${a.entity.kind}:${a.entity.metadata.name}`);

describe('CapyEntityProvider', () => {
  it('publishes the host and its herds as one delta without removals', async () => {
    const { provider, connection } = setup();
    await provider.connect(connection);
    await provider.register(
      'box',
      register('box', registration(herd('box-a'), herd('box-b'))),
    );

    const [mutation] = connection.applyMutation.mock.calls[0];
    expect(mutation.type).toBe('delta');
    expect(mutation.removed).toEqual([]);
    expect(names(mutation)).toEqual([
      'AgentHost:box',
      'AgentHerd:box-a',
      'AgentHerd:box-b',
    ]);
    expect(mutation.added[1].locationKey).toBe('capy-runner:box');
  });

  it('keeps an omitted herd, marked withdrawn, with what it reported', async () => {
    const { provider, connection } = setup();
    await provider.connect(connection);
    const detailed = {
      ...herd('box-gone'),
      description: 'was here',
      model: 'm',
      skills: ['review'],
    };
    const first = register('box', registration(herd('box-a'), detailed));
    const later = new Date('2026-12-21T11:00:00Z');
    const second = register(
      'box',
      registration(herd('box-a', 4)),
      first.herds,
      later,
    );
    await provider.register('box', second);

    const [mutation] = connection.applyMutation.mock.calls[0];
    expect(names(mutation)).toEqual([
      'AgentHost:box',
      'AgentHerd:box-a',
      'AgentHerd:box-gone',
    ]);
    expect(mutation.added[1].entity.spec.maxCapies).toBe(4);
    expect(mutation.added[2].entity).toEqual({
      apiVersion: 'fabric.io/v1alpha1',
      kind: 'AgentHerd',
      metadata: {
        name: 'box-gone',
        namespace: 'default',
        description: 'was here',
        annotations: {
          'backstage.io/managed-by-location': 'capy-runner:box',
          'backstage.io/managed-by-origin-location': 'capy-runner:box',
          [WITHDRAWN_ANNOTATION]: later.toISOString(),
        },
      },
      spec: {
        host: 'box',
        tool: 'claude',
        model: 'm',
        capabilities: [],
        tags: [],
        ownTags: [],
        inheritedTags: [],
        role: 'developer',
        skills: ['review'],
        maxCapies: 2,
        maxConcurrency: 1,
      },
    });
  });

  it('keeps the withdrawal time of an earlier registration', async () => {
    const { provider, connection } = setup();
    await provider.connect(connection);
    const first = register('box', registration(herd('a'), herd('b')));
    const t1 = new Date('2026-12-21T11:00:00Z');
    const second = register('box', registration(herd('a')), first.herds, t1);
    const third = register(
      'box',
      registration(herd('a')),
      second.herds,
      new Date('2026-12-21T12:00:00Z'),
    );
    await provider.register('box', third);
    const [mutation] = connection.applyMutation.mock.calls[0];
    expect(
      mutation.added[2].entity.metadata.annotations[WITHDRAWN_ANNOTATION],
    ).toBe(t1.toISOString());
  });

  it('publishes the host with its description and the herd as the registration gave it', async () => {
    const { provider, connection } = setup();
    await provider.connect(connection);
    const reg = {
      host: {
        type: 'workstation',
        os: 'macos',
        gui: true,
        capabilities: ['x'],
        tags: ['trusted'],
        description: 'laptop',
      },
      herds: [{ ...herd('box-a'), description: 'main' }],
    } as HostRegistration;
    await provider.register('box', register('box', reg));
    const [mutation] = connection.applyMutation.mock.calls[0];
    expect(mutation.added[0].entity).toEqual({
      apiVersion: 'fabric.io/v1alpha1',
      kind: 'AgentHost',
      metadata: {
        name: 'box',
        namespace: 'default',
        description: 'laptop',
        annotations: {
          'backstage.io/managed-by-location': 'capy-runner:box',
          'backstage.io/managed-by-origin-location': 'capy-runner:box',
        },
      },
      spec: {
        type: 'workstation',
        os: 'macos',
        gui: true,
        capabilities: ['x'],
        tags: ['trusted'],
      },
    });
    expect(mutation.added[1].entity.spec).toMatchObject({
      capabilities: ['x'],
      tags: ['trusted'],
      ownTags: [],
      inheritedTags: ['trusted'],
    });
    expect(mutation.added[1].entity.metadata.description).toBe('main');
    expect(mutation.added[1].entity.metadata.annotations).not.toHaveProperty(
      WITHDRAWN_ANNOTATION,
    );
  });

  it('refuses to publish before the catalog is connected', async () => {
    const { provider } = setup();
    await expect(
      provider.register('box', register('box', registration(herd('a')))),
    ).rejects.toThrow(/not connected/);
  });
});

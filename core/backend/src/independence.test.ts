import {
  mockServices,
  startTestBackend,
  TestDatabases,
} from '@backstage/backend-test-utils';
import {
  createBackendModule,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import {
  capyIntegrationsExtensionPoint,
  type IntegrationProvider,
  type Item,
} from '@letsdev-it/capy-node';
import request from 'supertest';
import { WebSocket } from 'ws';
import { capyPlugin } from './plugin';
import { capyRegistryServiceRef } from '@letsdev-it/capy-ranch-backend';

jest.setTimeout(60_000);

const asService = { Authorization: 'Bearer mock-service-token' };

/** Tables of the new flow that keep the old prefix. */
const ALLOWED = ['capy_enrollment_tokens', 'capy_host_credentials'];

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
  enabled: true,
  version: 1,
  config: { connection: 'team' },
};
const provider: IntegrationProvider = {
  descriptor: {
    id: 'demo',
    title: 'Demo',
    version: 1,
    credentials: [{ id: 'allowed', label: 'Allowed' }],
    fields: {
      connection: [
        { key: 'credential', type: 'credential', label: 'C', required: true },
      ],
      git: [
        { key: 'connection', type: 'connection', label: 'C', required: true },
      ],
    },
  },
  seed: [connection, git],
  validate: () => {},
  test: async () => {},
  createGit: () =>
    ({
      repositories: ['acme/api'],
      apps: {
        token: async () => {
          throw new Error('not needed');
        },
        reviewerBotLogin: async () => undefined,
      },
      reader: {
        check: async () => ({ state: 'missing', checkedAt: '' }),
        approvedReview: async () => undefined,
      },
    } as any),
};
const demoIntegration = createBackendModule({
  pluginId: 'capy',
  moduleId: 'demo-integration',
  register(env) {
    env.registerInit({
      deps: { integrations: capyIntegrationsExtensionPoint },
      async init({ integrations }) {
        integrations.register(provider);
      },
    });
  },
});

const registration = {
  host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
  herds: [
    {
      name: 'up-claude',
      tool: 'claude',
      capabilities: [],
      role: 'developer',
      maxCapies: 2,
      maxConcurrency: 2,
    },
  ],
};

/** Tables with the old prefix that statements use, enrollment excluded. */
function oldTables(statements: string[]) {
  // Tables in the position of a table name; `capy_id` is a column.
  const table = /\b(?:from|into|update|join|table)\s+[`"']?(capy_[a-z_]+)/g;
  const touched = new Set(
    statements.flatMap(sql =>
      [...sql.toLowerCase().matchAll(table)].map(m => m[1]),
    ),
  );
  for (const name of ALLOWED) touched.delete(name);
  return [...touched];
}

describe('independence of the old tables', () => {
  it('notices a statement on an old table', () => {
    expect(
      oldTables([
        'select * from `capy_tasks` where `id` = ?',
        'select `capy_id` from `board_capies`',
        'insert into `capy_host_credentials` (`host`) values (?)',
      ]),
    ).toEqual(['capy_tasks']);
  });

  const databases = TestDatabases.create({ ids: ['SQLITE_3'] });

  it('runs the board flow and the settings without touching a capy_ table but enrollment', async () => {
    const knex = await databases.init('SQLITE_3');
    const { server } = await startTestBackend({
      features: [
        capyPlugin,
        demoIntegration,
        catalogServiceMock.factory({ entities: [] }),
        mockServices.database.factory({ knex }),
        createServiceFactory({
          service: capyRegistryServiceRef,
          deps: {},
          factory: () => ({
            attach: jest.fn(),
            register: jest.fn().mockResolvedValue(undefined),
          }),
        }),
      ],
    });

    // Listening starts after the migrations: the one-time copy of the old
    // settings is the only thing allowed to read the old tables.
    const statements: string[] = [];
    knex.on('query', (query: { sql: string }) => statements.push(query.sql));

    const api = request(server);
    const ws = new WebSocket(
      `ws://localhost:${server.port()}/api/capy/runner?host=up`,
      { headers: asService },
    );
    try {
      // Register the host, then connect the runner.
      await api
        .put('/api/capy/hosts/up/registration')
        .set(asService)
        .send(registration)
        .expect(202);
      const desired: any[] = [];
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      const replies: any[] = [];
      ws.on('message', data => {
        const msg = JSON.parse(String(data));
        if (msg.type === 'desired') desired.push(msg);
        if (msg.type === 'session.reply') {
          replies.push(msg);
          ws.send(
            JSON.stringify({
              type: 'session.reply.result',
              requestId: msg.requestId,
              ok: true,
            }),
          );
        }
      });
      const heartbeat = (capies: object[]) =>
        ws.send(
          JSON.stringify({
            type: 'heartbeat',
            herds: [{ name: 'up-claude', boardSlots: 1, capies }],
          }),
        );
      const waitFor = async <T>(find: () => T | undefined): Promise<T> => {
        for (let i = 0; i < 300; i++) {
          const found = find();
          if (found) return found;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error('Timed out');
      };
      const provisioned = () =>
        desired
          .flatMap(d => d.herds.flatMap((h: any) => h.capies))
          .find((c: any) => c.board && c.status !== 'retired');

      heartbeat([]);
      await waitFor(() => desired.length || undefined);

      // A goal with a task; the runner offers a slot and gets the task.
      const created = await api
        .post('/api/capy/board/goals')
        .send({
          title: 'Goal',
          tasks: [{ key: 'a', title: 'Task A', repo: 'acme/api' }],
        })
        .expect(201);
      let capy: any;
      for (let i = 0; i < 100 && !capy; i++) {
        heartbeat([]);
        capy = await waitFor(() => provisioned()).catch(() => undefined);
      }
      expect(capy).toMatchObject({
        taskId: created.body.taskIds.a,
        board: true,
      });

      // The runner accepts, works and reports the result.
      const report = (status: string, state: string) =>
        heartbeat([
          {
            name: capy.name,
            board: true,
            accepted: true,
            capyId: capy.capyId,
            taskId: capy.taskId,
            assignmentId: capy.assignmentId,
            status,
            execution: { id: capy.executionId, state },
          },
        ]);
      report('busy', 'running');
      await new Promise(resolve => setTimeout(resolve, 100));
      const permission = {
        kind: 'permission',
        id: 'req-1',
        action: 'read',
        resources: ['docs'],
      };
      const ask = () =>
        heartbeat([
          {
            ...capy,
            status: 'waiting-for-human',
            waitingFor: 'permission',
            pending: [permission],
            execution: { id: capy.executionId, state: 'running' },
          },
        ]);
      const url = `/api/capy/escalations?taskId=${capy.taskId}`;
      const askAndWait = async () => {
        const before = desired.length;
        ask();
        await waitFor(() => desired.length > before || undefined);
      };
      await askAndWait();
      await askAndWait();
      const escalations = (await api.get(url).expect(200)).body.escalations;
      expect(escalations).toHaveLength(1);
      expect(escalations[0]).toMatchObject({
        status: 'assigned',
        category: 'permission',
        target: 'human',
        request: permission,
      });
      expect((await api.get('/api/capy/board')).body.tasks[0]).toMatchObject({
        status: 'needs_human',
        statusReason: 'permission',
      });
      const path = `/api/capy/escalations/${escalations[0].id}/answer`;
      const answer = {
        kind: 'permission',
        decision: 'once',
        id: permission.id,
      };
      await api
        .post(path)
        .send({ ...answer, decision: 'always' })
        .expect(400);
      await api
        .post(path)
        .send({ ...answer, id: 'wrong' })
        .expect(400);
      await api.post(path).send(answer).expect(202);
      await api.post(path).send(answer).expect(409);
      await waitFor(() => replies[0]);
      expect(replies[0]).toMatchObject({
        executionId: capy.executionId,
        capy: capy.capyId,
        reply: answer,
      });
      for (let i = 0; i < 60; i++) {
        const [item] = (await api.get(url)).body.escalations;
        if (item.status === 'resolved') break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect((await api.get(url)).body.escalations[0].status).toBe('resolved');
      expect(replies).toHaveLength(1);
      report('idle', 'succeeded');
      await new Promise(resolve => setTimeout(resolve, 100));

      // What the UI reads.
      const board = await api.get('/api/capy/board').expect(200);
      expect(board.body.capies).toHaveLength(1);
      const herds = await api.get('/api/capy/herds').expect(200);
      expect(herds.body.hosts.map((h: any) => h.name)).toEqual(['up']);
      expect(herds.body.herds[0]).toMatchObject({ name: 'up-claude' });
      const capies = await api.get('/api/capy/capies').expect(200);
      expect(capies.body.capies).toHaveLength(1);
      await api.get('/api/capy/overview').expect(200);

      // Settings.
      const settings = await api.get('/api/capy/settings').expect(200);
      expect(settings.body.items.map((i: Item) => i.id)).toEqual([
        'team',
        'repos',
      ]);
      await api
        .put('/api/capy/settings')
        .send({ revision: settings.body.revision, items: settings.body.items })
        .expect(200);
    } finally {
      ws.terminate();
    }

    expect(statements.some(sql => sql.includes('board_tasks'))).toBe(true);
    expect(statements.some(sql => sql.includes('integration_settings'))).toBe(
      true,
    );
    expect(oldTables(statements)).toEqual([]);
  });
});

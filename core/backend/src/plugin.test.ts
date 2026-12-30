import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { createServiceFactory } from '@backstage/backend-plugin-api';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import request from 'supertest';
import { WebSocket } from 'ws';
import { capyPlugin } from './plugin';
import { capyRegistryServiceRef } from '@letsdev-it/capy-ranch-backend';

// Runners write as services; the UI reads as a user (the test default).
const asService = { Authorization: 'Bearer mock-service-token' };

const entity = (
  kind: string,
  name: string,
  spec: object,
  annotations = {},
) => ({
  apiVersion: 'fabric.io/v1alpha1',
  kind,
  metadata: { name, namespace: 'default', annotations },
  spec,
});

const entities = [
  entity('AgentHost', 'up', { type: 'server' }),
  entity('AgentHost', 'down', { type: 'server' }),
  entity('AgentHerd', 'up-claude', {
    host: 'up',
    role: 'developer',
    maxCapies: 2,
    maxConcurrency: 2,
  }),
  entity('AgentHerd', 'down-codex', { host: 'down', role: 'developer' }),
  entity(
    'AgentHerd',
    'up-old',
    { host: 'up', role: 'developer' },
    { 'fabric.io/withdrawn-at': '2026-12-01T00:00:00.000Z' },
  ),
];

const validRegistration = {
  host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
  herds: [
    {
      name: 'up-claude',
      tool: 'claude',
      capabilities: [],
      role: 'developer',
      maxCapies: 2,
      maxConcurrency: 1,
      apiKey: 'must-not-be-published',
    },
  ],
};

describe('capy plugin', () => {
  async function start(heartbeatTimeoutSeconds = 60) {
    const register = jest.fn().mockResolvedValue(undefined);
    const { server } = await startTestBackend({
      features: [
        capyPlugin,
        catalogServiceMock.factory({ entities }),
        mockServices.rootConfig.factory({
          data: {
            capy: { heartbeatTimeoutSeconds },
          },
        }),
        createServiceFactory({
          service: capyRegistryServiceRef,
          deps: {},
          factory: () => ({ attach: jest.fn(), register }),
        }),
      ],
    });
    return { server, register };
  }

  it('shares Goals between Backstage actions and the board API', async () => {
    const { server } = await start();
    const api = request(server);
    const actions = '/api/capy/.backstage/actions/v2/actions';
    const invoke = (name: string, input: object) =>
      api.post(`${actions}/capy:${name}/invoke`).send({ input });
    const input = {
      title: 'Review the shop',
      requestId: 'shop/review',
      planning: { workflow: 'plan_without_code' },
    };
    await invoke('create-goal', input).set(asService).expect(403);
    const {
      body: { output },
    } = await invoke('create-goal', input).expect(200);
    expect(output.goalId).toBeTruthy();
    await api.post('/api/capy/board/goals').send(input).expect(200, output);
    await invoke('get-goal', { goalId: output.goalId })
      .expect(200)
      .expect(({ body }) => {
        expect(body.output).toMatchObject({
          id: output.goalId,
          title: input.title,
        });
      });
    await invoke('get-goal', { goalId: output.goalId })
      .set(asService)
      .expect(403);
    await invoke('get-goal', { goalId: 'missing' }).expect(404);
  });

  it('protects integration settings and handles optimistic updates', async () => {
    const { server } = await start();
    const api = request(server);
    const base = '/api/capy/settings';
    await api.get(base).set(asService).expect(403);
    await api
      .put(base)
      .set(asService)
      .send({ revision: 0, items: [] })
      .expect(403);
    await api.post(`${base}/test`).set(asService).send({}).expect(403);
    const { body } = await api.get(base).expect(200);
    expect(body.items).toEqual([]);
    const update = { revision: body.revision, items: [] };
    await api.put(base).send(update).expect(200);
    await api.put(base).send(update).expect(409);
    await api.post(`${base}/test`).send({}).expect(400);
  });

  it('enrolls once, binds registration and WebSocket to a host and disconnects on revoke', async () => {
    const { server, register } = await start();
    const api = request(server);
    const base = '/api/capy/enrollment';
    await api.post(`${base}/tokens`).set(asService).expect(403);
    const {
      body: { token },
    } = await api.post(`${base}/tokens`).expect(201);
    const {
      body: { credential },
    } = await api
      .post(`${base}/exchange`)
      .send({ token, host: 'up' })
      .expect(201);
    await api
      .post(`${base}/exchange`)
      .send({ token, host: 'down' })
      .expect(401);
    const headers = { Authorization: `Bearer ${credential}` };
    const registerAt = (host: string) =>
      api
        .put(`${base}/hosts/${host}/registration`)
        .set(headers)
        .send(validRegistration);
    const checksAt = (host: string) =>
      api.get(`${base}/hosts/${host}/capability-checks`).set(headers);
    await checksAt('down').expect(401);
    const checks = await checksAt('up').expect(200);
    expect(checks.body.checks).toContainEqual({ name: 'git', command: 'git' });
    expect(checks.headers['cache-control']).toBe('no-store');
    await api.get('/api/capy/hosts/up/capability-checks').set(asService).expect(403);
    await registerAt('down').expect(401);
    await registerAt('up').expect(202);
    expect(register).toHaveBeenCalledTimes(1);
    await api
      .put('/api/capy/hosts/up/registration')
      .set(asService)
      .send(validRegistration)
      .expect(403);
    const ws = new WebSocket(
      `ws://localhost:${server.port()}${base}/runner?host=up`,
      { headers },
    );
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    try {
      const closed = new Promise<number>(resolve => ws.once('close', resolve));
      await api.delete(`${base}/hosts/up`).expect(204);
      expect(await closed).toBe(4003);
      await registerAt('up').expect(401);
      await api
        .get(`${base}/hosts`)
        .expect(200, { hosts: [{ host: 'up', revoked: true }] });
    } finally {
      ws.terminate();
    }
  });

  it('refuses a WebSocket from a host that never registered', async () => {
    const { server } = await start();
    const ws = new WebSocket(
      `ws://localhost:${server.port()}/api/capy/runner?host=up`,
      { headers: asService },
    );
    const error = await new Promise<Error>(resolve =>
      ws.once('error', resolve),
    );
    expect(error.message).toContain('404');
  });

  it('answers 409 when a herd name belongs to another host, and publishes nothing', async () => {
    const { server, register } = await start();
    const api = request(server);
    const checks = await api.get('/api/capy/hosts/up/capability-checks').set(asService).expect(200);
    expect(checks.body.checks).toContainEqual({ name: 'git', command: 'git' });
    await api
      .put('/api/capy/hosts/up/registration')
      .set(asService)
      .send(validRegistration)
      .expect(202);
    const res = await api
      .put('/api/capy/hosts/down/registration')
      .set(asService)
      .send(validRegistration)
      .expect(409);
    expect(res.body.error.message).toBe(
      'Herd names already registered by another host: up-claude (up)',
    );
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('serves the board API on the capy router from the herds of Core', async () => {
    const { server } = await start();
    const api = request(server);
    const board = await api.get('/api/capy/board').expect(200);
    expect(board.body).toMatchObject({ goals: [], tasks: [] });
    await api.get('/api/capy/board').set(asService).expect(200);
    const body = {
      title: 'Goal',
      tasks: [{ key: 'a', title: 'A', repo: 'acme/api' }],
    };
    // No herd yet and no Git integration: both reasons come back.
    const refused = await api
      .post('/api/capy/board/goals')
      .send(body)
      .expect(400);
    const reasons = JSON.stringify(refused.body.rejections);
    expect(reasons).toContain('no enabled Git integration');
    expect(reasons).toContain('no herd with the developer role');
    await api
      .post('/api/capy/board/goals')
      .set(asService)
      .send(body)
      .expect(403);
    await api
      .put('/api/capy/hosts/up/registration')
      .set(asService)
      .send(validRegistration)
      .expect(202);
    const again = await api
      .post('/api/capy/board/goals')
      .send(body)
      .expect(400);
    expect(JSON.stringify(again.body.rejections)).not.toContain(
      'no herd with the developer role',
    );
  });

  it('passes a valid registration without unpublished fields', async () => {
    const { server, register } = await start();
    await request(server)
      .put('/api/capy/hosts/new-host/registration')
      .set(asService)
      .send(validRegistration)
      .expect(202);
    expect(register).toHaveBeenCalledTimes(1);
    const [host, snapshot] = register.mock.calls[0];
    expect(host).toBe('new-host');
    expect(JSON.stringify(snapshot)).not.toContain('must-not-be-published');
    expect(snapshot.herds).toMatchObject([
      { name: 'up-claude', host: 'new-host', withdrawnAt: null },
    ]);
  });

  it('rejects invalid registrations and keeps the last valid one', async () => {
    const { server, register } = await start();
    await request(server)
      .put('/api/capy/hosts/up/registration')
      .set(asService)
      .send({
        ...validRegistration,
        herds: [{ ...validRegistration.herds[0], maxConcurrency: 5 }],
      })
      .expect(400);
    await request(server)
      .put('/api/capy/hosts/up/registration')
      .send(validRegistration)
      .expect(403);
    expect(register).not.toHaveBeenCalled();
  });

  const anna = {
    name: 'anna',
    taskId: 'RET-9',
    assignmentId: 'asg-9',
    status: 'waiting-for-human',
    execution: { id: 'exec-1', state: 'running' },
  };

  /**
   * A fake runner for host `up`. `report` sends a heartbeat and waits for the
   * desired state the centrala answers with; `desired` is the latest one.
   */
  async function connectRunner(
    server: { port(): number },
    answer: (msg: any) => object = () => ({}),
    initial: object[] = [anna],
  ) {
    // The runner registers before it connects: Core knows the host.
    await request(server)
      .put('/api/capy/hosts/up/registration')
      .set(asService)
      .send({
        host: validRegistration.host,
        herds: [
          {
            ...validRegistration.herds[0],
            maxConcurrency: 2,
          },
        ],
      })
      .expect(202);
    const ws = new WebSocket(
      `ws://localhost:${server.port()}/api/capy/runner?host=up`,
      { headers: asService },
    );
    const asked: any[] = [];
    const desired: any[] = [];
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.on('message', data => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'desired') desired.push(msg);
      if (!String(msg.type).startsWith('session.')) return;
      asked.push(msg);
      ws.send(JSON.stringify({ requestId: msg.requestId, ...answer(msg) }));
    });
    const latest = (herd = 'up-claude') =>
      desired.length
        ? desired[desired.length - 1].herds.find((h: any) => h.name === herd)
            ?.capies ?? []
        : undefined;
    /** Waits until the latest desired state of the herd satisfies `check`. */
    const until = async (check: (capies: any[]) => boolean): Promise<any[]> => {
      for (let i = 0; i < 200; i++) {
        const capies = latest();
        if (capies && check(capies)) return capies;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(
        `Desired state never matched: ${JSON.stringify(latest())}`,
      );
    };
    const report = async (capies: object[]) => {
      const before = desired.length;
      ws.send(
        JSON.stringify({
          type: 'heartbeat',
          herds: [{ name: 'up-claude', capies }],
        }),
      );
      for (let i = 0; i < 200 && desired.length === before; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(desired.length).toBeGreaterThan(before);
    };
    await report(initial);
    return { ws, asked, report, until };
  }

  const closed = (ws: WebSocket) =>
    new Promise(resolve => {
      ws.once('close', resolve);
      ws.close();
    });

  it('stops a stale board Capy after reconnect', async () => {
    const { server } = await start();
    const first = await connectRunner(server, undefined, []);
    await closed(first.ws);
    const stale = {
      board: true,
      capyId: 'gone',
      name: 'gone',
      taskId: 'old',
      assignmentId: 'old-a',
      status: 'busy',
      execution: { id: 'old-e', state: 'running' },
    };
    const returned = await connectRunner(server, undefined, [stale]);
    try {
      expect(await returned.until(entries => entries.length > 0)).toEqual([
        expect.objectContaining({
          board: true,
          capyId: 'gone',
          status: 'retired',
          executionId: null,
        }),
      ]);
      await returned.report([]);
      await returned.until(entries => entries.length === 0);
    } finally {
      await closed(returned.ws);
    }
  });

  it('has no routes of the removed old flow', async () => {
    const { server } = await start();
    const api = request(server);
    for (const path of [
      '/api/capy/tasks',
      '/api/capy/status',
      '/api/capy/control-center',
      '/api/capy/board-issues',
      '/api/capy/board-outbox',
      '/api/capy/herds/up-claude/capies',
      '/api/capy/hosts/up/capies',
    ]) {
      await api.get(path).expect(404);
    }
    for (const path of [
      '/api/capy/tasks',
      '/api/capy/dev-assignments',
      '/api/capy/hosts/up/heartbeat',
      '/api/capy/capies/anna/replies',
      '/api/capy/assignments/asg-1/end',
    ]) {
      await api.post(path).set(asService).send({}).expect(404);
    }
  });

  it('answers 404 for the session of a Capy that is not on the board', async () => {
    const { server } = await start();
    await request(server).get('/api/capy/capies/nobody/session').expect(404);
  });
});

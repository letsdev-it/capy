import type { Server } from 'node:http';
import express from 'express';
import type { Knex } from 'knex';
import request from 'supertest';
import { ForemanInbox } from '../application/foremanInbox';
import { Herds } from '../application/herds';
import {
  closeServers,
  memoryDatabase,
  registration,
  serve,
} from '../testUtils';
import { createAdminRouter } from '@letsdev-it/capy-core';
import { createCapyRouter } from './capyRouter';

jest.setTimeout(60_000);

const now = new Date();
const ago = (ms: number) => new Date(now.getTime() - ms);
const HOUR = 3_600_000;

const requireReader = async (req: express.Request) => {
  if (!req.headers.authorization)
    throw Object.assign(new Error('no'), { statusCode: 401 });
};

describe('Capy API reads', () => {
  let db: Knex;
  let app: Server;
  beforeEach(async () => {
    db = await memoryDatabase();
    const herds = new Herds(db, new ForemanInbox(db));
    await herds.register(
      'up',
      registration([{ name: 'up-a' }, { name: 'up-b' }]),
      ago(HOUR),
    );
    await herds.recordHeartbeat('up', ago(1000));
    await herds.register('down', registration([{ name: 'down-a' }]), ago(HOUR));
    await herds.recordHeartbeat('down', ago(10 * HOUR));
    // up-b is withdrawn by a registration without it.
    await herds.register('up', registration([{ name: 'up-a' }]), ago(500));

    await db('board_goals').insert({
      id: 'n1',
      title: 'Goal',
      description: '',
      status: 'in_progress',
      version: 1,
      created_at: now,
      updated_at: now,
    });
    for (const [id, status] of [
      ['t1', 'in_progress'],
      ['t2', 'needs_human'],
      ['t3', 'ready'],
    ]) {
      await db('board_tasks').insert({
        id,
        goal_id: 'n1',
        title: `Task ${id}`,
        description: '',
        repo: 'acme/api',
        category: 'in_progress',
        status,
        version: 1,
        created_at: now,
        updated_at: now,
      });
    }
    const capy = async (
      n: number,
      task: string,
      role: string,
      status: string,
      over: object = {},
      ended: Date | null = null,
    ) => {
      await db('board_assignments').insert({
        id: `a${n}`,
        task_id: task,
        role,
        herd: 'up-a',
        started_at: ago(2 * HOUR),
        ended_at: ended,
      });
      await db('board_capies').insert({
        capy_id: `c${n}`,
        assignment_id: `a${n}`,
        name: `capy${n}`,
        herd: 'up-a',
        host: 'up',
        status,
        status_changed_at: ago(n * 1000),
        ...over,
      });
    };
    await capy(1, 't1', 'developer', 'busy');
    await capy(2, 't2', 'reviewer', 'waiting_for_human', {
      waiting_for: 'question',
    });
    await capy(
      3,
      't1',
      'developer',
      'retired',
      { retired_at: ago(HOUR) },
      ago(HOUR),
    );
    await capy(
      4,
      't1',
      'developer',
      'retired',
      { retired_at: ago(48 * HOUR) },
      ago(48 * HOUR),
    );

    const routes = express();
    routes.use(
      createCapyRouter({
        knex: db,
        herds,
        requireReader,
        heartbeatTimeoutMs: 60_000,
        requireOperator: async req => {
          if (req.headers.authorization !== 'Bearer operator')
            throw Object.assign(new Error('no'), { statusCode: 403 });
          return 'operator';
        },
      }),
    );
    routes.use(
      (
        error: Error & { statusCode?: number },
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res
          .status(
            error.statusCode ??
              new Map([
                ['InputError', 400],
                ['NotFoundError', 404],
              ]).get(error.name) ??
              500,
          )
          .json({ error: error.message });
      },
    );
    app = await serve(routes);
  });
  afterEach(async () => {
    await closeServers();
    await db.destroy();
  });

  const get = (path: string) =>
    request(app).get(path).set('Authorization', 'Bearer x');

  it('changes only the selected dispatch preference, leaving liveness and assignments intact', async () => {
    const put = (path: string, enabled: unknown) =>
      request(app)
        .put(path)
        .set('Authorization', 'Bearer operator')
        .send({ enabled });
    await request(app)
      .put('/hosts/up')
      .set('Authorization', 'Bearer x')
      .send({ enabled: false })
      .expect(403);
    await put('/hosts/up', 'false').expect(400);
    await put('/herds/missing', false).expect(404);
    await put('/herds/up-a', false).expect(200, { enabled: false });
    await put('/hosts/up', false).expect(200);
    const paused = (await get('/herds')).body;
    expect(paused.hosts[1]).toMatchObject({
      name: 'up',
      enabled: false,
      online: true,
    });
    await put('/hosts/up', true).expect(200);
    const resumed = (await get('/herds')).body;
    expect(resumed.hosts[1].enabled).toBe(true);
    expect(resumed.herds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'up-a',
          enabled: false,
          activeCapies: 2,
          busyCapies: 1,
        }),
        expect.objectContaining({ name: 'up-b', enabled: true }),
      ]),
    );
  });

  it('requires a reader', async () => {
    for (const path of ['/herds', '/capies', '/overview']) {
      expect((await request(app).get(path)).status).toBe(401);
    }
  });

  it('serves the hosts and herds with liveness, limits and counts of Capies', async () => {
    const { body } = await get('/herds').expect(200);
    expect(body.hosts.map((h: any) => [h.name, h.online])).toEqual([
      ['down', false],
      ['up', true],
    ]);
    expect(body.hosts[1]).toMatchObject({
      registration: {
        type: 'server',
        os: 'linux',
        gui: false,
        capabilities: [],
      },
    });
    expect(typeof body.hosts[1].lastHeartbeatAt).toBe('string');
    const herd = (name: string) => body.herds.find((h: any) => h.name === name);
    expect(herd('up-a')).toMatchObject({
      host: 'up',
      tool: 'opencode',
      model: 'm',
      role: 'developer',
      maxCapies: 4,
      maxConcurrency: 2,
      withdrawnAt: null,
      activeCapies: 2,
      busyCapies: 1,
    });
    expect(herd('up-b').withdrawnAt).toEqual(expect.any(String));
    expect(herd('down-a')).toMatchObject({ activeCapies: 0, busyCapies: 0 });
  });

  it('lists active and recently retired Capies with their task', async () => {
    const { body } = await get('/capies').expect(200);
    expect(body.capies.map((c: any) => c.name)).toEqual([
      'capy1',
      'capy2',
      'capy3',
    ]);
    expect(body.capies[0]).toMatchObject({
      capyId: 'c1',
      status: 'busy',
      waitingFor: null,
      host: 'up',
      herd: 'up-a',
      role: 'developer',
      taskId: 't1',
      taskTitle: 'Task t1',
      goalId: 'n1',
      assignmentEndedAt: null,
      retiredAt: null,
    });
    expect(body.capies[1]).toMatchObject({
      status: 'waiting_for_human',
      waitingFor: 'question',
      role: 'reviewer',
    });
    expect(body.capies[2].assignmentEndedAt).toEqual(expect.any(String));
  });

  it('counts hosts, herds, Capies and tasks', async () => {
    const { body } = await get('/overview').expect(200);
    expect(body.activity).toHaveLength(3);
    expect(body.activity[0].updatedAt).toEqual(expect.any(String));
    expect(body.capacity.herds).toHaveLength(3);
    expect(body.hosts).toEqual({ online: 1, total: 2 });
    expect(body.herds).toEqual({ active: 2, withdrawn: 1 });
    expect(body.capies).toMatchObject({
      busy: 1,
      waiting_for_human: 1,
      retired: 1,
      idle: 0,
    });
    expect(body.tasks).toMatchObject({
      in_progress: 1,
      needs_human: 1,
      ready: 1,
      done: 0,
    });
  });
});

describe('Admin API', () => {
  const settings = {
    read: jest
      .fn()
      .mockReturnValue({ revision: 1, items: [], providers: [], warnings: [] }),
    test: jest.fn().mockResolvedValue({ ok: true }),
    save: jest.fn().mockResolvedValue({
      revision: 2,
      items: [],
      providers: [],
      warnings: [],
    }),
  };
  const routes = express().use(
    createAdminRouter({
      settings,
      requireSettingsOperator: async req => {
        if (req.headers.authorization !== 'Bearer op') {
          throw Object.assign(new Error('no'), { statusCode: 403 });
        }
      },
    }),
  );
  routes.use(
    (
      error: Error & { statusCode?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res
        .status(
          error.statusCode ??
            new Map([
              ['InputError', 400],
              ['NotFoundError', 404],
            ]).get(error.name) ??
            500,
        )
        .json({ error: error.message });
    },
  );
  let app: Server;
  beforeAll(async () => {
    app = await serve(routes);
  });
  afterAll(closeServers);

  it('is closed to everyone but settings operators', async () => {
    await request(app).get('/settings').expect(403);
    await request(app).post('/settings/test').send({}).expect(403);
    await request(app).put('/settings').send({}).expect(403);
    expect(settings.save).not.toHaveBeenCalled();
  });

  it('reads, tests and saves the settings', async () => {
    const op = 'Bearer op';
    const read = await request(app)
      .get('/settings')
      .set('Authorization', op)
      .expect(200);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.body.revision).toBe(1);
    await request(app)
      .post('/settings/test')
      .set('Authorization', op)
      .send({ id: 'x' })
      .expect(200, { ok: true });
    expect(settings.test).toHaveBeenCalledWith({ id: 'x' });
    const saved = await request(app)
      .put('/settings')
      .set('Authorization', op)
      .send({ revision: 1, items: [] })
      .expect(200);
    expect(saved.body.revision).toBe(2);
    expect(settings.save).toHaveBeenCalledWith({ revision: 1, items: [] });
  });
});

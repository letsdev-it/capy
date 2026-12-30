import { mockServices } from '@backstage/backend-test-utils';
import { MiddlewareFactory } from '@backstage/backend-defaults/rootHttpRouter';
import { createServer, type Server } from 'node:http';
import express from 'express';
import request from 'supertest';
import { createRouter } from './router';
import { RunnerUnavailableError } from './runnerHub';

const capy = { capyId: 'c1', host: 'up', name: 'anna' };
const history = { capy: 'c1', taskId: 't', entries: [], pending: [] };

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function app(
  over: {
    capy?: object | undefined;
    host?: object | undefined;
    request?: jest.Mock;
  } = {},
) {
  const hubRequest =
    over.request ??
    jest.fn().mockResolvedValue({
      type: 'session.history.result',
      requestId: 'r',
      ok: true,
      history,
    });
  const router = await createRouter({
    httpAuth: mockServices.httpAuth(),
    requireOperator: async () => 'user:default/test',
    registry: { attach: jest.fn(), register: jest.fn() },
    core: {
      runner: {
        capy: async () => ('capy' in over ? over.capy : capy),
      },
      herds: {
        host: async () =>
          'host' in over
            ? over.host
            : { name: 'up', lastHeartbeatAt: new Date() },
      },
    } as any,
    hub: { request: hubRequest } as any,
    enrollment: {} as any,
    heartbeatTimeoutMs: 60_000,
  });
  const routes = express().use(router);
  routes.use(
    MiddlewareFactory.create({
      config: mockServices.rootConfig(),
      logger: mockServices.rootLogger(),
    }).error(),
  );
  // On one address only: another test process may get the same port otherwise.
  const server = createServer(routes);
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, hubRequest };
}

describe('session preview of a board Capy', () => {
  it('asks the runner of the Capy host for the history', async () => {
    const { server, hubRequest } = await app();
    const { body } = await request(server)
      .get('/capies/c1/session')
      .expect(200);
    expect(body).toEqual(history);
    expect(hubRequest).toHaveBeenCalledWith('up', {
      type: 'session.history',
      capy: 'c1',
    });
  });

  it('answers 404 for a Capy that is not on the board', async () => {
    const { server, hubRequest } = await app({ capy: undefined });
    await request(server).get('/capies/c1/session').expect(404);
    expect(hubRequest).not.toHaveBeenCalled();
  });

  it('answers 503 without asking when the host is offline', async () => {
    const stale = {
      name: 'up',
      lastHeartbeatAt: new Date(Date.now() - 120_000),
    };
    for (const host of [
      stale,
      { name: 'up', lastHeartbeatAt: null },
      undefined,
    ]) {
      const { server, hubRequest } = await app({ host });
      await request(server).get('/capies/c1/session').expect(503);
      expect(hubRequest).not.toHaveBeenCalled();
    }
  });

  it('answers 503 when the runner is not connected or refuses', async () => {
    const { server } = await app({
      request: jest.fn().mockRejectedValue(new RunnerUnavailableError('gone')),
    });
    await request(server).get('/capies/c1/session').expect(503);
    const refused = await app({
      request: jest.fn().mockResolvedValue({
        type: 'session.history.result',
        requestId: 'r',
        ok: false,
        error: 'no session',
      }),
    });
    await request(refused.server).get('/capies/c1/session').expect(503);
  });

  it('has no route to answer a Capy', async () => {
    const { server } = await app();
    await request(server).post('/capies/c1/replies').send({}).expect(404);
  });
});

import express from 'express';
import type { Knex } from 'knex';
import request from 'supertest';
import { ForemanInbox } from '../application/foremanInbox';
import {
  acceptPlan,
  awaitedSignal,
  parseWorkflow,
  type WorkflowDefinition,
} from '../domain';
import { readBoard } from '../store/read';
import { closeServers, memoryDatabase, publish, serve } from '../testUtils';
import { createSignalRouter } from './signalRouter';

const ADDRESS = 'https://capy.example.org/api/capy/signals';
const workflow: WorkflowDefinition = parseWorkflow({
  id: 'deploy',
  version: 1,
  format: 2,
  title: 'Deploy',
  start: 'deployed',
  blocks: {
    deployed: {
      type: 'signal',
      version: 1,
      title: 'Deployed',
      config: { data: { type: 'json', schema: { required: ['id'] } } },
      next: { done: 'done' },
    },
    done: {
      type: 'end',
      version: 2,
      title: 'Done',
      config: { status: 'done' },
      next: {},
    },
  },
  triggers: [],
});

describe('createSignalRouter', () => {
  let db: Knex;
  let path: string;
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const afterSignal = jest.fn(async () => {});

  const start = async () => {
    const app = express();
    app.use(
      createSignalRouter({
        inbox: new ForemanInbox(db, { signalAddress: ADDRESS }),
        logger: logger as any,
        afterSignal,
      }),
    );
    app.use(
      (
        error: any,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(error.statusCode ?? 500).json({ error: error.message });
      },
    );
    return serve(app);
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    db = await memoryDatabase();
    await publish(db, workflow);
    const inbox = new ForemanInbox(db, { signalAddress: ADDRESS });
    const plan = await inbox.submit(b =>
      acceptPlan(
        b,
        {
          goal: { id: 'n', title: 'n', description: '' },
          tasks: [
            {
              id: 't',
              title: 't',
              description: '',
              repo: null,
              workflowId: 'deploy',
            } as any,
          ],
          dependencies: [],
        },
        { repoProblems: () => [] },
        { kind: 'planner' },
      ),
    );
    if (!plan.ok) throw new Error('rejected');
    const url = awaitedSignal(await readBoard(db), 't')!;
    if (!url.startsWith(`${ADDRESS}/`)) throw new Error(url);
    path = `/signals${url.slice(ADDRESS.length)}`;
  });
  afterEach(async () => {
    await closeServers();
    await db.destroy();
  });
  const status = async () => (await readBoard(db)).tasks[0].status;

  it('takes a signal once and says so when it is repeated', async () => {
    const app = await start();
    await request(app)
      .post(path)
      .send({ id: 7 })
      .expect(202, { accepted: true, repeated: false });
    expect(await status()).toBe('done');
    expect((await readBoard(db)).signals).toEqual([
      expect.objectContaining({
        block: 'deployed',
        round: 1,
        value: { id: 7 },
      }),
    ]);
    // Also after the centrala was started again.
    const again = await start();
    await request(again)
      .post(path)
      .send({ id: 7 })
      .expect(202, { accepted: true, repeated: true });
    await request(again).post(path).send({ id: 8 }).expect(409);
    expect(afterSignal).toHaveBeenCalledTimes(1);
  });

  it('says what is wrong with a signal, and nothing about a wrong address', async () => {
    const app = await start();
    const { body } = await request(app).post(path).send({ no: 1 }).expect(400);
    expect(body.error).toContain("required property 'id'");
    await request(app).post(path).expect(400);
    await request(app)
      .post(path)
      .set('Content-Type', 'application/json')
      .send('{"id": ')
      .expect(400);
    await request(app)
      .post(path)
      .set('Content-Type', 'text/plain')
      .send('id=7')
      .expect(415);
    await request(app)
      .post(path)
      .send({ id: 'x'.repeat(70_000) })
      .expect(413);
    // Sent in parts, so without a length.
    const parts = request(app).post(path).set('Content-Type', 'text/plain');
    parts.write('id=7');
    await parts.expect(415);
    const wrong = await request(app).post(`${path}x`).send({ id: 7 });
    expect([wrong.status, wrong.body]).toEqual([
      404,
      { error: 'no such address' },
    ]);
    const nobody = path.replace('t%3Arun%3A1', 'u%3Arun%3A1');
    expect(nobody).not.toBe(path);
    await request(app)
      .post(nobody)
      .send({ id: 7 })
      .expect(404, { error: 'no such address' });
    expect(await status()).toBe('waiting');
    expect(afterSignal).not.toHaveBeenCalled();
  });

  it('never writes the address to the log', async () => {
    const app = await start();
    await request(app).post(`${path}x`).send({ id: 7 });
    await request(app).post(path).send({ id: 7 });
    const token = path.split('/').at(-1)!;
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(token);
  });

  it('takes one of two that come at the same time', async () => {
    const app = await start();
    const answers = await Promise.all(
      [1, 2].map(id => request(app).post(path).send({ id })),
    );
    expect(answers.map(a => a.status).sort()).toEqual([202, 409]);
  });
});

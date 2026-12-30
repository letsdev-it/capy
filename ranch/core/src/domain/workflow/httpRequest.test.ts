import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ActionContext } from './blocks/actions';
import { addressOf } from './blocks/httpRequest';
import type { WorkflowDefinition } from './definition';
import { workflowProblems } from './definition';
import { stepDefinitions } from './stepDefinitions';
import { reviewedTextV3 } from './workflows';

const copy = (w: WorkflowDefinition): WorkflowDefinition =>
  JSON.parse(JSON.stringify(w));
const sent = (config: object) => {
  const w = copy(reviewedTextV3);
  w.blocks.critic.next.accept = 'send';
  w.blocks.send = {
    type: 'http_request',
    version: 1,
    title: 'Send',
    config: config as any,
    next: { done: 'done' },
  };
  return w;
};

describe('addresses of requests', () => {
  it.each([
    ['https://api.example/v1', '/deploys?ref=a%20b', '/v1/deploys?ref=a%20b'],
    ['https://api.example/v1/', '/x', '/v1/x'],
    ['http://localhost:81', '/', '/'],
  ])('adds the path to %s', (base, path, result) => {
    const url = addressOf(base, path)!;
    expect(url.origin).toBe(new URL(base).origin);
    expect(url.pathname + url.search).toBe(result);
  });

  it.each([
    '/../admin',
    '/a/%2e%2e/admin',
    '/a/..',
    '//evil.example/x',
    '/\\evil.example',
    '/a b',
    '/%zz',
  ])('never leaves the connection by %s', path => {
    expect(addressOf('https://api.example/v1', path)).toBeUndefined();
  });
});

describe('settings of requests', () => {
  const base = { connection: 'ci', method: 'POST', path: '/x' };
  it.each([base, { ...base, body: { text: ['{{writer.result}}'] } }])(
    'accepts %j',
    config => expect(workflowProblems(sent(config))).toEqual([]),
  );

  it.each<[object, string]>([
    [{ ...base, path: 'https://evil.example' }, 'one slash'],
    [{ ...base, path: '//evil.example' }, 'one slash'],
    [{ ...base, path: '/{{nobody.result}}' }, 'unknown variable'],
    [{ ...base, body: { a: { b: '{{writer.no}}' } } }, 'unknown variable'],
    [{ ...base, method: 'GET', body: {} }, 'has no body'],
    [{ ...base, headers: { a: 'b' } }, 'Unrecognized key'],
  ])('refuses %j', (config, problem) => {
    expect(workflowProblems(sent(config)).join()).toContain(problem);
  });
});

describe('sending a request', () => {
  let server: Server;
  let respond: (req: IncomingMessage, body: string) => [number, string?] | null;
  let seen: { method?: string; url?: string; headers: any; body: string }[];
  beforeEach(async () => {
    seen = [];
    respond = () => [201, '{"id": 7}'];
    server = createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        seen.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body,
        });
        const answer = respond(req, body);
        if (!answer) req.socket.destroy();
        else
          res
            .writeHead(answer[0], { location: 'http://127.0.0.1:1/elsewhere' })
            .end(answer[1]);
      });
    });
    await new Promise<void>(r => {
      server.listen(0, '127.0.0.1', r);
    });
  });
  afterEach(() => {
    server.closeAllConnections();
    return new Promise(r => {
      server.close(r);
    });
  });

  const run = (config: object = {}, context: Partial<ActionContext> = {}) => {
    const w = sent({ connection: 'ci', method: 'POST', path: '/x', ...config });
    expect(workflowProblems(w)).toEqual([]);
    const { action, opens } = stepDefinitions(w).send;
    const port = (server.address() as AddressInfo | null)?.port;
    const step: any = { runId: 'r', definition: 'send' };
    const opened = opens!(step, {
      now: new Date(),
      all: [],
      task: { id: 't/1', title: 'A "quoted" title', repo: null } as any,
      run: { number: 2, startedAt: new Date(0) },
      steps: [
        {
          definition: 'write',
          variables: { result: 'żółw & co', results: ['a', 'b'] },
        } as any,
      ],
    });
    return action!.run(opened.action!.request, {
      key: 't:5',
      signal: AbortSignal.timeout(300),
      fetch,
      connection: id =>
        id === 'ci'
          ? {
              baseUrl: `http://127.0.0.1:${port}/api`,
              headers: { authorization: 'Bearer secret' },
            }
          : undefined,
      ...context,
    });
  };

  it('fills in the path and the body without breaking either', async () => {
    const result = await run({
      path: '/{{task.id}}?q={{writer.result}}',
      body: {
        title: 'About {{task.title}}',
        all: '{{writer.results}}',
        run: '{{run.number}}',
        repo: '{{task.repo}}',
        fixed: true,
      },
    });
    expect(result).toEqual({
      kind: 'done',
      output: { status: 201, body: { id: 7 } },
    });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: `/api/t%2F1?q=${encodeURIComponent('żółw & co')}`,
      headers: {
        authorization: 'Bearer secret',
        'idempotency-key': 't:5',
        'content-type': 'application/json',
      },
    });
    expect(JSON.parse(seen[0].body)).toEqual({
      title: 'About A "quoted" title',
      all: ['a', 'b'],
      run: 2,
      repo: null,
      fixed: true,
    });
  });

  it.each<[number, object]>([
    [404, { kind: 'failed', retry: false }],
    [429, { kind: 'failed', retry: true }],
    [302, { kind: 'failed', retry: false }],
    [500, { kind: 'unknown' }],
  ])('understands an answer of %s', async (status, result) => {
    respond = () => [status, 'plain'];
    expect(await run()).toMatchObject(result);
    // It did not follow the redirect.
    expect(seen).toHaveLength(1);
  });

  it('does not know what came of a request without an answer', async () => {
    respond = () => null;
    expect(await run()).toMatchObject({ kind: 'unknown' });
    respond = () => [200, 'late'];
    server.removeAllListeners('request');
    expect(await run()).toEqual({
      kind: 'unknown',
      reason: 'There was no answer in time',
    });
  });

  it('knows that nothing was sent when nobody listens', async () => {
    const { port } = server.address() as AddressInfo;
    await new Promise(r => {
      server.close(r);
    });
    expect(
      await run(
        {},
        {
          connection: () => ({
            baseUrl: `http://127.0.0.1:${port}`,
            headers: {},
          }),
        },
      ),
    ).toEqual({
      kind: 'failed',
      reason: 'No connection: ECONNREFUSED',
      retry: true,
    });
  });

  it('fails without a connection of that name', async () => {
    expect(await run({ connection: 'other' })).toMatchObject({
      kind: 'failed',
      reason: 'There is no enabled HTTP connection other',
    });
    expect(seen).toEqual([]);
  });

  it('keeps only the beginning of a long answer', async () => {
    respond = () => [200, 'x'.repeat(200_000)];
    const result: any = await run();
    expect(result.output.body).toHaveLength(64 * 1024);
  });
});

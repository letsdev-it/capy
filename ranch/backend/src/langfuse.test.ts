import { ConfigReader } from '@backstage/config';
import { SpansRejectedError, type TelemetrySpan } from '@letsdev-it/capy-ranch-core';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LangfuseSink, readLangfuseSink, sessionId } from './langfuse';

const span: TelemetrySpan = {
  traceId: 'a'.repeat(32),
  spanId: 'b'.repeat(16),
  parentSpanId: 'c'.repeat(16),
  traceName: 'execution.developer',
  source: 'capy-runner',
  kind: 'generation',
  name: 'llm.step',
  start: 1_700_000_000_123,
  end: 1_700_000_002_456,
  firstTokenAt: 1_700_000_001_000,
  input: [{ role: 'user', content: 'hi' }],
  output: 'hello',
  attributes: { cost_source: 'opencode' },
  model: { provider: 'openrouter', id: 'anthropic/claude-haiku-5.5' },
  usage: { input: 2, output: 5, reasoning: 7, cacheRead: 100, cacheWrite: 10 },
  costUsd: 0.0012,
  context: { task_id: 't1', goal_id: 'n1', role: 'developer' },
};

describe('LangfuseSink', () => {
  let server: Server;
  let status = 200;
  let requests: Array<{ url?: string; headers: any; body: any }>;
  let sink: LangfuseSink;

  beforeEach(async () => {
    status = 200;
    requests = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        requests.push({
          url: req.url,
          headers: req.headers,
          body: JSON.parse(Buffer.concat(chunks).toString()),
        });
        res.writeHead(status, { 'content-type': 'application/json' }).end('{}');
      });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    sink = new LangfuseSink({
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      publicKey: 'pk',
      secretKey: 'sk',
      environment: 'local',
      timeoutMs: 500,
    });
  });
  afterEach(async () => {
    sink.shutdown();
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });

  it('sends OTLP with the given ids, times and Langfuse attributes', async () => {
    await sink.export([span]);
    const [{ url, headers, body }] = requests;
    expect(url).toBe('/api/public/otel/v1/traces');
    expect(headers['x-langfuse-ingestion-version']).toBe('4');
    const sent = body.resourceSpans[0].scopeSpans[0].spans[0];
    expect(sent).toMatchObject({
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      startTimeUnixNano: '1700000000123000000',
      endTimeUnixNano: '1700000002456000000',
    });
    const attributes = Object.fromEntries(
      sent.attributes.map((a: any) => [a.key, Object.values(a.value)[0]]),
    );
    expect(attributes).toMatchObject({
      'langfuse.session.id': 't1',
      'langfuse.environment': 'local',
      'langfuse.trace.metadata.goal_id': 'n1',
      'langfuse.observation.type': 'generation',
      'langfuse.observation.input': '[{"role":"user","content":"hi"}]',
      'langfuse.observation.output': 'hello',
      'langfuse.observation.model.name': 'anthropic/claude-haiku-5.5',
      'langfuse.observation.metadata.provider': 'openrouter',
      'langfuse.observation.cost_details': '{"total":0.0012}',
    });
    expect(
      JSON.parse(attributes['langfuse.observation.usage_details']),
    ).toEqual({
      input: 2,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 10,
      output: 5,
      output_reasoning_tokens: 7,
    });
  });

  it('tells a refusal from an outage', async () => {
    status = 400;
    await expect(sink.export([span])).rejects.toThrow(SpansRejectedError);
    status = 401;
    await expect(sink.export([span])).rejects.toThrow('answered 401');
    status = 503;
    requests = [];
    await expect(sink.export([span])).rejects.toThrow('answered 503');
    // Repeating is up to the queue.
    expect(requests).toHaveLength(1);
  });
});

describe('sessionId', () => {
  it.each([
    ['Zażółć gęślą jaźń', 'Zazolc gesla jazn (t1)'],
    ['日本', 't1'],
    [undefined, 't1'],
  ])('names the session after %s', (title, expected) => {
    expect(sessionId({ task_id: 't1', task_title: title })).toBe(expected);
  });
  it('stays within the limit of Langfuse', () => {
    const id = sessionId({
      task_id: 'x'.repeat(36),
      task_title: 'a '.repeat(500),
    });
    expect(id.length).toBeLessThan(200);
  });
});

describe('readLangfuseSink', () => {
  const logger = { info: jest.fn(), warn: jest.fn() };
  const read = (langfuse?: object) =>
    readLangfuseSink(
      new ConfigReader(
        langfuse ? { capy: { telemetry: { langfuse } } } : {},
      ) as any,
      logger,
    );
  const valid = {
    baseUrl: 'http://localhost:3030',
    publicKey: 'pk',
    secretKey: 'top-secret',
  };

  it('is off unless configured, and never stops the backend', () => {
    expect(read()).toBeUndefined();
    expect(read({ ...valid, enabled: false })).toBeUndefined();
    expect(read({ ...valid, baseUrl: 'nonsense' })).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).not.toContain('top-secret');
    expect(read(valid)).toBeInstanceOf(LangfuseSink);
  });
});

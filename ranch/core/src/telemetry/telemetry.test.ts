import type { Knex } from 'knex';
import { acceptPlan, dispatchCapy, reportBoardExecution } from '../domain';
import { ForemanInbox } from '../application/foremanInbox';
import { Escalations, syncRequests } from '../application/escalations';
import { Reviews } from '../application/reviews';
import { readBoard } from '../store/read';
import { queueSpans } from '../store/telemetryOutbox';
import { developmentV4 } from '../domain';
import { memoryDatabase, publish } from '../testUtils';
import { executionTraceId, spanIdOf, TelemetrySpan } from './observation';
import { redact } from './redact';
import { SpansRejectedError, SpanSink, Telemetry } from './telemetry';

const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const operation = (s: TelemetrySpan) => s.name;
const env = { repoProblems: () => [] };

describe('Telemetry', () => {
  let db: Knex;
  let sent: TelemetrySpan[];
  let failure: Error | undefined;
  let now: number;
  const warn = jest.fn();
  const logger = { info: jest.fn(), warn, error: jest.fn() };
  const sink: SpanSink = {
    export: async spans => {
      if (failure) throw failure;
      sent.push(...spans);
    },
  };
  const start = (withSink: SpanSink | undefined = sink) => {
    const telemetry = new Telemetry({
      knex: db,
      logger,
      sink: withSink,
      now: () => now,
    });
    const inbox = new ForemanInbox(db, {
      onCommit: c => telemetry.committed(c),
    });
    const flush = async () => {
      await telemetry.settled();
      await telemetry.drain();
    };
    return { telemetry, inbox, flush };
  };

  /** Accepts a plan with one task and gives it to a developer. */
  const dispatch = async (inbox: ForemanInbox) => {
    await inbox.submit(b =>
      acceptPlan(
        b,
        {
          goal: { id: 'n1', title: 'Colours', description: `why ${SECRET}` },
          tasks: [
            {
              id: 't1',
              title: 'Add blue',
              description: `how ${SECRET}`,
              repo: 'acme/api',
              baseBranch: null,
            },
          ],
          dependencies: [],
        },
        env,
        { kind: 'human', id: 'user:default/anna' },
      ),
    );
    const { version } = (await readBoard(db)).tasks[0];
    const result = await inbox.submit(b =>
      dispatchCapy(b, {
        stepId: 't1:1',
        version,
        host: 'box',
        herd: 'devs',
        assignmentId: 'a1',
        capyId: 'c1',
        name: 'anna',
        executionId: 'e1',
      }),
    );
    expect(result.ok).toBe(true);
    await db('board_capies').update({ status: 'busy' });
  };
  const finish = (inbox: ForemanInbox, state: 'succeeded' | 'failed') =>
    inbox.submit(
      b =>
        reportBoardExecution(b, {
          capyId: 'c1',
          executionId: 'e1',
          state,
          status: 'idle',
          ...(state === 'failed' ? { error: SECRET } : {}),
        }),
      undefined,
      { summary: 'I added it.' },
    );
  const observation = (id: string) => ({
    id,
    executionId: 'e1',
    capyId: 'c1',
    kind: 'span' as const,
    name: 'script.build',
    start: 10,
    end: 20,
  });

  beforeEach(async () => {
    db = await memoryDatabase();
    await publish(db, developmentV4);
    sent = [];
    failure = undefined;
    now = Date.now();
    warn.mockClear();
  });
  afterEach(() => db.destroy());

  it('puts an execution and operations of the Ranch Foreman in the session of the task', async () => {
    const { telemetry, inbox, flush } = start();
    await dispatch(inbox);
    await telemetry.ingest('box', [observation('b1')]);
    await finish(inbox, 'succeeded');
    await flush();

    expect(new Set(sent.map(s => s.context.task_id))).toEqual(new Set(['t1']));
    const names = sent.map(operation);
    expect(names).toEqual(
      expect.arrayContaining([
        'foreman.accept_task',
        'foreman.assign',
        'script.build',
        'execution',
      ]),
    );
    const byName = (name: string) => sent.find(s => operation(s) === name)!;
    const root = byName('execution');
    expect(root).toMatchObject({
      traceId: executionTraceId('e1'),
      name: 'execution',
      label: '🛠 DEV · anna',
      traceName: '🛠 DEV · anna',
      attributes: { outcome: 'succeeded' },
      context: {
        goal_id: 'n1',
        assignment_id: 'a1',
        execution_id: 'e1',
        capy_id: 'c1',
        herd: 'devs',
        host: 'box',
        role: 'developer',
        repo: 'acme/api',
      },
    });
    expect(root.parentSpanId).toBeUndefined();
    expect(byName('script.build')).toMatchObject({
      traceId: root.traceId,
      parentSpanId: root.spanId,
      context: root.context,
    });
    expect(byName('foreman.assign').traceId).not.toBe(root.traceId);
    expect(byName('foreman.assign').label).toBe('👤 DEV assigned · anna');
    expect(byName('foreman.assign').start).toBeLessThan(root.start);
    expect(byName('foreman.assign').attributes).toMatchObject({
      actor: 'foreman',
      from_status: 'waiting',
    });
    expect(root.input).toBe(
      '# Add blue\n\nhow [redacted]\n\n## Goal: Colours\n\nwhy [redacted]',
    );
    expect(root.output).toBe('I added it.\n\n**Result:** succeeded');
    expect(byName('foreman.accept_task').output).toMatchObject({
      status: 'waiting',
      events: expect.arrayContaining([
        expect.objectContaining({
          kind: 'goal.accepted',
          actor: { kind: 'human', id: 'user:default/anna' },
        }),
      ]),
    });
    expect(JSON.stringify(sent)).not.toContain('ghp_');
  });

  it('keeps pauses inside the execution and gives decisions their own traces', async () => {
    const { inbox, flush } = start();
    await dispatch(inbox);
    const report = (status: 'busy' | 'waiting_for_human' | 'error') =>
      inbox.submit(b =>
        reportBoardExecution(b, {
          capyId: 'c1',
          executionId: 'e1',
          state: status === 'error' ? 'failed' : 'running',
          status,
        }),
      );
    await report('busy');
    await report('waiting_for_human');
    await report('busy');
    await flush();
    const execution = executionTraceId('e1');
    const paused = sent.filter(s => s.traceId === execution);
    expect(paused.map(s => s.label)).toEqual(
      expect.arrayContaining([
        'Task in progress → needs human',
        'Task needs human → in progress',
      ]),
    );
    expect(paused.every(s => s.kind === 'event' && s.debug)).toBe(true);
    const decisions = () =>
      sent
        .filter(s => !s.parentSpanId && s.traceId !== execution)
        .map(s => s.label);
    expect(decisions()).toEqual(['📥 Task accepted', '👤 DEV assigned · anna']);

    // A failure stops the task, so it is not a mere pause.
    await report('error');
    await flush();
    expect(decisions().at(-1)).toBe('⛔ Failure needs a person');
  });

  it('exports every span once, however often it is reported', async () => {
    const { telemetry, inbox, flush } = start();
    await dispatch(inbox);
    await telemetry.ingest('box', [observation('b1'), observation('b1')]);
    await flush();
    await telemetry.ingest('box', [observation('b1')]);
    await finish(inbox, 'succeeded');
    await finish(inbox, 'succeeded');
    await flush();
    expect(sent.filter(s => s.name === 'script.build')).toHaveLength(1);
    expect(sent.filter(s => operation(s) === 'execution')).toHaveLength(1);
  });

  it('accepts only executions of the reporting host and Capy', async () => {
    const { telemetry, inbox } = start();
    await dispatch(inbox);
    const o = observation('b1');
    expect(await telemetry.ingest('other', [o])).toMatchObject({ accepted: 0 });
    expect(
      await telemetry.ingest('box', [
        { ...o, capyId: 'c2' },
        { ...o, executionId: 'unknown' },
        { ...o, id: 'root' },
      ]),
    ).toEqual({ accepted: 0, refused: 3 });
  });

  it('keeps working without Langfuse and delivers later', async () => {
    const { telemetry, inbox, flush } = start();
    failure = new Error('connect ECONNREFUSED');
    await dispatch(inbox);
    await finish(inbox, 'failed');
    await flush();
    expect((await readBoard(db)).executions![0].state).toBe('failed');
    expect(sent).toEqual([]);

    failure = undefined;
    await telemetry.drain(); // still backing off
    expect(sent).toEqual([]);
    now += 6000;
    await telemetry.drain();
    expect(sent.find(s => operation(s) === 'execution')).toMatchObject({
      status: 'error',
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not let a broken queue change the board', async () => {
    const { inbox, flush } = start();
    await db.schema.dropTable('telemetry_outbox');
    await dispatch(inbox);
    await finish(inbox, 'succeeded');
    await flush();
    expect((await readBoard(db)).executions![0].state).toBe('succeeded');
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ghp_');
  });

  it('records who answered a question, and what', async () => {
    const { telemetry, inbox, flush } = start();
    await dispatch(inbox);
    await inbox.submit(b =>
      reportBoardExecution(b, {
        capyId: 'c1',
        executionId: 'e1',
        state: 'running',
        status: 'waiting_for_human',
      }),
    );
    const request = {
      kind: 'permission' as const,
      id: 'p1',
      action: 'shell',
      resources: ['rm -rf dist'],
    };
    const ref = {
      taskId: 't1',
      assignmentId: 'a1',
      capyId: 'c1',
      executionId: 'e1',
    };
    await db.transaction(trx => syncRequests(trx, ref, [request]));
    const escalations = new Escalations(
      db,
      inbox,
      async () => 'accepted',
      telemetry,
    );
    const { id } = await db('board_escalations').first();
    const answer = {
      kind: 'permission' as const,
      id: 'p1',
      decision: 'once' as const,
    };
    await escalations.answer(id, answer, 'user:default/anna');
    await escalations.drain();
    await flush();
    // A second question is asked, but the runner dies before the answer.
    const lost = { ...request, id: 'p2', resources: ['make'] };
    await db.transaction(trx => syncRequests(trx, ref, [lost]));
    await db.transaction(trx => syncRequests(trx, ref, []));
    await finish(inbox, 'succeeded');
    await flush();
    const byOperation = (name: string) =>
      sent.find(s => operation(s) === name)!;
    expect(byOperation('foreman.answer_escalation')).toMatchObject({
      context: { task_id: 't1', execution_id: 'e1' },
      input: { request },
      output: { answer, answered_by: 'user:default/anna' },
      traceId: executionTraceId('e1'),
      parentSpanId: spanIdOf(executionTraceId('e1'), 'wait:p1'),
    });
    expect(byOperation('execution')).toMatchObject({
      label: '🛠 DEV · anna · 🙋 2',
      attributes: { human_requests: 2 },
    });
    expect(sent.filter(s => s.name === 'wait.human')).toMatchObject([
      {
        label: 'Wait for human · permission · unanswered',
        input: lost,
        traceId: executionTraceId('e1'),
      },
    ]);
    expect(byOperation('foreman.deliver_answer').output).toEqual({
      result: 'accepted',
    });
  });

  it('drops only the span that was refused', async () => {
    const { telemetry } = start({
      export: async spans => {
        if (spans.some(s => s.name === 'bad')) throw new SpansRejectedError();
        sent.push(...spans);
      },
    });
    const span = (name: string): TelemetrySpan => ({
      traceId: 'a'.repeat(32),
      spanId: name,
      name,
      kind: 'span',
      start: 1,
      end: 2,
      traceName: 'x',
      source: 'capy-core',
      context: { task_id: 't1' },
    });
    await queueSpans(db, [span('one'), span('bad'), span('two')]);
    await telemetry.drain();
    expect(sent.map(s => s.name)).toEqual(['one', 'two']);
    await telemetry.drain();
    expect(sent).toHaveLength(2);
  });

  it('collects nothing without a sink', async () => {
    const telemetry = new Telemetry({ knex: db, logger });
    const inbox = new ForemanInbox(db, {
      onCommit: c => telemetry.committed(c),
    });
    await dispatch(inbox);
    await telemetry.settled();
    expect(await db('telemetry_outbox')).toEqual([]);
  });

  it('shows the Git calls below the change they caused, and an outage once', async () => {
    const { telemetry, inbox, flush } = start();
    await dispatch(inbox);
    await finish(inbox, 'succeeded');
    let down = false;
    const reviews = new Reviews({
      knex: db,
      inbox,
      telemetry,
      warn: () => {},
      notify: async () => {},
      git: () =>
        ({
          apps: { reviewerBotLogin: async () => undefined },
          reader: {
            check: async () => {
              if (down) throw new TypeError(`failed with ${SECRET}`);
              return {
                state: 'open',
                checkedAt: '',
                pr: { number: 1, sha: 'a'.repeat(40), url: 'https://x' },
              };
            },
          },
        } as any),
    });
    await reviews.poll();
    await flush();
    const check = sent.find(s => s.name === 'git.check_pull_request')!;
    const parent = sent.find(s => s.spanId === check.parentSpanId)!;
    expect(parent.traceId).toBe(check.traceId);
    expect(parent.label).toBe('🔀 Pull request opened · #1');
    expect(parent.start).toBeLessThanOrEqual(check.start);
    expect(check.input).toMatchObject({ repo: 'acme/api' });
    expect(check.output).toMatchObject({ state: 'open', pr: { number: 1 } });

    down = true;
    sent = [];
    await reviews.poll();
    await reviews.poll();
    await flush();
    expect(sent.map(operation)).toEqual([
      'git.observe_pull_request',
      'git.check_pull_request',
    ]);
    expect(sent[1].error).toBe('failed with [redacted]');
    expect(JSON.stringify(sent)).not.toContain('ghp_');
  });
});

describe('redact', () => {
  it.each([
    SECRET,
    'Authorization: Bearer abcdefghijklmnop',
    'sk-lf-12345678-1234-1234-1234-123456789012',
    'capy_host_abcdefghijkl',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----',
  ])('hides %s', value => {
    expect(redact(`x ${value} y`)).toContain('[redacted]');
    expect(redact(`x ${value} y`)).not.toContain(value);
  });
  it('drops credentials of URLs and keeps ordinary names', () => {
    expect(redact('https://u:p@github.com/a/b')).toBe('https://github.com/a/b');
    expect(redact('anthropic/claude-haiku-5.5')).toBe(
      'anthropic/claude-haiku-5.5',
    );
  });
});

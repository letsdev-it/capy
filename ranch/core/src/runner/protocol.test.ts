import { Escalations } from '../application/escalations';
import { listEscalations } from '../store/read';
import type { Knex } from 'knex';
import { ForemanInbox } from '../application/foremanInbox';
import { Herds } from '../application/herds';
import { Scheduler } from '../application/scheduler';
import { acceptPlan, observeTask } from '../domain';
import { readBoard } from '../store/read';
import { developmentV4 } from '../domain';
import { memoryDatabase, publish, registration } from '../testUtils';
import { RunnerProtocol } from './protocol';
import type { RunnerReport } from './types';

jest.setTimeout(60_000);

describe('RunnerProtocol', () => {
  const open: Knex[] = [];
  afterAll(() => Promise.all(open.map(db => db.destroy())));
  const heartbeat = (
    capies: RunnerReport['herds'][number]['capies'] = [],
    boardSlots = 1,
  ): RunnerReport => ({
    herds: [{ name: 'herd', boardSlots, capies }],
  });
  const setup = async (limits?: { acceptMs: number; readyMs: number }) => {
    const db = await memoryDatabase();
    await publish(db, developmentV4);
    open.push(db);
    const inbox = new ForemanInbox(db);
    const herds = new Herds(db, inbox);
    await herds.register('host', registration([{ name: 'herd' }]));
    await inbox.submit(board =>
      acceptPlan(
        board,
        {
          goal: { id: 'goal', title: 'Goal', description: 'why' },
          tasks: ['one', 'two'].map(id => ({
            id,
            title: id,
            description: 'do task',
            repo: 'acme/repo',
            baseBranch: 'main',
          })),
          dependencies: [],
        },
        { repoProblems: () => [] },
        { kind: 'planner' },
      ),
    );
    const store = {
      read: () => readBoard(db),
    };
    return {
      db,
      inbox,
      herds,
      store,
      runner: new RunnerProtocol({
        knex: db,
        inbox,
        herds,
        scheduler: new Scheduler({ knex: db, inbox, herds }),
        limits,
      }),
    };
  };
  const twoHerds = () =>
    registration([{ name: 'herd' }, { name: 'rev', role: 'reviewer' }]);
  const splitReport = (
    capies: RunnerReport['herds'][number]['capies'],
    developers: number,
    devSlots = 0,
    revSlots = 0,
  ): RunnerReport => ({
    herds: [
      {
        name: 'herd',
        capies: capies.slice(0, developers),
        boardSlots: devSlots,
      },
      { name: 'rev', capies: capies.slice(developers), boardSlots: revSlots },
    ],
  });

  it('keeps questions independent, accepts one answer and retries delivery after a restart', async () => {
    const { db, runner, inbox, store } = await setup();
    await runner.handleReport('host', heartbeat());
    const capy = (await runner.desired('host')).herds[0].capies[0];
    const request = {
      kind: 'form' as const,
      id: 'q1',
      title: 'Which?',
      fields: [
        {
          type: 'string' as const,
          key: 'pick',
          required: true,
          options: [{ label: 'First', value: 'a' }],
        },
      ],
    };
    const report = (pending?: (typeof request)[]) =>
      runner.handleReport(
        'host',
        heartbeat(
          [
            {
              ...capy,
              status: 'waiting-for-human',
              pending,
              execution: { id: capy.executionId!, state: 'running' },
            },
          ],
          0,
        ),
      );
    await report([request]);
    await report();
    const rows = () => listEscalations(db, { capyId: capy.capyId });
    const [item] = await rows();
    expect(item).toMatchObject({ status: 'assigned', category: 'question' });
    expect(
      (await store.read()).tasks.find(t => t.id === capy.taskId)?.statusReason,
    ).toBe('question');
    const deliver = jest
      .fn()
      .mockResolvedValueOnce('retry')
      .mockResolvedValue('accepted');
    const service = new Escalations(db, inbox, deliver);
    const reply = { kind: 'form' as const, id: 'q1', answer: { pick: 'a' } };
    await expect(
      service.answer(item.id, { ...reply, answer: { pick: 'other' } }, 'u'),
    ).rejects.toThrow('does not match');
    const attempts = await Promise.allSettled(
      ['alice', 'bob'].map(actor => service.answer(item.id, reply, actor)),
    );
    expect(attempts.map(a => a.status)).toEqual(['fulfilled', 'rejected']);
    await service.drain();
    expect((await rows())[0]).toMatchObject({
      status: 'answered',
      answeredBy: 'alice',
    });
    const restored = new Escalations(db, new ForemanInbox(db), deliver);
    await Promise.all([restored.drain(), restored.drain()]);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledWith('host', {
      capyId: capy.capyId,
      executionId: capy.executionId,
      answer: reply,
    });
    await report([request, { ...request, id: 'q2' }]);
    const history = await rows();
    expect(history).toHaveLength(2);
    expect(
      history.find(x => x.id === item.id)?.events.map(e => e.status),
    ).toEqual(['open', 'assigned', 'answered', 'resolved']);
    await report([]);
    expect((await rows()).find(x => x.request.id === 'q2')?.status).toBe(
      'canceled',
    );
  });

  it('reserves an outstanding offer, confirms readiness and acknowledges terminal execution', async () => {
    const { store, runner } = await setup();
    await runner.handleReport('host', heartbeat());
    const first = (await runner.desired('host')).herds[0].capies[0];
    expect(first).toMatchObject({
      board: true,
      capyId: expect.any(String),
      executionId: expect.any(String),
    });
    await runner.handleReport('host', heartbeat());
    expect((await runner.desired('host')).herds[0].capies).toEqual([first]);
    const report = {
      board: true as const,
      capyId: first.capyId!,
      name: first.name!,
      taskId: first.taskId,
      assignmentId: first.assignmentId,
      status: 'idle' as const,
      execution: null,
    };
    await runner.handleReport(
      'host',
      heartbeat([{ ...report, accepted: true }], 0),
    );
    expect((await store.read()).capies[0]).toMatchObject({
      status: 'provisioning',
      acceptedAt: expect.any(Date),
    });
    await runner.handleReport(
      'host',
      heartbeat(
        [
          {
            ...report,
            status: 'busy',
            execution: {
              id: first.executionId!,
              state: 'running',
            },
          },
        ],
        0,
      ),
    );
    expect((await store.read()).capies[0].status).toBe('busy');
    await runner.handleReport(
      'host',
      heartbeat(
        [
          {
            ...report,
            execution: {
              id: first.executionId!,
              state: 'succeeded',
            },
          },
        ],
        0,
      ),
    );
    const board = await store.read();
    expect(board.capies[0].status).toBe('idle');
    expect(board.executions![0]).toMatchObject({
      state: 'succeeded',
      endedAt: expect.any(Date),
    });
    expect(
      (await runner.desired('host')).herds[0].capies[0].executionId,
    ).toBeNull();
  });

  it('retires refused assignments and stops a late report', async () => {
    const { store, runner } = await setup();
    await runner.handleReport('host', heartbeat());
    const first = (await runner.desired('host')).herds[0].capies[0];
    const refusal = {
      board: true as const,
      capyId: first.capyId!,
      name: first.name!,
      taskId: first.taskId,
      assignmentId: first.assignmentId,
      status: 'idle' as const,
      execution: null,
      refusal: 'clone failed',
    };
    const stops = await runner.handleReport('host', heartbeat([refusal], 0));
    expect(stops.herds[0].capies[0]).toMatchObject({ status: 'retired' });
    const board = await store.read();
    expect(board.tasks.find(t => t.id === first.taskId)?.statusReason).toBe(
      'capy',
    );
    expect(board.executions![0].state).toBe('interrupted');
    const again = await runner.handleReport('host', heartbeat([refusal], 0));
    expect(again).toEqual(stops);
  });
  it('expires unanswered provisioning offers and stops a late acceptance', async () => {
    const { store, runner } = await setup({ acceptMs: -1, readyMs: 600_000 });
    await runner.handleReport('host', heartbeat());
    const first = (await runner.desired('host')).herds[0].capies[0];
    await runner.tick(60_000);
    expect((await store.read()).capies[0].status).toBe('retired');
    const stops = await runner.handleReport(
      'host',
      heartbeat(
        [
          {
            board: true,
            accepted: true,
            capyId: first.capyId!,
            name: first.name!,
            taskId: first.taskId,
            assignmentId: first.assignmentId,
            status: 'idle',
            execution: null,
          },
        ],
        0,
      ),
    );
    expect(stops.herds[0].capies[0]).toMatchObject({ status: 'retired' });
  });

  it('marks a missing active Capy as error', async () => {
    const { store, runner } = await setup();
    await runner.handleReport('host', heartbeat());
    const first = (await runner.desired('host')).herds[0].capies[0];
    await runner.handleReport(
      'host',
      heartbeat(
        [
          {
            board: true,
            capyId: first.capyId!,
            name: first.name!,
            taskId: first.taskId,
            assignmentId: first.assignmentId,
            status: 'busy',
            execution: {
              id: first.executionId!,
              state: 'running',
            },
          },
        ],
        0,
      ),
    );
    await runner.handleReport('host', heartbeat([], 0));
    const board = await store.read();
    expect(board.capies[0].status).toBe('error');
    expect(board.tasks.find(t => t.id === first.taskId)).toMatchObject({
      status: 'needs_human',
      statusReason: 'error',
    });
    expect((await runner.desired('host')).herds).toEqual([]);
  });

  it('records the heartbeat of the host and grants work only to herds of that host', async () => {
    const { runner, herds, store } = await setup();
    await herds.register('other', registration([{ name: 'foreign' }]));
    expect((await herds.host('host'))?.lastHeartbeatAt).toBeNull();
    // `foreign` belongs to another host: a report from `host` gets no work.
    const stops = await runner.handleReport('host', {
      herds: [{ name: 'foreign', boardSlots: 1, capies: [] }],
    });
    expect(stops.herds).toEqual([]);
    expect((await store.read()).capies).toEqual([]);
    expect((await herds.host('host'))?.lastHeartbeatAt).toBeInstanceOf(Date);
  });

  it('grants no work to a withdrawn herd', async () => {
    const { runner, herds, store } = await setup();
    await herds.register('host', registration([{ name: 'other-herd' }]));
    expect((await herds.herd('herd'))?.withdrawnAt).toBeInstanceOf(Date);
    await runner.handleReport('host', heartbeat());
    expect((await store.read()).capies).toEqual([]);
  });

  it('honors the runner switch independently of the operator switch', async () => {
    const { runner, herds, store } = await setup();
    const report = (enabled: boolean) => {
      const current = registration([{ name: 'herd' }]);
      return { ...current, herds: current.herds.map(h => ({ ...h, enabled })) };
    };
    await herds.register('host', report(false));
    await runner.handleReport('host', heartbeat());
    expect((await store.read()).capies).toEqual([]);
    expect((await herds.herd('herd'))?.enabled).toBe(true);

    await herds.register('host', report(true));
    await runner.handleReport('host', heartbeat());
    const first = (await runner.desired('host')).herds[0].capies[0];
    await herds.register('host', report(false));
    expect((await runner.desired('host')).herds[0].capies).toEqual([first]);
    expect(await runner.mayIssueToken('host', {
      assignmentId: first.assignmentId,
      capyId: first.capyId!,
      executionId: first.executionId!,
    })).toMatchObject({ ok: true });

    await herds.setEnabled('herd', 'herd', false);
    await herds.register('host', report(true));
    expect((await herds.herd('herd'))?.enabled).toBe(false);
    await runner.handleReport('host', heartbeat());
    expect((await store.read()).capies).toHaveLength(1);
  });

  it.each(['host', 'herd'] as const)(
    'pauses new assignments for a disabled %s and continues existing work',
    async kind => {
      const { runner, herds, store } = await setup();
      await herds.setEnabled(kind, kind, false);
      await runner.handleReport('host', heartbeat());
      expect((await store.read()).capies).toEqual([]);
      expect((await herds.host('host'))?.lastHeartbeatAt).toBeInstanceOf(Date);

      await herds.setEnabled(kind, kind, true);
      await runner.handleReport('host', heartbeat());
      const first = (await runner.desired('host')).herds[0].capies[0];
      await herds.setEnabled(kind, kind, false);
      expect((await runner.desired('host')).herds[0].capies).toEqual([first]);
      expect(
        await runner.mayIssueToken('host', {
          assignmentId: first.assignmentId,
          capyId: first.capyId!,
          executionId: first.executionId!,
        }),
      ).toMatchObject({ ok: true });

      const report = heartbeat([
        {
          board: true,
          name: first.name!,
          capyId: first.capyId!,
          assignmentId: first.assignmentId,
          taskId: first.taskId,
          status: 'idle',
          execution: { id: first.executionId!, state: 'succeeded' },
        },
      ]);
      expect(await runner.handleReport('host', report)).toEqual({
        type: 'desired',
        herds: [],
      });
      const paused = await store.read();
      expect(paused.capies).toHaveLength(1);
      expect(paused.capies[0].status).toBe('idle');
      expect(paused.executions![0].state).toBe('succeeded');
      expect(paused.assignments[0].endedAt).toBeNull();

      await herds.setEnabled(kind, kind, true);
      await runner.handleReport('host', report);
      expect((await store.read()).capies).toHaveLength(2);
    },
  );

  it('orders a switch between grants of successive slots', async () => {
    const { runner, herds, store } = await setup();
    const readHost = herds.host.bind(herds);
    let disabled: Promise<boolean> | undefined;
    jest.spyOn(herds, 'host').mockImplementationOnce(async name => {
      const current = await readHost(name);
      // Queue a switch while the first grant is in flight.
      disabled = herds.setEnabled('host', 'host', false);
      return current;
    });

    await runner.handleReport('host', heartbeat([], 2));
    await disabled;
    expect((await herds.host('host'))?.enabled).toBe(false);
    expect((await store.read()).capies).toHaveLength(1);
  });

  it('keeps an approved reviewer assigned while capacity is paused', async () => {
    const { runner, herds, inbox, store } = await setup();
    const config = twoHerds();
    config.herds[1].maxCapies = 1;
    config.herds[1].maxConcurrency = 1;
    await herds.register('host', config);
    await runner.handleReport('host', splitReport([], 2, 2));
    const report: RunnerReport['herds'][number]['capies'] = [];
    const finish = async () => {
      for (const offer of (await runner.desired('host')).herds.flatMap(
        h => h.capies,
      )) {
        if (!offer.executionId) continue;
        report.push({
          board: true,
          name: offer.name!,
          capyId: offer.capyId!,
          taskId: offer.taskId,
          assignmentId: offer.assignmentId,
          status: 'idle',
          execution: { id: offer.executionId, state: 'succeeded' },
        });
      }
      await runner.handleReport('host', splitReport(report, 2));
    };
    const observe = async (id: string, approvedIn?: string) => {
      const sha = 'a'.repeat(40);
      const result = await inbox.submit(board =>
        observeTask(board, {
          taskId: id,
          version: board.tasks.find(t => t.id === id)!.version,
          observation: {
            kind: 'confirmed',
            at: new Date(),
            pr: {
              number: id === 'one' ? 1 : 2,
              sha,
              url: 'https://example.org/pr',
              state: 'open',
            },
            ...(approvedIn
              ? {
                  verdict: {
                    executionId: approvedIn,
                    revision: sha,
                    decision: 'approved',
                    reviewId: '1',
                  },
                  review: {
                    decision: 'approved',
                    reviewers: [],
                    checks: [],
                    requests: [],
                  },
                }
              : {}),
          },
        }),
      );
      expect(result.ok).toBe(true);
    };
    await finish();
    await observe('one');
    await observe('two');
    await runner.handleReport('host', splitReport(report, 2, 0, 1));
    await finish();
    const reviewer = report[2];
    await observe(reviewer.taskId, reviewer.execution!.id);
    expect(
      (await store.read()).tasks.find(t => t.id === reviewer.taskId)
        ?.statusReason,
    ).toBe('merge');
    for (const kind of ['host', 'herd'] as const) {
      await herds.setEnabled(kind, kind === 'host' ? 'host' : 'rev', false);
      await runner.handleReport('host', splitReport(report, 2));
      expect(
        (await store.read()).capies.find(c => c.capyId === reviewer.capyId)
          ?.status,
      ).toBe('idle');
      await herds.setEnabled(kind, kind === 'host' ? 'host' : 'rev', true);
    }
    await runner.handleReport('host', splitReport(report, 2));
    expect(
      (await store.read()).capies.find(c => c.capyId === reviewer.capyId)
        ?.status,
    ).toBe('retired');
  });

  it('marks silent hosts offline on tick', async () => {
    const { runner, herds, store } = await setup();
    await runner.handleReport('host', heartbeat());
    const first = (await runner.desired('host')).herds[0].capies[0];
    await runner.handleReport(
      'host',
      heartbeat(
        [
          {
            board: true,
            capyId: first.capyId!,
            name: first.name!,
            taskId: first.taskId,
            assignmentId: first.assignmentId,
            status: 'busy',
            execution: { id: first.executionId!, state: 'running' },
          },
        ],
        0,
      ),
    );
    await herds.recordHeartbeat('host', new Date(Date.now() - 120_000));
    await runner.tick(30_000);
    expect((await store.read()).capies[0].status).toBe('offline');
  });

  describe('mayIssueToken', () => {
    const ask = async (
      change: Record<string, unknown> = {},
      request: Record<string, unknown> = {},
      host = 'host',
    ) => {
      const ctx = await setup();
      await ctx.runner.handleReport('host', heartbeat());
      const offer = (await ctx.runner.desired('host')).herds[0].capies[0];
      if (change.capy) {
        await ctx
          .db('board_capies')
          .where({ capy_id: offer.capyId })
          .update(change.capy as object);
      }
      if (change.assignmentEnded) {
        await ctx
          .db('board_assignments')
          .where({ id: offer.assignmentId })
          .update({ ended_at: new Date(), end_reason: 'x' });
      }
      const decision = await ctx.runner.mayIssueToken(host, {
        assignmentId: offer.assignmentId,
        executionId: offer.executionId!,
        capyId: offer.capyId!,
        ...request,
      });
      return { decision, offer, ...ctx };
    };

    it('allows the assigned execution during provisioning', async () => {
      const { decision } = await ask();
      expect(decision).toEqual({
        ok: true,
        role: 'developer',
        repo: 'acme/repo',
      });
    });

    it.each([
      ['retired', { capy: { status: 'retired' } }],
      ['offline', { capy: { status: 'offline' } }],
      ['error', { capy: { status: 'error' } }],
      ['retired at', { capy: { retired_at: new Date() } }],
      ['ended assignment', { assignmentEnded: true }],
      ['another capy host', { capy: { host: 'other' } }],
      ['another capy herd', { capy: { herd: 'other' } }],
    ])(
      'denies an inactive or mismatched board Capy: %s',
      async (_n, change) => {
        const { decision } = await ask(change);
        expect(decision.ok).toBe(false);
      },
    );

    it('denies a host that is not the host of the herd', async () => {
      const { decision } = await ask({}, {}, 'other');
      expect(decision.ok).toBe(false);
    });

    it('denies a herd that moved to another host', async () => {
      const ctx = await setup();
      await ctx.runner.handleReport('host', heartbeat());
      const offer = (await ctx.runner.desired('host')).herds[0].capies[0];
      await ctx.db('herds').update({ host: 'other' });
      const decision = await ctx.runner.mayIssueToken('host', {
        assignmentId: offer.assignmentId,
        executionId: offer.executionId!,
        capyId: offer.capyId!,
      });
      expect(decision).toMatchObject({
        ok: false,
        reason: 'The assignment belongs to another host',
      });
    });

    it('denies another Capy id and a stale or missing execution', async () => {
      expect((await ask({}, { capyId: 'other' })).decision.ok).toBe(false);
      expect((await ask({}, { capyId: undefined })).decision.ok).toBe(false);
      expect((await ask({}, { executionId: 'old' })).decision.ok).toBe(false);
    });

    it('denies an assignment that is not on the board', async () => {
      const { decision } = await ask({}, { assignmentId: 'unknown' });
      expect(decision).toEqual({
        ok: false,
        reason: 'The assignment is not on the board',
      });
    });
  });
});

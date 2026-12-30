import { withdraw, acceptPlan } from './commands';
import {
  continueStep,
  dispatchCapy,
  nextStepFor,
  observeTask,
  releaseSlot,
  reportBoardExecution,
  workingIn,
} from './dispatch';
import {
  acceptCapy,
  AssignCapy,
  expireProvisioning,
  markHostOffline,
  NAME_REUSE_AFTER_MS,
  reconcileHostReport,
  refuseCapy,
  reportCapyStatus,
} from './execution';
import { capyName } from './names';
import { causeKey, openStepOf } from '../workflow/state';
import type { PullRequestObservation, Verdict } from '../workflow/types';
import { developmentV4 } from '../workflow/workflows';
import { Board, BoardChanges, CommandResult } from './types';

const T0 = new Date('2026-12-20T10:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const human = { kind: 'human' as const, id: 'user:default/anna' };
const A = 'a'.repeat(40);
const empty: Board = {
  goals: [],
  tasks: [],
  dependencies: [],
  assignments: [],
  capies: [],
  workflows: [developmentV4],
};

const apply = (board: Board, changes: BoardChanges): Board => {
  const merge = <T>(
    base: T[] = [],
    changed: T[] = [],
    id: (x: T) => string,
  ) => [
    ...base.map(x => changed.find(c => id(c) === id(x)) ?? x),
    ...changed.filter(c => !base.some(x => id(x) === id(c))),
  ];
  return {
    executions: merge(board.executions, changes.executions, e => e.id),
    goals: merge(board.goals, changes.goals, n => n.id),
    tasks: merge(board.tasks, changes.tasks, t => t.id),
    dependencies: [...board.dependencies, ...changes.dependencies],
    assignments: merge(board.assignments, changes.assignments, a => a.id),
    capies: merge(board.capies, changes.capies, c => c.capyId),
    runs: merge(board.runs, changes.runs, s => s.id),
    steps: merge(board.steps, changes.steps, s => s.id),
    causes: merge(board.causes, changes.causes, causeKey),
    workflows: board.workflows,
  };
};
const ok = <T extends object>(board: Board, result: CommandResult<T>) => {
  if (!result.ok) throw new Error(JSON.stringify(result.rejections));
  return apply(board, result.changes);
};
const codes = (result: CommandResult<object>) =>
  result.ok ? [] : result.rejections.map(r => r.code);
const task = (b: Board, id = 't') => b.tasks.find(t => t.id === id)!;
const capy = (b: Board, id: string) => b.capies.find(c => c.capyId === id)!;
const assignment = (b: Board, id: string) =>
  b.assignments.find(a => a.id === id)!;
const step = (b: Board, id = 't') => openStepOf(b, id)!;
const run = (b: Board, id: string) => b.executions!.find(e => e.id === id)!;

/** Accepts a goal with these tasks in acme/api; all of them are ready. */
const accept = (board: Board, goalId: string, ...taskIds: string[]) =>
  ok(
    board,
    acceptPlan(
      board,
      {
        goal: { id: goalId, title: goalId, description: '' },
        tasks: taskIds.map(id => ({
          id,
          title: id,
          description: '',
          repo: 'acme/api',
          baseBranch: 'main',
        })),
        dependencies: [],
      },
      { repoProblems: () => [] },
      { kind: 'planner' },
    ),
  );
const readyBoard = () => accept(empty, 'n', 't');

/** Gives the open step of a task to a new Capy; its first run is `run-<id>`. */
const dispatch = (
  b: Board,
  id: string,
  {
    now = T0,
    taskId = 't',
    ...extra
  }: Partial<AssignCapy> & { now?: Date } = {},
) =>
  dispatchCapy(
    b,
    {
      stepId: step(b, taskId).id,
      version: task(b, taskId).version,
      herd: 'herd-a',
      host: 'host-a',
      assignmentId: `as-${id}`,
      capyId: id,
      name: `name-${id}`,
      executionId: `run-${id}`,
      ...extra,
    },
    now,
  );
const report = (
  b: Board,
  id: string,
  state: 'running' | 'succeeded' | 'failed' | 'interrupted',
  now: Date,
  executionId = `run-${id}`,
) =>
  reportBoardExecution(
    b,
    { capyId: id, executionId, state, status: 'busy', error: undefined },
    now,
  );
const start = (b: Board, id: string, now: Date, taskId = 't') => {
  let next = ok(b, dispatch(b, id, { now, taskId }));
  next = ok(next, acceptCapy(next, { capyId: id }, now));
  next = ok(next, reportCapyStatus(next, { capyId: id, status: 'busy' }, now));
  return ok(next, report(next, id, 'running', now));
};
const provisioning = () => ok(readyBoard(), dispatch(readyBoard(), 'dev'));
/** Task `t` with DEV Capy `dev` confirmed and at work. */
const devBusy = () => start(readyBoard(), 'dev', at(30));

const observe = (
  b: Board,
  now: Date,
  over: Partial<Extract<PullRequestObservation, { kind: 'confirmed' }>> = {},
  taskId = 't',
) =>
  ok(
    b,
    observeTask(
      b,
      {
        taskId,
        version: task(b, taskId).version,
        observation: {
          kind: 'confirmed',
          at: now,
          pr: {
            number: 1,
            sha: A,
            url: 'https://example.org/1',
            state: 'open',
          },
          review: {
            decision: 'approved',
            reviewers: [],
            checks: [],
            requests: [],
          },
          ...over,
        },
      },
      now,
    ),
  );
/** DEV published commit `a`; the first review waits for a REV. */
const reviewReady = () => {
  const b = devBusy();
  return observe(ok(b, report(b, 'dev', 'succeeded', at(40))), at(41));
};
/** REV has finished the first review. */
const reviewed = (decision: Verdict['decision']) => {
  let b = start(reviewReady(), 'rev', at(50));
  b = ok(b, report(b, 'rev', 'succeeded', at(60)));
  return observe(b, at(61), {
    verdict: {
      executionId: 'run-rev',
      revision: A,
      decision,
      reviewId: 'r1',
      feedback: 'why',
    },
  });
};

describe('dispatchCapy', () => {
  it('creates the assignment, its Capy in provisioning and the order in one change', () => {
    const result = dispatch(readyBoard(), 'dev', { name: 'niechciana-anna' });
    const b = ok(readyBoard(), result);
    expect(assignment(b, 'as-dev')).toMatchObject({
      role: 'developer',
      herd: 'herd-a',
      startedAt: T0,
      endedAt: null,
    });
    expect(capy(b, 'dev')).toMatchObject({
      name: 'niechciana-anna',
      status: 'provisioning',
      acceptedAt: null,
    });
    expect(run(b, 'run-dev')).toMatchObject({
      stepId: step(b).id,
      state: 'pending',
      prompt: expect.stringContaining('niechciana-anna'),
    });
    expect(step(b)).toMatchObject({
      state: 'active',
      assignmentId: 'as-dev',
      startedAt: null,
    });
    // Nobody works yet.
    expect(task(b).statusReason).toBe('capy');
    expect(b.goals[0].status).toBe('in_progress');
    expect(result.ok && result.changes.events.map(e => e.kind)).toEqual([
      'assignment.created',
      'step.changed',
    ]);
    const working = devBusy();
    expect(task(working).status).toBe('in_progress');
    expect(working.goals[0].status).toBe('in_progress');
    expect(step(working).startedAt).toEqual(at(30));
  });

  it('gives a step to the role it requires and to one Capy only', () => {
    const b = readyBoard();
    expect(nextStepFor(b, 'developer')?.taskId).toBe('t');
    expect(nextStepFor(b, 'reviewer')).toBeUndefined();
    expect(nextStepFor(b, null)).toBeUndefined();
    expect(nextStepFor(b, 'developer', new Set(['t']))).toBeUndefined();
    expect(codes(dispatch(provisioning(), 'dev2'))).toEqual(['step_not_ready']);
    const review = reviewReady();
    expect(nextStepFor(review, 'developer')).toBeUndefined();
    expect(nextStepFor(review, 'reviewer')?.definition).toBe('review');
    expect(ok(review, dispatch(review, 'rev')).assignments[1].role).toBe(
      'reviewer',
    );
  });

  it('rejects a stale version and a name in use', () => {
    expect(codes(dispatch(readyBoard(), 'x', { version: 99 }))).toEqual([
      'stale_version',
    ]);
    expect(codes(dispatch(reviewReady(), 'rev', { name: 'name-dev' }))).toEqual(
      ['name_taken'],
    );
  });

  it('hands out the step that has waited longest', () => {
    let b = accept(readyBoard(), 'n2', 'later');
    b.steps![0].readyAt = at(10);
    b.steps![1].readyAt = at(5);
    expect(nextStepFor(b, 'developer')?.taskId).toBe('later');
    b = ok(b, dispatch(b, 'dev', { taskId: 'later' }));
    expect(nextStepFor(b, 'developer')?.taskId).toBe('t');
  });
});

describe('provisioning', () => {
  it('is accepted, then confirmed by busy', () => {
    let b = ok(
      provisioning(),
      acceptCapy(provisioning(), { capyId: 'dev' }, at(2)),
    );
    expect(capy(b, 'dev')).toMatchObject({
      status: 'provisioning',
      acceptedAt: at(2),
    });
    b = ok(b, reportCapyStatus(b, { capyId: 'dev', status: 'busy' }, at(90)));
    expect(capy(b, 'dev')).toMatchObject({
      status: 'busy',
      statusChangedAt: at(90),
    });
  });

  it('is confirmed only by busy; anything else is a refusal', () => {
    expect(
      codes(
        reportCapyStatus(
          provisioning(),
          { capyId: 'dev', status: 'error' },
          at(5),
        ),
      ),
    ).toEqual(['not_confirmed']);
  });

  it('a refusal ends the assignment, retires the Capy and puts the step back', () => {
    const b = ok(
      provisioning(),
      refuseCapy(
        provisioning(),
        { capyId: 'dev', reason: 'DEV branch already exists on origin' },
        at(5),
      ),
    );
    expect(assignment(b, 'as-dev')).toMatchObject({
      endedAt: at(5),
      endReason: 'provisioning_failed: DEV branch already exists on origin',
    });
    expect(capy(b, 'dev')).toMatchObject({
      status: 'retired',
      retiredAt: at(5),
    });
    expect(run(b, 'run-dev').state).toBe('interrupted');
    expect(step(b)).toMatchObject({
      state: 'ready',
      assignmentId: null,
      iteration: 1,
    });
    expect(task(b).statusReason).toBe('capy');
    expect(b.goals[0].status).toBe('in_progress');
    // Another herd may take it; it is a new attempt of the same step.
    const again = ok(b, dispatch(b, 'dev2', { herd: 'herd-b', now: at(6) }));
    expect(run(again, 'run-dev2').stepId).toBe(step(b).id);
  });

  it('fails when not accepted or not ready in time', () => {
    const limits = { acceptMs: 10_000, readyMs: 600_000 };
    const quiet = provisioning();
    const later = (b: Board, now: Date) =>
      ok(b, expireProvisioning(b, limits, now));
    expect(capy(later(quiet, at(9)), 'dev').status).toBe('provisioning');
    expect(step(later(quiet, at(11))).state).toBe('ready');

    const accepted = ok(quiet, acceptCapy(quiet, { capyId: 'dev' }, at(3)));
    expect(capy(later(accepted, at(300)), 'dev').status).toBe('provisioning');
    expect(assignment(later(accepted, at(601)), 'as-dev').endReason).toBe(
      'provisioning_failed: not ready in time',
    );
  });

  it('a failed reviewer leaves the review ready and the DEV assigned', () => {
    let b = ok(reviewReady(), dispatch(reviewReady(), 'rev', { now: at(50) }));
    b = ok(b, refuseCapy(b, { capyId: 'rev', reason: 'no slot' }, at(51)));
    expect(step(b)).toMatchObject({ definition: 'review', state: 'ready' });
    expect(task(b).statusReason).toBe('capy');
    expect(b.goals[0].status).toBe('in_progress');
    expect(assignment(b, 'as-dev').endedAt).toBeNull();
    expect(nextStepFor(b, 'reviewer')).toBeDefined();
  });
});

describe('status of the task', () => {
  it('follows the Capy that works on the step', () => {
    let b = devBusy();
    const say = (
      status: Parameters<typeof reportCapyStatus>[1]['status'],
      waitingFor?: 'question' | 'permission',
    ) => {
      b = ok(
        b,
        reportCapyStatus(b, { capyId: 'dev', status, waitingFor }, at(50)),
      );
      return [task(b).status, task(b).statusReason];
    };
    expect(say('waiting_for_human', 'permission')).toEqual([
      'needs_human',
      'permission',
    ]);
    expect(say('busy')).toEqual(['in_progress', null]);
    expect(say('waiting_for_quota')).toEqual(['waiting', 'quota']);
    expect(say('waiting_for_retry')).toEqual(['waiting', 'retry']);
    expect(say('error')).toEqual(['needs_human', 'error']);
  });

  it('ignores Capies the step does not wait for', () => {
    let b = start(reviewReady(), 'rev', at(50));
    b = ok(b, markHostOffline(b, { host: 'host-a' }, at(60)));
    expect(task(b).statusReason).toBe('host_offline');
    b = ok(b, reportCapyStatus(b, { capyId: 'rev', status: 'busy' }, at(61)));
    expect(capy(b, 'dev').status).toBe('offline');
    expect(task(b).status).toBe('in_progress');
  });

  it('blocks a step whose Capy is on an offline host, before and during work', () => {
    let b = devBusy();
    b = ok(b, markHostOffline(b, { host: 'host-a' }, at(100)));
    expect(capy(b, 'dev').status).toBe('offline');
    expect(task(b)).toMatchObject({
      status: 'waiting',
      statusReason: 'host_offline',
    });
    b = ok(b, reportCapyStatus(b, { capyId: 'dev', status: 'busy' }, at(200)));
    expect(task(b).status).toBe('in_progress');

    b = reviewed('changes_requested');
    expect(step(b).definition).toBe('fix');
    b = ok(b, markHostOffline(b, { host: 'host-a' }, at(100)));
    expect(task(b)).toMatchObject({
      status: 'waiting',
      statusReason: 'host_offline',
    });
    // Nothing is ordered until the host is back.
    expect(
      continueStep(b, { herd: 'herd-a', maxConcurrency: 9, executionId: 'x' })
        .ok,
    ).toBe(false);
    b = ok(b, report(b, 'dev', 'succeeded', at(110)));
    expect(task(b).statusReason).toBe('capy');
  });

  it('fails Capies in provisioning when their host goes offline', () => {
    const b = ok(
      provisioning(),
      markHostOffline(provisioning(), { host: 'host-a' }, at(3)),
    );
    expect(task(b).statusReason).toBe('capy');
    expect(assignment(b, 'as-dev').endReason).toBe(
      'provisioning_failed: host offline',
    );
  });
});

describe('continueStep', () => {
  const next = (b: Board, maxConcurrency = 1, herd = 'herd-a') =>
    continueStep(b, { herd, maxConcurrency, executionId: 'next' }, at(70));

  it('returns the step to the Capy it belongs to', () => {
    const b = reviewed('changes_requested');
    expect(step(b)).toMatchObject({ assignmentId: 'as-dev', state: 'ready' });
    // Nobody else can take it.
    expect(nextStepFor(b, 'developer')).toBeUndefined();
    expect(next(b, 1, 'herd-b').ok).toBe(false);
    const after = ok(b, next(b));
    expect(run(after, 'next')).toMatchObject({
      assignmentId: 'as-dev',
      state: 'pending',
      prompt: expect.stringContaining('why'),
    });
    expect(task(after).statusReason).toBe('capy');
    // The order takes a place before the runner confirms it.
    expect(workingIn(after, 'herd-a')).toBe(1);
    const working = ok(after, report(after, 'dev', 'running', at(71), 'next'));
    expect(task(working).status).toBe('in_progress');
  });

  it('waits for a place in the herd', () => {
    let b = accept(reviewed('changes_requested'), 'n2', 'other');
    b = start(b, 'dev2', at(65), 'other');
    expect(next(b).ok).toBe(false);
    expect(next(b, 2).ok).toBe(true);
    // A Capy that waits for a human does not take a place.
    b = ok(
      b,
      reportCapyStatus(
        b,
        { capyId: 'dev2', status: 'waiting_for_human', waitingFor: 'question' },
        at(66),
      ),
    );
    expect(next(b).ok).toBe(true);
  });
});

describe('releaseSlot', () => {
  const release = (
    b: Board,
    {
      maxCapies = 2,
      idle = ['rev', 'dev'],
      role = 'reviewer',
    }: { maxCapies?: number; idle?: string[]; role?: string } = {},
  ) =>
    ok(
      b,
      releaseSlot(
        b,
        {
          host: 'host-a',
          herd: 'herd-a',
          role,
          maxCapies,
          idleIds: new Set(idle),
          excluded: new Set(),
        },
        at(101),
      ),
    );
  /** An approved change, and a review that waits for a REV. */
  const pressed = () => {
    const b = reviewed('approved');
    const waiting = accept(b, 'n2', 'other');
    Object.assign(step(waiting, 'other'), {
      definition: 'review',
      input: { pullRequest: 2, revision: A },
    });
    return waiting;
  };

  it('gives away the place of an idle REV of an approved change', () => {
    const b = pressed();
    expect(task(b).statusReason).toBe('merge');
    const after = release(b);
    expect(assignment(after, 'as-rev').endReason).toBe('review_capacity');
    expect(capy(after, 'rev').status).toBe('retired');
    expect(capy(after, 'dev').status).toBe('idle');
    // The verdict stays, and a new commit gets a new REV.
    expect(task(observe(after, at(102))).statusReason).toBe('merge');
    const changed = observe(after, at(103), {
      pr: {
        number: 1,
        sha: 'b'.repeat(40),
        url: 'https://example.org/1',
        state: 'open',
      },
    });
    expect(step(changed)).toMatchObject({
      definition: 'review',
      assignmentId: null,
    });
  });

  it.each([
    ['there is room', {}, { maxCapies: 3 }],
    ['the runner does not see it idle', {}, { idle: ['dev'] }],
    ['people have not approved', { statusReason: 'pr_review' }, {}],
    ['only DEVs are needed', {}, { role: 'developer' }],
  ] as const)('keeps everyone when %s', (_name, change, options) => {
    const b = pressed();
    Object.assign(task(b), change);
    expect(release(b, options as {}).assignments).toEqual(b.assignments);
  });

  it('keeps everyone when nothing waits', () => {
    const b = reviewed('approved');
    expect(release(b)).toEqual({ ...b });
  });
});

describe('reportBoardExecution', () => {
  it('does not settle the next attempt with a late report of the last one', () => {
    let b = reviewed('changes_requested');
    b = ok(
      b,
      continueStep(
        b,
        { herd: 'herd-a', maxConcurrency: 1, executionId: 'fix' },
        at(70),
      ),
    );
    const late = report(b, 'dev', 'failed', at(71));
    expect(late.ok && late.changes.executions).toBeUndefined();
    expect(step(ok(b, late))).toMatchObject({ state: 'active' });
    expect(codes(report(b, 'rev', 'failed', at(71), 'fix'))).toEqual([
      'unknown_execution',
    ]);
  });

  it('keeps an explanation that comes after the result', () => {
    const b = ok(devBusy(), report(devBusy(), 'dev', 'succeeded', at(40)));
    const later = ok(
      b,
      reportBoardExecution(
        b,
        {
          capyId: 'dev',
          executionId: 'run-dev',
          state: 'succeeded',
          status: 'idle',
          refusalReason: ' Not needed ',
        },
        at(41),
      ),
    );
    expect(run(later, 'run-dev').refusalReason).toBe('Not needed');
    expect(step(later).state).toBe('settling');
  });
});

describe('finishing a task', () => {
  const cancel = (b: Board) =>
    withdraw(
      b,
      {
        item: { kind: 'task', id: 't' },
        version: task(b).version,
        as: 'canceled',
      },
      human,
      at(70),
    );

  it('ends its step, assignments and Capies, whatever ends it', () => {
    const merged = observe(devBusy(), at(60), {
      pr: {
        number: 1,
        sha: A,
        url: 'https://example.org/1',
        state: 'merged',
      },
    });
    expect(assignment(merged, 'as-dev')).toMatchObject({
      endedAt: at(60),
      endReason: 'task done',
    });
    expect(capy(merged, 'dev').status).toBe('retired');

    const canceled = ok(devBusy(), cancel(devBusy()));
    expect(assignment(canceled, 'as-dev').endReason).toBe('task canceled');
    expect(run(canceled, 'run-dev').state).toBe('interrupted');
    expect(canceled.steps![0]).toMatchObject({
      state: 'canceled',
      endReason: 'task canceled',
    });
    expect(capy(canceled, 'dev')).toMatchObject({
      status: 'retired',
      retiredAt: at(70),
    });
  });

  it('rejects reports for a retired Capy', () => {
    const b = ok(devBusy(), cancel(devBusy()));
    expect(
      codes(reportCapyStatus(b, { capyId: 'dev', status: 'busy' }, at(80))),
    ).toEqual(['retired']);
    expect(codes(report(b, 'dev', 'succeeded', at(80)))).toEqual([
      'unknown_execution',
    ]);
  });
});

describe('capyName', () => {
  it('gives a free pair, then adds a number once pairs keep colliding', () => {
    expect(
      capyName(
        () => false,
        () => 0,
      ),
    ).toBe('dziwna-anna');
    const name = capyName(
      n => !/-\d+$/.test(n),
      () => 0.5,
    );
    expect(name).toMatch(/^[a-z]+-[a-z]+-\d+$/);
  });

  it('is free again ten minutes after its Capy retired', () => {
    const b = devBusy();
    const canceled = ok(
      b,
      withdraw(
        b,
        {
          item: { kind: 'task', id: 't' },
          version: task(b).version,
          as: 'canceled',
        },
        human,
        at(100),
      ),
    );
    const next = accept(canceled, 'n2', 't2');
    const reuse = (seconds: number) =>
      codes(
        dispatch(next, 'x', {
          taskId: 't2',
          name: 'name-dev',
          now: at(seconds),
        }),
      );
    expect(reuse(100 + 60)).toEqual(['name_taken']);
    expect(reuse(100 + NAME_REUSE_AFTER_MS / 1000 + 1)).toEqual([]);
  });
});

describe('reconcileHostReport', () => {
  const reconcile = (b: Board, capyIds: string[], now = at(60)) =>
    reconcileHostReport(b, { host: 'host-a', capyIds }, now);

  it('stops a Capy whose work went elsewhere while its host was away', () => {
    let b = ok(
      provisioning(),
      markHostOffline(provisioning(), { host: 'host-a' }, at(5)),
    );
    b = ok(b, dispatch(b, 'dev2', { herd: 'herd-b', host: 'host-b' }));
    const result = reconcile(b, ['dev', 'unknown']);
    expect(result.ok && result.stop).toEqual(['dev', 'unknown']);
    expect(result.ok && result.changes.events).toEqual([]);
  });

  it('fails the attempt of a Capy the host does not know any more', () => {
    const result = reconcile(devBusy(), []);
    const after = ok(devBusy(), result);
    expect(capy(after, 'dev').status).toBe('error');
    expect(run(after, 'run-dev')).toMatchObject({
      state: 'failed',
      error: 'missing from host report',
    });
    expect(step(after)).toMatchObject({
      state: 'waiting_for_human',
      problem: 'failed',
    });
    expect(task(after)).toMatchObject({
      status: 'needs_human',
      statusReason: 'error',
    });
    expect(result.ok && result.changes.events[0].data).toMatchObject({
      reason: 'missing from host report',
    });
  });

  it('gives a missing Capy its waiting order instead of an error', () => {
    let b = reviewed('changes_requested');
    const status = () => capy(ok(b, reconcile(b, ['rev'])), 'dev').status;
    expect(status()).toBe('idle');
    b = ok(
      b,
      continueStep(b, {
        herd: 'herd-a',
        maxConcurrency: 1,
        executionId: 'fix',
      }),
    );
    expect(status()).toBe('idle');
  });

  it('lets a Capy in provisioning be missing until its limits pass, and keeps reported ones', () => {
    const missing = reconcile(provisioning(), [], at(3));
    expect(missing.ok && missing.changes.capies).toEqual([]);
    const fine = reconcile(devBusy(), ['dev']);
    expect(fine.ok && [fine.stop, fine.changes.capies]).toEqual([[], []]);
  });
});

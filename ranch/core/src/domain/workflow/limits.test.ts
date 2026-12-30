import { refreshReadiness, withdraw } from '../board/commands';
import type { Board } from '../board/types';
import { parallelRuns } from './limits';
import { restartTask } from './restart';
import { A, Sim } from './sim';
import { runsOf } from './state';

const human = { kind: 'human' as const, id: 'anna' };

/** Three independent tasks, of which only some may run at once. */
const limited = (limits: Board['limits'], ids = ['t', 'u', 'v']) => {
  const s = new Sim(
    Object.fromEntries(ids.map(id => [id, []])),
    undefined,
    undefined,
    limits,
  );
  return s;
};
const statuses = (s: Sim) =>
  Object.fromEntries(s.board.tasks.map(t => [t.id, t.status]));
const cancel = (s: Sim, id: string, as: 'canceled' | 'failed' = 'canceled') =>
  s.command((board, now) =>
    withdraw(
      board,
      {
        item: { kind: 'task', id },
        version: board.tasks.find(t => t.id === id)!.version,
        as,
      },
      human,
      now,
    ),
  );
const restart = (s: Sim, taskId: string) =>
  s.command((board, now) =>
    restartTask(
      board,
      { taskId, version: board.tasks.find(t => t.id === taskId)!.version },
      human,
      now,
    ),
  );

describe('the limit of parallel runs', () => {
  it('keeps tasks ready until a run ends', () => {
    const s = limited({ default: 1 });
    expect(statuses(s)).toEqual({ t: 'waiting', u: 'ready', v: 'ready' });
    expect(runsOf(s.board, 'u')).toEqual([]);
    expect(s.board.tasks[1]).toMatchObject({
      statusReason: null,
      waitingOn: null,
    });
    s.develop(A);
    s.sees(A, { state: 'merged' });
    expect(statuses(s)).toEqual({ t: 'done', u: 'waiting', v: 'ready' });
  });

  it('counts a run that waits for a person', () => {
    const s = limited({ default: 1 }, ['t', 'u']);
    s.develop(A);
    s.review(A, 'approved');
    expect(statuses(s)).toEqual({ t: 'needs_human', u: 'ready' });
  });

  it('gives the place of a canceled or failed run to the next task', () => {
    const s = limited({ default: 1 });
    expect(cancel(s, 't')).toEqual([]);
    expect(statuses(s)).toEqual({ t: 'canceled', u: 'waiting', v: 'ready' });
    expect(cancel(s, 'u', 'failed')).toEqual([]);
    expect(statuses(s)).toEqual({ t: 'canceled', u: 'failed', v: 'waiting' });
  });

  it('has a limit for each workflow', () => {
    const s = limited({ default: 1, development: 2 });
    expect(statuses(s)).toEqual({ t: 'waiting', u: 'waiting', v: 'ready' });
    expect(parallelRuns(s.board)).toContainEqual({
      workflow: 'development',
      title: 'Development',
      running: 2,
      limit: 2,
    });
    expect(parallelRuns(s.board)).toContainEqual(
      expect.objectContaining({ workflow: 'second_opinion', limit: 1 }),
    );
  });

  it('starts waiting tasks once the limit is raised, and stops none when it is lowered', () => {
    const s = limited({ default: 1 });
    s.board.limits = { default: 3 };
    s.command(board => refreshReadiness(board));
    expect(statuses(s)).toEqual({ t: 'waiting', u: 'waiting', v: 'waiting' });
    s.board.limits = { default: 1 };
    s.command(board => refreshReadiness(board));
    cancel(s, 't');
    expect(statuses(s)).toEqual({
      t: 'canceled',
      u: 'waiting',
      v: 'waiting',
    });
  });

  it('keeps the place of a restarted run, but a finished task has to queue', () => {
    const s = limited({ default: 1 }, ['t', 'u']);
    restart(s, 't');
    expect(statuses(s)).toEqual({ t: 'waiting', u: 'ready' });
    cancel(s, 't');
    restart(s, 't');
    expect(statuses(s)).toEqual({ t: 'ready', u: 'waiting' });
  });

  it('takes a task back to planned when its dependency starts again', () => {
    const s = new Sim({ t: [], u: ['t'], v: [] }, undefined, undefined, {
      default: 1,
    });
    cancel(s, 'v');
    s.develop(A);
    s.sees(A, { state: 'merged' });
    // `u` took the place; when `t` starts again, `u` waits for it.
    expect(statuses(s).u).toBe('waiting');
    s.board.limits = { default: 2 };
    restart(s, 't');
    s.command(board => refreshReadiness(board));
    expect(s.board.tasks.find(x => x.id === 'u')).toMatchObject({
      status: 'waiting',
      statusReason: 'dependency',
      waitingOn: 'task:t',
    });
  });
});

describe('a task a person calls failed', () => {
  it('unlocks nothing, tells the Ranch Planner and can be started again', () => {
    const s = new Sim({ t: [], next: ['t'] });
    expect(cancel(s, 't')).toEqual(['has_dependents']);
    let effects: unknown;
    s.command((board, now) => {
      const result = withdraw(
        board,
        {
          item: { kind: 'task', id: 't' },
          version: s.task.version,
          as: 'failed',
        },
        human,
        now,
      );
      effects = result.ok && result.changes.effects;
      return result;
    });
    expect(statuses(s)).toEqual({ t: 'failed', next: 'planned' });
    expect(effects).toEqual([
      expect.objectContaining({
        type: 'notify_planner',
        dependents: [{ kind: 'task', id: 'next' }],
      }),
    ]);
    expect(runsOf(s.board, 't')[0].state).toBe('failed');
    expect(restart(s, 't')).toEqual([]);
    expect(s.task.status).toBe('waiting');
  });

  it('is not for goals', () => {
    const s = new Sim();
    expect(
      s.command((board, now) =>
        withdraw(
          board,
          {
            item: { kind: 'goal', id: 'n' },
            version: board.goals[0].version,
            as: 'failed',
          },
          human,
          now,
        ),
      ),
    ).toEqual(['not_a_task']);
  });
});

it('does not restart a task that another one replaced', () => {
  const s = limited(undefined, ['t', 'u']);
  s.command((board, now) =>
    withdraw(
      board,
      {
        item: { kind: 'task', id: 't' },
        version: s.task.version,
        as: 'superseded',
        supersededBy: 'u',
      },
      human,
      now,
    ),
  );
  expect(s.task).toMatchObject({
    status: 'canceled',
    statusReason: 'superseded',
    supersededBy: 'u',
  });
  expect(restart(s, 't')).toEqual(['not_restartable']);
});

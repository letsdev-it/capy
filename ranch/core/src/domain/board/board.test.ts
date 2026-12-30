import {
  acceptPlan,
  PlanEnvironment,
  PlanInput,
  refreshReadiness,
  withdraw,
} from './commands';
import { findCycle } from './graph';
import { dispatchCapy, nextStepFor, observeTask } from './dispatch';
import { Board, BoardChanges, CommandResult, Dependency } from './types';

const planner = { kind: 'planner' as const };
const foreman = { kind: 'foreman' as const };
const human = { kind: 'human' as const, id: 'user:default/anna' };
const env: PlanEnvironment = { repoProblems: () => [] };
const empty: Board = {
  goals: [],
  tasks: [],
  dependencies: [],
  assignments: [],
  capies: [],
};

const task = (id: string, repo: string | null = 'acme/api') => ({
  id,
  title: id,
  description: '',
  repo,
  baseBranch: 'main',
});
const plan = (
  goalId: string,
  taskIds: string[],
  dependencies: Dependency[] = [],
): PlanInput => ({
  goal: { id: goalId, title: goalId, description: '' },
  tasks: taskIds.map(id => task(id)),
  dependencies,
});
const dep = (
  dependent: [string, string],
  prerequisite: [string, string],
): Dependency => ({
  dependent: { kind: dependent[0] as 'goal' | 'task', id: dependent[1] },
  prerequisite: {
    kind: prerequisite[0] as 'goal' | 'task',
    id: prerequisite[1],
  },
});

/** Applies accepted changes, as the backend would in its transaction. */
const apply = (board: Board, changes: BoardChanges): Board => {
  const merge = <T>(base: T[], changed: T[], id: (x: T) => string) => [
    ...base.map(x => changed.find(c => id(c) === id(x)) ?? x),
    ...changed.filter(c => !base.some(x => id(x) === id(c))),
  ];
  return {
    goals: merge(board.goals, changes.goals, n => n.id),
    tasks: merge(board.tasks, changes.tasks, t => t.id),
    dependencies: [...board.dependencies, ...changes.dependencies],
    assignments: merge(board.assignments, changes.assignments, a => a.id),
    capies: merge(board.capies, changes.capies, c => c.capyId),
    runs: merge(board.runs ?? [], changes.runs ?? [], x => x.id),
    steps: merge(board.steps ?? [], changes.steps ?? [], x => x.id),
  };
};
const ok = <T extends object>(board: Board, result: CommandResult<T>) => {
  if (!result.ok) throw new Error(JSON.stringify(result.rejections));
  return apply(board, result.changes);
};
const codes = (result: CommandResult<object>) =>
  result.ok ? [] : result.rejections.map(r => r.code);
const status = (board: Board, id: string) =>
  board.tasks.find(t => t.id === id)?.status;
const goalStatus = (board: Board, id: string) =>
  board.goals.find(n => n.id === id)?.status;
const version = (board: Board, id: string) =>
  board.tasks.find(t => t.id === id)!.version;

describe('acceptPlan', () => {
  it('puts the goal and all its tasks on the board, ready where nothing blocks them', () => {
    const result = acceptPlan(
      empty,
      plan('status', ['api', 'gui'], [dep(['task', 'gui'], ['task', 'api'])]),
      env,
      planner,
    );
    const board = ok(empty, result);
    expect(goalStatus(board, 'status')).toBe('in_progress');
    expect(status(board, 'api')).toBe('waiting');
    expect(status(board, 'gui')).toBe('planned');
    expect(result.ok && result.changes.events.map(e => e.kind)).toEqual([
      'goal.accepted',
      'step.opened',
      'task.status_changed',
      'goal.status_changed',
    ]);
  });

  it('rejects the whole plan with every reason and changes nothing', () => {
    const result = acceptPlan(
      empty,
      {
        goal: { id: 'n', title: 'n', description: '' },
        tasks: [task('a', null), task('b', 'acme/legacy'), task('b')],
        dependencies: [dep(['task', 'a'], ['task', 'missing'])],
      },
      {
        repoProblems: repo =>
          repo === 'acme/legacy' ? ['no Git integration'] : [],
      },
      planner,
    );
    expect(codes(result).sort()).toEqual([
      'duplicate_id',
      'missing_repo',
      'repo_not_executable',
      'unknown_prerequisite',
    ]);
  });

  it('rejects an empty goal, a cycle and dependencies of items outside the plan', () => {
    expect(codes(acceptPlan(empty, plan('n', []), env, planner))).toEqual([
      'empty_goal',
    ]);
    expect(
      codes(
        acceptPlan(
          empty,
          plan(
            'n',
            ['a', 'b'],
            [
              dep(['task', 'a'], ['task', 'b']),
              dep(['task', 'b'], ['task', 'a']),
            ],
          ),
          env,
          planner,
        ),
      ),
    ).toEqual(['cycle']);
    const board = ok(
      empty,
      acceptPlan(empty, plan('first', ['x']), env, planner),
    );
    expect(
      codes(
        acceptPlan(
          board,
          plan('second', ['y'], [dep(['task', 'x'], ['task', 'y'])]),
          env,
          planner,
        ),
      ),
    ).toEqual(['foreign_dependent']);
  });

  it('rejects a dependency on withdrawn work', () => {
    let board = ok(empty, acceptPlan(empty, plan('old', ['o']), env, planner));
    board = ok(
      board,
      withdraw(
        board,
        { item: { kind: 'goal', id: 'old' }, version: 1, as: 'canceled' },
        human,
      ),
    );
    expect(
      codes(
        acceptPlan(
          board,
          plan('new', ['n'], [dep(['goal', 'new'], ['goal', 'old'])]),
          env,
          planner,
        ),
      ),
    ).toEqual(['withdrawn_prerequisite']);
  });
});

describe('dependencies of any kind', () => {
  // goal B depends on task A1 of goal A; goal C depends on the whole of goal A.
  const setup = () => {
    let board = ok(
      empty,
      acceptPlan(empty, plan('A', ['A1', 'A2']), env, planner),
    );
    board = ok(
      board,
      acceptPlan(
        board,
        plan('B', ['B1'], [dep(['goal', 'B'], ['task', 'A1'])]),
        env,
        planner,
      ),
    );
    return ok(
      board,
      acceptPlan(
        board,
        plan('C', ['C1'], [dep(['task', 'C1'], ['goal', 'A'])]),
        env,
        planner,
      ),
    );
  };
  /** People merge the change of a task. */
  const finish = (board: Board, id: string) =>
    ok(
      board,
      observeTask(board, {
        taskId: id,
        version: version(board, id),
        observation: {
          kind: 'confirmed',
          at: new Date(),
          pr: {
            number: 1,
            sha: 'a',
            url: 'https://example.org/1',
            state: 'merged',
          },
        },
      }),
    );

  it('starts dependents only when their prerequisites are finished', () => {
    let board = setup();
    expect([status(board, 'B1'), status(board, 'C1')]).toEqual([
      'planned',
      'planned',
    ]);
    board = finish(board, 'A1');
    expect([status(board, 'B1'), status(board, 'C1')]).toEqual([
      'waiting',
      'planned',
    ]);
    board = finish(board, 'A2');
    expect(goalStatus(board, 'A')).toBe('done');
    expect(status(board, 'C1')).toBe('waiting');
  });

  it('gives no work of a task whose dependencies are not finished', () => {
    const board = setup();
    const ready = new Set(['A1', 'A2']);
    expect(board.steps!.map(x => x.taskId).sort()).toEqual([...ready]);
    expect(nextStepFor(board, 'developer', ready)).toBeUndefined();
    // Even if a step were there, it would not be handed out.
    const early = { ...board.steps![0], id: 'B1:1', taskId: 'B1' };
    const forced = { ...board, steps: [...board.steps!, early] };
    expect(nextStepFor(forced, 'developer', ready)).toBeUndefined();
    expect(
      codes(
        dispatchCapy(forced, {
          stepId: 'B1:1',
          version: version(board, 'B1'),
          herd: 'herd',
          host: 'host',
          assignmentId: 'as',
          capyId: 'c',
          name: 'c',
          executionId: 'e',
        }),
      ),
    ).toEqual(['step_not_ready']);
  });

  it('checks readiness again without doing anything twice', () => {
    const board = setup();
    const again = refreshReadiness(board);
    expect(again.ok && again.changes.tasks).toEqual([]);
    // An event that got lost: the tasks are there, but nothing was started.
    const lost = {
      ...board,
      steps: [],
      runs: [],
      tasks: board.tasks.map(t => ({ ...t, status: 'planned' as const })),
    };
    expect(ok(lost, refreshReadiness(lost)).steps).toHaveLength(2);
  });

  it('detects cycles through goals and their tasks', () => {
    expect(
      findCycle(
        [{ id: 'A' }],
        [{ id: 'A1', goalId: 'A' }],
        [dep(['goal', 'A'], ['task', 'A1'])],
      ),
    ).not.toBeNull();
    expect(
      findCycle(
        [{ id: 'A' }],
        [{ id: 'A1', goalId: 'A' }],
        [dep(['task', 'A1'], ['goal', 'A'])],
      ),
    ).not.toBeNull();
    expect(
      findCycle(
        [{ id: 'A' }, { id: 'B' }],
        [
          { id: 'A1', goalId: 'A' },
          { id: 'B1', goalId: 'B' },
        ],
        [
          dep(['goal', 'B'], ['task', 'A1']),
          dep(['task', 'A1'], ['goal', 'B']),
        ],
      ),
    ).not.toBeNull();
    expect(
      findCycle(
        [{ id: 'A' }, { id: 'B' }],
        [
          { id: 'A1', goalId: 'A' },
          { id: 'B1', goalId: 'B' },
        ],
        [dep(['goal', 'B'], ['task', 'A1'])],
      ),
    ).toBeNull();
  });

  it('refuses to withdraw work another active goal depends on, naming it', () => {
    const board = setup();
    const result = withdraw(
      board,
      { item: { kind: 'goal', id: 'A' }, version: 1, as: 'canceled' },
      human,
    );
    expect(codes(result)).toEqual(['has_dependents']);
    expect(!result.ok && result.rejections[0].message).toMatch(
      /goal B.*task C1|task C1.*goal B/,
    );
    expect(
      codes(
        withdraw(
          board,
          {
            item: { kind: 'task', id: 'A1' },
            version: version(board, 'A1'),
            as: 'canceled',
          },
          foreman,
        ),
      ),
    ).toEqual(['has_dependents']);
  });
});

describe('withdraw', () => {
  it('supersedes a whole goal with its tasks, keeping the successor link on the goal', () => {
    let board = ok(
      empty,
      acceptPlan(empty, plan('d30', ['t30']), env, planner),
    );
    board = ok(board, acceptPlan(board, plan('d35', ['t35']), env, planner));
    const result = withdraw(
      board,
      {
        item: { kind: 'goal', id: 'd30' },
        version: 1,
        as: 'superseded',
        supersededBy: 'd35',
        reason: '35 days replaces 30',
      },
      planner,
    );
    board = ok(board, result);
    expect(board.goals.find(n => n.id === 'd30')).toMatchObject({
      status: 'superseded',
      supersededBy: 'd35',
      version: 2,
    });
    expect(board.tasks.find(t => t.id === 't30')).toMatchObject({
      status: 'canceled',
      statusReason: 'superseded',
    });
    expect(
      result.ok && result.changes.events.every(e => e.actor.kind === 'planner'),
    ).toBe(true);
  });

  it('needs an existing successor to supersede and an active item to withdraw', () => {
    let board = ok(empty, acceptPlan(empty, plan('n', ['t']), env, planner));
    expect(
      codes(
        withdraw(
          board,
          {
            item: { kind: 'task', id: 't' },
            version: version(board, 't'),
            as: 'superseded',
          },
          foreman,
        ),
      ),
    ).toEqual(['missing_successor']);
    board = ok(
      board,
      withdraw(
        board,
        {
          item: { kind: 'task', id: 't' },
          version: version(board, 't'),
          as: 'canceled',
        },
        human,
      ),
    );
    expect(goalStatus(board, 'n')).toBe('canceled');
    expect(
      codes(
        withdraw(
          board,
          {
            item: { kind: 'task', id: 't' },
            version: version(board, 't'),
            as: 'canceled',
          },
          human,
        ),
      ),
    ).toEqual(['not_active']);
  });
});

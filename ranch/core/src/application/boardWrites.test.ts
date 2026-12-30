import knex, { Knex } from 'knex';
import {
  acceptCapy,
  acceptPlan,
  dispatchCapy,
  Board,
  CommandResult,
  confirmNoChange,
  EVIDENCE_LIMIT_MS,
  observeTask,
  refreshReadiness,
  reportBoardExecution,
  PlanEnvironment,
  PlanInput,
  reportCapyStatus,
} from '../domain';
import { listEvents, readBoard } from '../store/read';
import { migrate } from '../store/migrate';
import { applyChanges, BoardConflictError } from '../store/write';
import { ForemanInbox } from './foremanInbox';

jest.setTimeout(60_000);

const planner = { kind: 'planner' as const };
const env: PlanEnvironment = { repoProblems: () => [] };
const plan = (goalId: string, taskIds: string[]): PlanInput => ({
  goal: { id: goalId, title: `Goal ${goalId}`, description: 'why' },
  tasks: taskIds.map(id => ({
    id,
    title: id,
    description: `do ${id}`,
    repo: 'acme/api',
    baseBranch: 'main',
  })),
  dependencies:
    taskIds.length > 1
      ? [
          {
            dependent: { kind: 'task', id: taskIds[1] },
            prerequisite: { kind: 'task', id: taskIds[0] },
          },
        ]
      : [],
});
const find = <T extends { id: string }>(items: T[], id: string) =>
  items.find(i => i.id === id)!;

/** Writes of the board: read, atomic apply, commands through the Ranch Foreman inbox. */
class BoardStore {
  private readonly inbox: ForemanInbox;
  constructor(private readonly db: Knex) {
    this.inbox = new ForemanInbox(db);
  }
  read() {
    return readBoard(this.db);
  }
  apply(changes: Parameters<typeof applyChanges>[1]) {
    return applyChanges(this.db, changes);
  }
  execute<T extends object>(command: (b: Board) => CommandResult<T>) {
    return this.inbox.submit(command);
  }
  listEvents(item: Parameters<typeof listEvents>[1]) {
    return listEvents(this.db, item);
  }
}

describe('board writes', () => {
  const open: Knex[] = [];
  afterAll(async () => {
    await Promise.all(open.map(db => db.destroy()));
  });
  const setup = async () => {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    open.push(db);
    await migrate(db);
    const store = new BoardStore(db);
    return { db, store };
  };
  const events = (db: Awaited<ReturnType<typeof setup>>['db'], id: string) =>
    db('board_task_events').where({ item_id: id }).orderBy('id');
  const must = async (store: BoardStore, board: (b: Board) => any) => {
    const result = await store.execute(board);
    if (!result.ok) throw new Error(JSON.stringify(result.rejections));
    return result;
  };

  it('creates the tables and migrating twice is harmless', async () => {
    const { db } = await setup();
    for (const t of [
      'board_goals',
      'board_tasks',
      'board_dependencies',
      'board_assignments',
      'board_capies',
      'board_executions',
      'board_human_requests',
      'board_task_events',
    ]) {
      expect(await db.schema.hasTable(t)).toBe(true);
    }
    await migrate(db);
    expect(await db.schema.hasTable('board_tasks')).toBe(true);
  });

  it('persists an accepted plan and reads it back', async () => {
    const { db, store } = await setup();
    await must(store, b =>
      acceptPlan(b, plan('n1', ['t1', 't2']), env, planner),
    );
    const board = await store.read();
    expect(board.goals).toEqual([
      {
        id: 'n1',
        title: 'Goal n1',
        description: 'why',
        status: 'in_progress',
        supersededBy: null,
        version: expect.any(Number),
      },
    ]);
    expect(board.tasks.map(t => t.id).sort()).toEqual(['t1', 't2']);
    const t1 = find(board.tasks, 't1');
    expect(t1).toMatchObject({
      goalId: 'n1',
      repo: 'acme/api',
      baseBranch: 'main',
      status: 'waiting',
      statusReason: 'capy',
      waitingOn: 'role:developer',
      outcome: null,
      supersededBy: null,
    });
    expect(find(board.tasks, 't2').status).toBe('planned');
    expect(board.dependencies).toEqual([
      {
        dependent: { kind: 'task', id: 't2' },
        prerequisite: { kind: 'task', id: 't1' },
      },
    ]);
    const row = await db('board_tasks').where({ id: 't1' }).first();
    expect(row.category).toBe('in_progress');
    expect((await events(db, 'n1')).length).toBeGreaterThan(0);
    const accepted = (await events(db, 'n1'))[0];
    expect(accepted).toMatchObject({
      item_kind: 'goal',
      kind: 'goal.accepted',
      actor_kind: 'planner',
      actor_id: null,
      version: 1,
    });
    expect(JSON.parse(accepted.data)).toEqual(expect.any(Object));
  });

  it('runs a full flow through the store', async () => {
    const { db, store } = await setup();
    const t0 = new Date('2026-12-20T10:00:00Z');
    await must(store, b => acceptPlan(b, plan('n1', ['t1']), env, planner));

    await must(store, b =>
      dispatchCapy(
        b,
        {
          stepId: 't1:1',
          executionId: 'e1',
          version: find(b.tasks, 't1').version,
          herd: 'herd-a',
          host: 'host-a',
          assignmentId: 'a1',
          capyId: 'c1',
          name: 'Bobr',
        },
        t0,
      ),
    );
    await must(store, b => acceptCapy(b, { capyId: 'c1' }, t0));
    await must(store, b =>
      reportCapyStatus(b, { capyId: 'c1', status: 'busy' }, t0),
    );
    const report = (state: 'running' | 'succeeded') =>
      must(store, b =>
        reportBoardExecution(
          b,
          { capyId: 'c1', executionId: 'e1', state, status: 'busy' },
          t0,
        ),
      );
    await report('running');
    let board = await store.read();
    expect(find(board.tasks, 't1').status).toBe('in_progress');
    expect(board.capies[0]).toMatchObject({
      capyId: 'c1',
      status: 'busy',
      waitingFor: null,
      retiredAt: null,
    });
    expect(board.capies[0].acceptedAt).toBeInstanceOf(Date);
    expect(board.assignments[0].startedAt).toEqual(t0);
    expect(board.assignments[0].endedAt).toBeNull();

    await report('succeeded');
    const missing = (ms: number) => ({
      kind: 'missing' as const,
      at: new Date(t0.getTime() + ms),
    });
    for (const ms of [0, EVIDENCE_LIMIT_MS]) {
      await must(store, b =>
        observeTask(b, {
          taskId: 't1',
          version: find(b.tasks, 't1').version,
          observation: missing(ms),
        }),
      );
    }
    await must(store, b =>
      confirmNoChange(
        b,
        {
          taskId: 't1',
          version: find(b.tasks, 't1').version,
          stepId: 't1:1',
          observation: missing(EVIDENCE_LIMIT_MS),
        },
        { kind: 'human', id: 'user:default/anna' },
        missing(EVIDENCE_LIMIT_MS).at,
      ),
    );
    board = await store.read();
    expect(find(board.tasks, 't1')).toMatchObject({
      status: 'done',
      outcome: 'no_change',
    });
    expect(find(board.goals, 'n1').status).toBe('done');
    expect(board.assignments[0].endedAt).toBeInstanceOf(Date);
    expect(board.assignments[0].endReason).toBe('task done');
    expect(board.capies[0].status).toBe('retired');
    expect(board.capies[0].retiredAt).toBeInstanceOf(Date);

    const statuses = (await events(db, 't1'))
      .filter(e => e.kind === 'task.status_changed')
      .map(e => `${e.from_status}>${e.to_status}`);
    expect(statuses.slice(-3)).toEqual([
      'in_progress>waiting',
      'waiting>needs_human',
      'needs_human>done',
    ]);
    const log = await events(db, 't1');
    expect(log.map(e => e.id)).toEqual(
      [...log.map(e => e.id)].sort((a, b) => a - b),
    );
    expect(log.map(e => e.kind)).toEqual(
      expect.arrayContaining([
        'assignment.created',
        'capy.status_changed',
        'human.decided',
        'assignment.ended',
      ]),
    );
    const last = log.filter(e => e.kind === 'task.status_changed').pop()!;
    expect(last.version).toBe(find(board.tasks, 't1').version);
  });

  it('rejects a stale write and writes nothing of it', async () => {
    const { db, store } = await setup();
    await must(store, b => acceptPlan(b, plan('n1', ['t1']), env, planner));
    const old = await store.read();
    const stale = refreshReadiness({
      ...old,
      steps: [],
      runs: [],
      tasks: old.tasks.map(t => ({ ...t, status: 'planned' })),
    });
    expect(stale.ok).toBe(true);
    if (!stale.ok) return;

    // Someone else gets there first.
    await must(store, b =>
      dispatchCapy(b, {
        stepId: 't1:1',
        executionId: 'e1',
        version: find(b.tasks, 't1').version,
        herd: 'h',
        host: 'host',
        assignmentId: 'a1',
        capyId: 'c1',
        name: 'Bobr',
      }),
    );
    const eventsBefore = await db('board_task_events').count({ n: '*' });
    const before = await store.read();

    const extra = {
      ...stale.changes,
      assignments: [
        {
          id: 'stale-a',
          taskId: 't1',
          role: 'reviewer',
          herd: 'h',
          startedAt: new Date(),
          endedAt: null,
          endReason: null,
        },
      ],
    };
    await expect(store.apply(extra)).rejects.toBeInstanceOf(BoardConflictError);
    expect(await store.read()).toEqual(before);
    expect(await db('board_task_events').count({ n: '*' })).toEqual(
      eventsBefore,
    );
    expect(await db('board_assignments').where({ id: 'stale-a' })).toEqual([]);
  });

  it('writes nothing for a rejected command', async () => {
    const { db, store } = await setup();
    const result = await store.execute(b =>
      acceptPlan(b, { ...plan('n1', ['t1']), tasks: [] }, env, planner),
    );
    expect(result.ok).toBe(false);
    expect((await store.read()).goals).toEqual([]);
    expect(await db('board_task_events').count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  it('lists the events of one item in order', async () => {
    const { store } = await setup();
    await must(store, b =>
      acceptPlan(b, plan('n1', ['t1', 't2']), env, planner),
    );
    const goal = await store.listEvents({ kind: 'goal', id: 'n1' });
    expect(goal).toEqual([
      expect.objectContaining({
        itemKind: 'goal',
        itemId: 'n1',
        kind: 'goal.accepted',
        actor: { kind: 'planner', id: null },
        data: expect.any(Object),
        createdAt: expect.any(Date),
      }),
      expect.objectContaining({ from: 'planned', to: 'in_progress' }),
    ]);
    const ids = (await store.listEvents({ kind: 'task', id: 't1' })).map(
      e => e.id,
    );
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(await store.listEvents({ kind: 'task', id: 'nope' })).toEqual([]);
  });
});

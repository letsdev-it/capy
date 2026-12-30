import knex, { type Knex } from 'knex';
import {
  type Escalation,
  openEscalation,
  transition,
} from '../domain/escalation';
import type { BoardChanges } from '../domain';
import { migrate } from './migrate';
import { getEscalation, listEscalations } from './read';
import { applyChanges, saveEscalation } from './write';

const now = new Date('2026-12-21T10:00:00Z');
const later = new Date('2026-12-21T10:01:00Z');
const open = (id: string, executionId: string, at = now): Escalation =>
  openEscalation(
    {
      id,
      taskId: 'task',
      assignmentId: 'assignment',
      capyId: 'capy',
      executionId,
      request: {
        kind: 'permission',
        id: 'request',
        action: 'read',
        resources: [],
      },
    },
    at.toISOString(),
  );
const empty: BoardChanges = {
  goals: [],
  tasks: [],
  dependencies: [],
  assignments: [],
  capies: [],
  executions: [],
  events: [],
};

describe('escalation storage', () => {
  let db: Knex;
  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await migrate(db);
  });
  afterEach(() => db.destroy());

  it('records history, filters chronologically and checks versions and request identity', async () => {
    const first = open('first', 'execution');
    const second = open('second', 'another', later);
    await saveEscalation(db, second);
    await saveEscalation(db, first);
    expect(await getEscalation(db, first.id)).toEqual(first);
    expect(
      await listEscalations(db, {
        taskId: 'task',
        capyId: 'capy',
        status: 'assigned',
      }),
    ).toEqual([first, second]);
    expect(await listEscalations(db, { executionId: 'another' })).toEqual([
      second,
    ]);
    await expect(
      saveEscalation(db, { ...first, id: 'duplicate' }),
    ).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_UNIQUE' });
    expect(await getEscalation(db, 'duplicate')).toBeUndefined();
    const answered = {
      ...transition(first, 'answered', 'human', later.toISOString()),
      answer: {
        kind: 'permission' as const,
        id: 'request',
        decision: 'once' as const,
      },
      answeredBy: 'human',
    };
    await saveEscalation(db, answered);
    await expect(saveEscalation(db, answered)).rejects.toThrow(
      'Escalation has changed',
    );
    expect(await getEscalation(db, first.id)).toEqual(answered);
    expect(await listEscalations(db, { status: 'assigned' })).toEqual([second]);
  });

  it('cancels assigned requests when executions or assignments end, preserving answered requests', async () => {
    const first = open('first', 'execution');
    const another = open('another', 'other');
    const answered = transition(
      open('answered', 'answer-execution'),
      'answered',
      'human',
      later.toISOString(),
    );
    await saveEscalation(db, first);
    await saveEscalation(db, another);
    await saveEscalation(db, open('answered', 'answer-execution'));
    await saveEscalation(db, answered);
    await applyChanges(
      db,
      {
        ...empty,
        executions: [
          {
            id: 'execution',
            assignmentId: 'assignment',
            state: 'failed',
            revision: null,
            error: 'failed',
            startedAt: now,
            endedAt: later,
          },
        ],
      },
      later,
    );
    expect(await getEscalation(db, first.id)).toEqual(
      transition(first, 'canceled', 'foreman', later.toISOString()),
    );
    expect(await getEscalation(db, another.id)).toEqual(another);
    await applyChanges(
      db,
      {
        ...empty,
        assignments: [
          {
            id: 'assignment',
            taskId: 'task',
            role: 'developer',
            herd: 'herd',
            startedAt: now,
            endedAt: later,
            endReason: 'canceled',
          },
        ],
      },
      later,
    );
    expect(await getEscalation(db, another.id)).toEqual(
      transition(another, 'canceled', 'foreman', later.toISOString()),
    );
    expect(await getEscalation(db, answered.id)).toEqual(answered);
  });

  it('runs the callback in the board transaction even with no board edits', async () => {
    const item = open('first', 'execution');
    await expect(
      applyChanges(db, empty, now, async trx => {
        await saveEscalation(trx, item);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await getEscalation(db, item.id)).toBeUndefined();
    await applyChanges(db, empty, now, trx => saveEscalation(trx, item));
    expect(await getEscalation(db, item.id)).toEqual(item);
  });
});

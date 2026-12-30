import type { Knex } from 'knex';
import { acceptPlan, Board, withdraw, PlanEnvironment } from '../domain';
import { memoryDatabase } from '../testUtils';
import { readBoard } from '../store/read';
import { BoardConflictError } from '../store/write';
import { ForemanInbox } from './foremanInbox';

jest.setTimeout(60_000);

const env: PlanEnvironment = { repoProblems: () => [] };
const planner = { kind: 'planner' as const };
const accept = (board: Board, goalId: string, tasks = [`${goalId}-t`]) =>
  acceptPlan(
    board,
    {
      goal: { id: goalId, title: goalId, description: 'why' },
      tasks: tasks.map(id => ({
        id,
        title: id,
        description: 'do',
        repo: 'acme/api',
        baseBranch: 'main',
      })),
      dependencies: [],
    },
    env,
    planner,
  );

describe('ForemanInbox', () => {
  let db: Knex;
  beforeEach(async () => {
    db = await memoryDatabase();
  });
  afterEach(() => db.destroy());

  it('writes an accepted command and resolves with its result', async () => {
    const inbox = new ForemanInbox(db);
    const result = await inbox.submit(b => accept(b, 'n1'));
    expect(result.ok).toBe(true);
    expect((await readBoard(db)).tasks.map(t => t.id)).toEqual(['n1-t']);
  });

  it('resolves a rejected command with reasons and writes nothing', async () => {
    const inbox = new ForemanInbox(db);
    const result = await inbox.submit(b => accept(b, 'n1', []));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.rejections.length).toBeGreaterThan(0);
    expect((await readBoard(db)).goals).toEqual([]);
  });

  it('runs concurrent commands one after another', async () => {
    const inbox = new ForemanInbox(db);
    const log: string[] = [];
    const results = await Promise.all([
      inbox.submit(b => {
        log.push(`a sees ${b.goals.length}`);
        return accept(b, 'a');
      }),
      inbox.submit(b => {
        // Starts only after the first command was validated and written.
        log.push(`b sees ${b.goals.map(n => n.id)}`);
        return accept(b, 'b');
      }),
      inbox.submit(b => {
        log.push(`c sees ${b.goals.map(n => n.id)}`);
        return accept(b, 'c');
      }),
    ]);
    expect(results.every(r => r.ok)).toBe(true);
    expect(log).toEqual(['a sees 0', 'b sees a', 'c sees a,b']);
  });

  it('keeps the queue going after a command that throws', async () => {
    const inbox = new ForemanInbox(db);
    const failing = inbox.submit(() => {
      throw new Error('boom');
    });
    const next = inbox.submit(b => accept(b, 'n'));
    await expect(failing).rejects.toThrow('boom');
    expect((await next).ok).toBe(true);
  });

  it('runs other operations in the same queue', async () => {
    const inbox = new ForemanInbox(db);
    const log: string[] = [];
    await Promise.all([
      inbox.submit(b => {
        log.push('command');
        return accept(b, 'n');
      }),
      inbox.run(async () => {
        log.push(`run sees ${(await readBoard(db)).goals.length}`);
      }),
    ]);
    expect(log).toEqual(['command', 'run sees 1']);
  });

  describe('conflicts', () => {
    const move = (b: Board) => {
      const task = b.tasks.find(t => t.id === 't1')!;
      return withdraw(
        b,
        {
          item: { kind: 'task', id: 't1' },
          version: task.version,
          as: 'canceled',
        },
        planner,
      );
    };

    it('reads again and runs the command again', async () => {
      const inbox = new ForemanInbox(db);
      await inbox.submit(b => accept(b, 'n1', ['t1']));
      let calls = 0;
      const result = await inbox.submit(b => {
        calls++;
        if (calls === 1) {
          // Changes built on a version that is no longer current.
          const task = b.tasks[0];
          return {
            ok: true as const,
            changes: {
              goals: [],
              tasks: [{ ...task, version: task.version + 5 }],
              dependencies: [],
              assignments: [],
              capies: [],
              events: [],
            },
          };
        }
        return move(b);
      });
      expect(result.ok).toBe(true);
      expect(calls).toBe(2);
      const task = (await readBoard(db)).tasks[0];
      expect(task).toMatchObject({ status: 'canceled', version: 2 });
    });

    it('gives up after the retries are used', async () => {
      const inbox = new ForemanInbox(db, { retries: 2 });
      await inbox.submit(b => accept(b, 'n1', ['t1']));
      const attempts = jest.fn();
      await expect(
        inbox.submit(b => {
          attempts();
          const task = b.tasks[0];
          return {
            ok: true as const,
            changes: {
              goals: [],
              tasks: [{ ...task, version: task.version + 5 }],
              dependencies: [],
              assignments: [],
              capies: [],
              events: [],
            },
          };
        }),
      ).rejects.toBeInstanceOf(BoardConflictError);
      expect(attempts).toHaveBeenCalledTimes(3);
    });
  });
});

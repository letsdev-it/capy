import type { Knex } from 'knex';
import {
  acceptPlan,
  answerQuestion,
  parseWorkflow,
  restartTask,
} from '../domain';
import { memoryDatabase, publish } from '../testUtils';
import { up } from '../store/migrations/20261224000012_notices';
import { readBoard } from '../store/read';
import { ForemanInbox } from './foremanInbox';
import { readInbox, readNotices as markRead } from './notices';

jest.setTimeout(60_000);

const ada = { kind: 'human' as const, id: 'ada' };
const human = (title: string, question: string, next: object) => ({
  type: 'human',
  version: 1,
  title,
  config: { question, answer: { type: 'boolean' }, comment: 'none' },
  next,
});

describe('notices for people', () => {
  let db: Knex;
  let inbox: ForemanInbox;
  beforeEach(async () => {
    db = await memoryDatabase();
    inbox = new ForemanInbox(db);
    await publish(
      db,
      parseWorkflow({
        id: 'ask',
        version: 1,
        format: 2,
        title: 'Ask',
        start: 'first',
        blocks: {
          first: human('First', 'Begin?', { yes: 'second', no: 'bad' }),
          second: human('Second', 'Really?', { yes: 'done', no: 'bad' }),
          done: {
            type: 'end',
            version: 2,
            title: 'Done',
            config: { status: 'done' },
            next: {},
          },
          bad: {
            type: 'end',
            version: 2,
            title: 'Bad',
            config: { status: 'failed' },
            next: {},
          },
        },
        triggers: [],
      }),
    );
    await inbox.submit(b =>
      acceptPlan(
        b,
        {
          goal: { id: 'n', title: 'Goal', description: '' },
          tasks: [
            {
              id: 't',
              title: 'Task',
              description: '',
              repo: null,
              workflowId: 'ask',
            } as any,
          ],
          dependencies: [],
        },
        { repoProblems: () => [] },
        { kind: 'planner' },
      ),
    );
  });
  afterEach(() => db.destroy());

  const answer = async (value: boolean) => {
    const { tasks, steps } = await readBoard(db);
    const result = await inbox.submit(b =>
      answerQuestion(
        b,
        {
          taskId: 't',
          version: tasks[0].version,
          stepId: steps!.at(-1)!.id,
          value,
        },
        ada,
      ),
    );
    expect(result.ok).toBe(true);
  };
  const seen = async () =>
    (await readInbox(db)).map(
      i => `${i.category} ${i.reason} ${i.detail} ${i.open ? 'open' : 'over'}`,
    );

  it('asks until it is answered, and tells one question from the next', async () => {
    expect((await readInbox(db))[0]).toMatchObject({
      taskId: 't',
      title: 'Task',
      goalTitle: 'Goal',
      category: 'question',
      detail: 'Begin?',
      open: true,
    });
    await answer(true);
    const now = await seen();
    expect(now[0]).toMatch(/^question \w+ Really\? open$/);
    expect(now[1]).toMatch(/^question \w+ Begin\? over$/);
    expect(now).toHaveLength(2);
  });

  it('adds nothing when nothing has changed for people', async () => {
    await inbox.submit(b => ({
      ok: true,
      changes: {
        goals: [],
        tasks: [{ ...b.tasks[0], version: b.tasks[0].version + 1 }],
        dependencies: [],
        assignments: [],
        capies: [],
        events: [],
      },
    }));
    expect(await seen()).toHaveLength(1);
  });

  it('keeps a result until it is read, and requests until they are met', async () => {
    const [{ id: request }] = await readInbox(db);
    await markRead(db, [request]);
    expect((await readInbox(db))[0].open).toBe(true);
    await answer(false);
    const [result] = await readInbox(db);
    expect(result).toMatchObject({ category: 'result', reason: 'failed' });
    expect(result.open).toBe(true);
    await markRead(db, [result.id]);
    expect((await readInbox(db)).every(i => !i.open)).toBe(true);
  });

  it('drops a result when the task is started again', async () => {
    await answer(false);
    await inbox.submit(b =>
      restartTask(b, { taskId: 't', version: b.tasks[0].version }, ada),
    );
    const open = (await readInbox(db)).filter(i => i.open);
    expect(open.map(i => i.category)).toEqual(['question']);
  });

  it('writes neither the change nor the notice when one of them fails', async () => {
    await db.schema.dropTable('board_notices');
    // Not `toThrow`: the error is made by a native module that all files of a
    // worker share, so it may not be an `Error` of this one.
    await expect(answer(false)).rejects.toMatchObject({
      message: expect.stringContaining('board_notices'),
    });
    expect((await readBoard(db)).tasks[0].status).toBe('needs_human');
  });

  it('begins with the tasks that wait already', async () => {
    await db.schema.dropTable('board_notices');
    await up(db);
    expect(await readInbox(db)).toMatchObject([{ taskId: 't', open: true }]);
  });
});

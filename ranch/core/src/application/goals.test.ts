import type { Knex } from 'knex';
import { readBoard } from '../store/read';
import { memoryDatabase } from '../testUtils';
import { ForemanInbox } from './foremanInbox';
import { Goals } from './goals';

describe('Goals', () => {
  let db: Knex;
  beforeEach(async () => {
    db = await memoryDatabase();
  });
  afterEach(async () => {
    await db.destroy();
  });

  const setup = () =>
    new Goals({
      knex: db,
      inbox: new ForemanInbox(db),
      environment: async () => ({ repoProblems: () => [] }),
    });

  const request = {
    title: 'Review the shop',
    requestId: 'shop/review',
    planning: { workflow: 'plan_without_code' },
  };

  it('replays a committed request from another inbox and scopes keys to the user', async () => {
    const first = await setup().create(request, 'user:default/ada');
    expect(first.result?.ok).toBe(true);
    const replay = await setup().create(request, 'user:default/ada');
    expect(replay).toMatchObject({
      goalId: first.goalId,
      taskIds: first.taskIds,
      replayed: true,
    });
    await expect(
      setup().create({ ...request, title: 'Another goal' }, 'user:default/ada'),
    ).rejects.toMatchObject({ name: 'ConflictError' });

    const another = await setup().create(request, 'user:default/bob');
    expect(another.result?.ok).toBe(true);
    expect(another.goalId).not.toBe(first.goalId);
    expect((await readBoard(db)).goals.map(goal => goal.id).sort()).toEqual(
      [first.goalId, another.goalId].sort(),
    );
  });

  it('rolls back a duplicate goal when two inboxes create it concurrently', async () => {
    const attempts = await Promise.all([
      setup().create(request, 'user:default/ada'),
      setup().create(request, 'user:default/ada'),
    ]);
    expect(attempts.map(result => result.replayed).sort()).toEqual([
      false,
      true,
    ]);
    expect(attempts[0].goalId).toBe(attempts[1].goalId);
    expect(attempts[0].taskIds).toEqual(attempts[1].taskIds);
    const board = await readBoard(db);
    expect(board.goals).toHaveLength(1);
    expect(board.tasks).toHaveLength(1);
  });

  it('does not reserve a requestId for a rejected goal', async () => {
    const goals = setup();
    const rejected = await goals.create(
      { ...request, planning: { workflow: 'missing' } },
      'user:default/ada',
    );
    expect(rejected.result?.ok).toBe(false);
    const accepted = await goals.create(request, 'user:default/ada');
    expect(accepted.result?.ok).toBe(true);
    await expect(goals.get(accepted.goalId)).resolves.toMatchObject({
      id: accepted.goalId,
      title: request.title,
    });
    expect((await readBoard(db)).goals).toHaveLength(1);
  });
});

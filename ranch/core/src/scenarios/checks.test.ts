import { developmentV5 } from '../domain';
import { World } from './world';

jest.setTimeout(60_000);

/** CI on the way from DEV to REV, through the database and the runner. */
describe('checks of CI', () => {
  let w: World;
  const good = [{ name: 'test', state: 'success' }];
  const bad = [
    { name: 'test', state: 'failure', url: 'https://example.org/run/1' },
  ];
  const create = async (...setup: Parameters<typeof World.create>) => {
    w = await World.create(setup[0], developmentV5);
    return w;
  };
  afterEach(() => w.close());

  /** DEV pushes, CI answers, and enough time passes to trust it. */
  const pushes = async (task: string, letter: string, checks = good) => {
    w.push(task, letter);
    w.pr(task).checks = checks;
    w.end(task);
    await w.sync();
    w.advance(30);
    await w.sync();
  };

  it('returns what failed to the same DEV and shows REV only what passed', async () => {
    await create();
    await w.plan({ one: [] });
    await w.sync();
    const author = w.work('one').capy;
    await pushes('one', 'a', bad);
    expect(w.now()).toEqual(['developer:one']);
    expect(w.work('one').capy).toBe(author);
    expect(w.work('one').prompt).toContain('https://example.org/run/1');

    w.push('one', 'b');
    w.end('one');
    await w.sync();
    expect(w.now()).toEqual([]);
    expect(await w.open('one')).toMatchObject({
      order: 'checks',
      waiting: { kind: 'result' },
    });
    // The centrala forgets nothing, and an outage is not a result.
    w.restart();
    w.gitDown = true;
    w.advance(300);
    await w.sync();
    expect((await w.open('one'))!.order).toBe('checks');
    w.gitDown = false;
    w.pr('one').checks = good;
    await w.sync();
    expect(w.now()).toEqual(['reviewer:one']);
    await w.reviewsAs('one', 'APPROVED');
    w.settle('one', 'merged');
    await w.sync();
    expect((await w.task('one')).status).toBe('done');
    expect(await w.capies('one', 'developer')).toEqual([author]);
  });

  it('finishes many tasks at once although CI fails, conflicts happen and the provider goes away', async () => {
    await create([
      { name: 'devs', role: 'developer', maxCapies: 6, maxConcurrency: 3 },
      { name: 'revs', role: 'reviewer', maxCapies: 4, maxConcurrency: 2 },
    ]);
    const ids = Array.from({ length: 9 }, (_, i) => `t${i}`);
    await w.plan(
      Object.fromEntries(ids.map((id, i) => [id, i < 4 ? [] : [`t${i - 4}`]])),
    );
    const letters = 'abcdef0123456789';
    let commits = 0;
    const failed = new Map<string, number>();
    const reviewedRed: string[] = [];
    const mergeable = (id: string) => w.pr(id).mergeable === 'mergeable';
    for (let round = 0; round < 300; round++) {
      w.gitDown = false;
      w.advance(30);
      await w.sync();
      const { tasks } = await w.board();
      if (tasks.every(t => t.status === 'done')) break;
      if (round % 4 === 1) w.restart();
      w.gitDown = round % 7 === 3;
      for (const { task, role } of w.working()) {
        if (role === 'developer') {
          const times = failed.get(task) ?? 0;
          const fails = times < Number(task.slice(1)) % 3;
          if (fails) failed.set(task, times + 1);
          w.push(task, letters[commits++ % letters.length]);
          w.pr(task).checks = fails ? bad : good;
          w.pr(task).mergeable = 'mergeable';
          w.end(task);
        } else {
          if (w.pr(task).checks !== good) reviewedRed.push(task);
          await w.reviewsAs(task, 'APPROVED');
        }
      }
      const waiting = tasks.filter(t => t.statusReason === 'pr_review');
      const merged = waiting.find(t => mergeable(t.id));
      if (merged) {
        w.settle(merged.id, 'merged');
        const other = waiting.find(t => t.id !== merged.id);
        if (other) w.pr(other.id).mergeable = 'conflicting';
      }
    }
    const board = await w.board();
    expect(board.tasks.map(t => t.status)).toEqual(ids.map(() => 'done'));
    expect(reviewedRed).toEqual([]);
    expect([...failed.values()].reduce((a, b) => a + b)).toBeGreaterThan(5);
    // Two failures in a row are for DEV alone.
    expect(board.steps!.some(s => s.definition === 'checks_help')).toBe(false);
  });
});

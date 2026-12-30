import { developmentV5, stepsOf } from '../domain';
import { World } from './world';

jest.setTimeout(30_000);

/** Limits and budgets, from the runner to the database and back. */
describe('limits of Capies', () => {
  let w: World;
  afterEach(() => w.close());

  const withBudget = JSON.parse(JSON.stringify(developmentV5));
  Object.assign(withBudget.blocks.developer.config, {
    work: '30',
    budget_usd: 1,
  });
  const used = (costUsd: number) => ({
    tokens: { input: 1, output: 2, reasoning: 0, cacheRead: 9, cacheWrite: 0 },
    costUsd,
    workedMs: 60_000,
  });
  const step = async () => stepsOf(await w.board(), 'one').at(-1)!;

  it('gives a stuck Capy its order again and asks a person about the budget', async () => {
    w = await World.create(undefined, withBudget);
    await w.plan({ one: [] });
    await w.sync();
    const first = w.work('one');
    expect(first.limits).toEqual({
      silenceMs: 15 * 60_000,
      workMs: 30 * 60_000,
      costUsd: 1,
    });

    w.end('one', 'failed', {
      error: 'No sign of life for 15 min',
      stopped: 'stuck',
      usage: used(0.4),
    });
    await w.sync();
    const second = w.work('one');
    expect(second.capy).toBe(first.capy);
    expect(second.executionId).not.toBe(first.executionId);
    expect(second.prompt).toMatch(/^Your last attempt at this order was st/);
    // What the first attempt used is gone.
    expect(second.limits!.costUsd).toBe(0.6);

    w.end('one', 'failed', {
      error: 'Used $0.70, and $0.60 was left of the budget',
      stopped: 'budget',
      usage: used(0.7),
    });
    await w.sync();
    // Nothing of it is kept in memory only.
    w.restart();
    expect(w.now()).toEqual([]);
    expect(await step()).toMatchObject({
      state: 'waiting_for_human',
      problem: 'budget',
      problemDetail: 'Used $0.70, and $0.60 was left of the budget',
    });
    expect(await w.task('one')).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
    });

    expect((await w.decide('raise', 'one')).ok).toBe(true);
    await w.sync();
    expect((await step()).raised).toBe(1);
    expect(w.work('one')).toMatchObject({
      capy: first.capy,
      limits: { costUsd: 0.9 },
    });
    await w.develops('one', 'a');
    expect((await w.open('one'))!.order).toBe('checks');
    expect(
      (await w.board()).executions!.map(e => [e.stopped, e.usage?.costUsd]),
    ).toEqual([
      ['stuck', 0.4],
      ['budget', 0.7],
      [undefined, undefined],
    ]);
  });
});

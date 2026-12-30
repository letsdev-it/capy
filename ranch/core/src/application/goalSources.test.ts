import type { Knex } from 'knex';
import { withdraw } from '../domain';
import type { GoalSource, SourceItem } from '@letsdev-it/capy-core';
import { readBoard } from '../store/read';
import { readLinks } from '../store/goalSources';
import { memoryDatabase } from '../testUtils';
import { ForemanInbox } from './foremanInbox';
import { GoalSources, SOURCE_POLL_MS } from './goalSources';
import { readInbox, readNotices } from './notices';

jest.setTimeout(60_000);

/** Another board in memory; it can fail like a real one. */
class Board implements GoalSource {
  items = new Map<string, SourceItem>();
  comments = new Map<string, { ref: string; text: string }>();
  moves: string[] = [];
  broken = '';
  /** Takes a comment and loses the answer. */
  losesAnswer = false;

  put(ref: string, more: Partial<SourceItem> = {}) {
    this.items.set(ref, {
      ref,
      key: ref.toUpperCase(),
      url: `https://board.example/${ref}`,
      title: `Title of ${ref}`,
      description: 'Why it is needed',
      repo: null,
      stage: 'open',
      wanted: true,
      ...this.items.get(ref),
      ...more,
    });
  }
  private check() {
    if (this.broken) throw new Error(this.broken);
  }
  async wanted() {
    this.check();
    return [...this.items.values()].filter(
      i => i.wanted && !['done', 'canceled'].includes(i.stage),
    );
  }
  async read(refs: string[]) {
    this.check();
    return new Map(refs.map(r => [r, this.items.get(r) ?? null]));
  }
  async comment(ref: string, text: string, key: string) {
    this.check();
    this.comments.set(key, { ref, text });
    if (this.losesAnswer) {
      this.losesAnswer = false;
      throw new Error('timeout');
    }
  }
  async move(ref: string, to: 'started' | 'done') {
    this.check();
    this.moves.push(`${ref} ${to}`);
    this.put(ref, { stage: to });
  }
  get said() {
    return [...this.comments.values()].map(c => `${c.ref}: ${c.text}`);
  }
}

describe('goals from another board', () => {
  let db: Knex;
  let there: Board;
  let inbox: ForemanInbox;
  let at: number;
  let sources: GoalSources;
  const warn = jest.fn();
  const moved = jest.fn(async () => {});
  const start = (workflow = 'plan_without_code', repo: string | null = null) =>
    new GoalSources({
      knex: db,
      inbox,
      sources: () => [
        {
          id: 's',
          name: 'Web',
          provider: 'linear',
          workflow,
          repo,
          baseBranch: repo && 'next',
          source: there,
        },
      ],
      environment: async () => ({ repoProblems: () => [] }),
      linkTo: (kind, id) => `https://capy.example/${kind}/${id.length}`,
      moved,
      warn,
    });
  const poll = async (which = sources) => {
    at += SOURCE_POLL_MS;
    await which.poll(new Date(at));
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    db = await memoryDatabase();
    inbox = new ForemanInbox(db);
    there = new Board();
    at = Date.parse('2026-12-25T10:00:00Z');
    sources = start();
  });
  afterEach(() => db.destroy());

  it('takes an item once, says so and moves it forward', async () => {
    there.put('web-1');
    there.put('web-2', { wanted: false });
    await poll();
    const { goals, tasks } = await readBoard(db);
    expect(goals.map(n => [n.title, n.description])).toEqual([
      ['Title of web-1', 'Why it is needed'],
    ]);
    expect(tasks[0]).toMatchObject({
      title: 'Plan: Title of web-1',
      workflowId: 'plan_without_code',
      repo: null,
    });
    expect(tasks[0].description).toContain('From WEB-1: https://board.example');
    expect(moved).toHaveBeenCalled();
    expect(there.said).toEqual([
      'web-1: Capy has taken this as [a goal](https://capy.example/goal/36).',
    ]);
    expect(there.moves).toEqual(['web-1 started']);

    await poll();
    // Also after a restart.
    await poll(start());
    expect((await readBoard(db)).goals).toHaveLength(1);
    expect(there.said).toHaveLength(1);
    expect(there.moves).toHaveLength(1);
  });

  it('asks another board only now and then', async () => {
    await poll();
    there.put('web-1');
    await sources.poll(new Date(at + SOURCE_POLL_MS - 1));
    expect((await readBoard(db)).goals).toEqual([]);
  });

  it('gives the repository only to a workflow that reads it', async () => {
    there.put('a', { repo: 'acme/shop' });
    there.put('b');
    await poll(start('plan_with_code', 'acme/web'));
    expect(
      (await readBoard(db)).tasks.map(t => `${t.repo} ${t.baseBranch}`).sort(),
    ).toEqual(['acme/shop null', 'acme/web next']);
    there.put('c', { repo: 'acme/shop' });
    await poll();
    const task = (await readBoard(db)).tasks.find(t => t.title.endsWith('c'))!;
    expect(task.repo).toBeNull();
    expect(task.description).toContain('repository acme/shop');
  });

  it('says there why it cannot take an item, once', async () => {
    there.put('a');
    const strict = start('plan_with_code');
    await poll(strict);
    await poll(strict);
    expect((await readBoard(db)).goals).toEqual([]);
    expect(there.said).toEqual([expect.stringContaining('needs a repository')]);
    there.put('a', { repo: 'acme/web' });
    await poll(strict);
    expect((await readBoard(db)).goals).toHaveLength(1);
  });

  it('goes on after a failure and makes no second comment', async () => {
    there.put('a');
    there.losesAnswer = true;
    await poll();
    expect(warn).toHaveBeenCalledWith('Source of goals Web: timeout');
    await poll();
    expect(there.said).toHaveLength(1);
    expect(there.moves).toEqual(['a started']);
    there.broken = 'no network';
    await poll();
    await poll();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('does not keep the others waiting for one that fails', async () => {
    there.put('a');
    there.put('b');
    const move = there.move.bind(there);
    there.move = async (ref, to) => {
      if (ref === 'a') throw new Error('no such status');
      await move(ref, to);
    };
    await poll();
    await poll();
    expect(there.moves).toEqual(['b started']);
    expect(there.said).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    there.move = move;
    await poll();
    expect(there.moves).toEqual(['b started', 'a started']);
  });

  it('starts only a few of many at once', async () => {
    for (let i = 0; i < 8; i++) there.put(`i${i}`);
    await poll();
    expect((await readBoard(db)).goals).toHaveLength(5);
    await poll();
    expect((await readBoard(db)).goals).toHaveLength(8);
  });

  it('leaves alone what a person has set there', async () => {
    there.put('a', { stage: 'started' });
    await poll();
    expect(there.moves).toEqual([]);
    expect((await readLinks(db))[0].moved).toBe('started');
  });

  it('tells a person when the item changes, and changes nothing itself', async () => {
    there.put('a');
    await poll();
    there.put('a', { description: 'Something else\r\n' });
    await poll();
    await poll();
    let open = (await readInbox(db)).filter(i => i.open);
    expect(open).toMatchObject([
      { category: 'problem', reason: 'source_changed' },
    ]);
    expect(open[0].detail).toContain('Something else');
    expect((await readBoard(db)).goals[0].description).toBe('Why it is needed');
    await readNotices(db, [open[0].id]);

    there.put('a', { wanted: false });
    await poll();
    await poll();
    open = (await readInbox(db)).filter(i => i.open);
    expect(open.map(i => i.reason)).toEqual(['source_gone']);
  });

  it('says the end there, and moves nothing that was given up', async () => {
    there.put('a');
    await poll();
    const [goal] = (await readBoard(db)).goals;
    await inbox.submit(b =>
      withdraw(
        b,
        {
          item: { kind: 'goal', id: goal.id },
          version: b.goals[0].version,
          as: 'canceled',
        },
        { kind: 'human', id: 'ada' },
      ),
    );
    await poll();
    await poll();
    expect(there.said.at(-1)).toBe('a: Capy does not work on this any more.');
    expect(there.said).toHaveLength(2);
    expect(there.moves).toEqual(['a started']);
  });
});

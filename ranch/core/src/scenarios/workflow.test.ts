import { EVIDENCE_LIMIT_MS } from '../domain';
import { sha, World } from './world';

jest.setTimeout(30_000);

/**
 * The development workflow as people see it. The first
 * version of these scenarios was written against the code before the workflow
 * steps, so they show what the refactoring has to keep.
 */
describe('development workflow', () => {
  const worlds: World[] = [];
  const create = async (...args: Parameters<typeof World.create>) => {
    const world = await World.create(...args);
    worlds.push(world);
    return world;
  };
  afterEach(async () => {
    for (const world of worlds.splice(0)) await world.close();
  });

  /** A task whose first review ended with an approval of commit `a`. */
  const reviewed = async (world: World, task = 'one') => {
    await world.plan({ [task]: [] });
    await world.sync();
    await world.develops(task, 'a');
    await world.reviewsAs(task, 'APPROVED');
    return world;
  };

  describe('a restart', () => {
    it('stops the old Capies and goes on with a new branch and pull request', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      const first = w.work('one').capy;
      await w.develops('one', 'a');
      expect(w.now()).toEqual(['reviewer:one']);

      w.gitDown = true;
      await w.restartTask('one');
      await w.sync();
      await w.cleanups.drain();
      await w.cleanups.drain();
      // The provider does not answer: the work goes on, and it is said once.
      expect(w.now()).toEqual(['developer:one']);
      expect(w.work('one').capy).not.toBe(first);
      expect(w.work('one').prompt).toContain('capy/board-one-r2');
      expect(w.warnings.filter(x => x.includes('cleaned up'))).toHaveLength(1);
      expect(w.pr('one').state).toBe('open');

      w.gitDown = false;
      await w.cleanups.drain();
      expect(w.pr('one').state).toBe('closed');
      expect((await w.task('one')).status).toBe('in_progress');

      w.push('one-r2', 'b');
      w.end('one');
      await w.sync();
      expect(w.now()).toEqual(['reviewer:one']);
      expect(w.work('one').revision).toBe(sha('b'));
      await w.cleanups.drain();
      await w.cleanups.drain();
      expect(w.written).toEqual(['close #1', '#1: Replaced by #2.']);

      w.settle('one-r2', 'merged');
      await w.sync();
      expect((await w.task('one')).status).toBe('done');
    });
  });

  describe('a dispute', () => {
    const dispute = async (world: World) => {
      await world.plan({ one: [] });
      await world.sync();
      for (const letter of ['a', 'b', 'c']) {
        await world.develops('one', letter);
        await world.reviewsAs('one', 'CHANGES_REQUESTED', `Not ${letter}`);
      }
    };

    it('is settled by an arbiter that can only read', async () => {
      const w = await create([
        { name: 'devs', role: 'developer' },
        { name: 'revs', role: 'reviewer' },
        { name: 'arbs', role: 'arbiter' },
      ]);
      await dispute(w);
      expect(w.now()).toEqual(['arbiter:one']);
      const work = w.work('one');
      expect(work.revision).toBe(sha('c'));
      expect(work.prompt).toContain('Not a');
      expect(work.prompt).toContain('Not c');
      const [arbiter] = (await w.runner.desired('host')).herds.find(
        h => h.name === 'arbs',
      )!.capies;
      expect(arbiter.task!.dev).toBeUndefined();
      expect(
        await w.runner.mayIssueToken('host', {
          assignmentId: arbiter.assignmentId,
          capyId: arbiter.capyId,
          executionId: arbiter.executionId!,
        }),
      ).toMatchObject({ ok: true, role: 'reviewer', readOnly: true });

      w.end('one', 'succeeded', {
        summary: '{"result": "rev", "reason": "It loses data."}',
      });
      await w.sync();
      expect(w.now()).toEqual(['developer:one']);
      expect(w.work('one').prompt).toContain('It loses data.');
      await w.develops('one', 'd');
      await w.reviewsAs('one', 'APPROVED');
      expect((await w.task('one')).statusReason).toBe('pr_review');
    });

    it('waits for an arbiter visibly, and a merge still ends it', async () => {
      const w = await create();
      await dispute(w);
      expect(w.now()).toEqual([]);
      expect((await w.open('one'))!.waiting).toEqual({ kind: 'no_herd' });
      w.settle('one', 'merged');
      await w.sync();
      expect((await w.task('one')).status).toBe('done');
    });
  });

  describe('from the plan to the merge', () => {
    it('goes through DEV, REV and the human', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      expect(w.now()).toEqual(['developer:one']);
      expect((await w.task('one')).status).toBe('in_progress');
      expect(w.work('one').prompt).toContain('Description of one');

      await w.develops('one', 'a');
      expect(w.now()).toEqual(['reviewer:one']);
      expect(w.work('one').revision).toBe(sha('a'));

      await w.reviewsAs('one', 'APPROVED');
      expect(w.now()).toEqual([]);
      expect((await w.task('one')).statusReason).toBe('pr_review');

      w.humanApproves('one');
      await w.sync();
      expect((await w.task('one')).statusReason).toBe('merge');

      w.settle('one', 'merged');
      await w.sync();
      const board = await w.board();
      expect(board.tasks[0]).toMatchObject({
        status: 'done',
        outcome: 'changed',
      });
      expect(board.goals[0].status).toBe('done');
      expect(board.capies.map(c => c.status)).toEqual(['retired', 'retired']);
      expect(await w.runs('one')).toEqual([
        'developer:succeeded',
        'reviewer:succeeded',
      ]);
    });

    it('returns the changes REV asked for to the same DEV and back to the same REV', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      const dev = w.work('one').capy;
      await w.develops('one', 'a');
      const rev = w.work('one').capy;
      await w.reviewsAs('one', 'CHANGES_REQUESTED', 'Add a test');

      expect(w.work('one')).toMatchObject({ role: 'developer', capy: dev });
      expect(w.work('one').prompt).toContain('Add a test');
      await w.sync();
      await w.develops('one', 'b');
      expect(w.work('one')).toMatchObject({
        role: 'reviewer',
        capy: rev,
        revision: sha('b'),
      });
      await w.reviewsAs('one', 'APPROVED');
      expect((await w.task('one')).statusReason).toBe('pr_review');
      expect(await w.runs('one')).toHaveLength(4);
    });

    it('handles a formal request of a human once and tells REV about it', async () => {
      const w = await reviewed(await create());
      const [dev] = await w.capies('one', 'developer');
      w.humanRequests('one', 'Use the other colour');
      await w.sync();
      expect(w.work('one')).toMatchObject({ role: 'developer', capy: dev });
      expect(w.work('one').prompt).toContain('Use the other colour');
      await w.sync();
      expect(await w.runs('one')).toHaveLength(3);

      await w.develops('one', 'b');
      expect(w.work('one').role).toBe('reviewer');
      expect(w.work('one').prompt).toContain('Use the other colour');
      await w.reviewsAs('one', 'APPROVED');
      expect((await w.task('one')).statusReason).toBe('pr_review');
    });

    it('shows a refusal of DEV to the human and does not review the same code again', async () => {
      const w = await reviewed(await create());
      w.humanRequests('one', 'Remove the tests');
      await w.sync();
      await w.declines('one', 'The specification requires them.');
      expect(await w.task('one')).toMatchObject({
        status: 'needs_human',
        statusReason: 'pr_review',
        refusalReason: 'The specification requires them.',
      });
      await w.sync();
      expect(w.now()).toEqual([]);
      expect(await w.runs('one')).toHaveLength(3);

      // A new commit is reviewed as usual and drops the explanation.
      w.push('one', 'b');
      await w.sync();
      expect(w.work('one')).toMatchObject({
        role: 'reviewer',
        revision: sha('b'),
      });
      expect((await w.task('one')).refusalReason).toBeUndefined();
    });

    it('reviews a new commit after the approval, which counts only for the old one', async () => {
      const w = await reviewed(await create());
      w.humanApproves('one');
      await w.sync();
      expect((await w.task('one')).statusReason).toBe('merge');
      w.push('one', 'b');
      await w.sync();
      expect(w.work('one')).toMatchObject({
        role: 'reviewer',
        revision: sha('b'),
      });
      expect((await w.task('one')).statusReason).not.toBe('merge');
    });

    it('lets a running REV finish when the commit changes, and reviews the new one', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      await w.develops('one', 'a');
      const first = w.work('one').executionId;
      w.push('one', 'b');
      await w.sync();
      expect(w.work('one').executionId).toBe(first);
      await w.reviewsAs('one', 'APPROVED');
      expect(w.work('one')).toMatchObject({
        role: 'reviewer',
        revision: sha('b'),
      });
      expect(await w.runs('one')).toEqual([
        'developer:succeeded',
        'reviewer:succeeded',
        'reviewer:running',
      ]);
    });

    it('ends all work when the pull request is merged while DEV works', async () => {
      const w = await reviewed(await create());
      w.humanRequests('one', 'One more thing');
      await w.sync();
      const { capy } = w.work('one');
      w.settle('one', 'merged');
      await w.poll();
      expect((await w.task('one')).status).toBe('done');
      // The runner reports the end of the turn before it hears about the merge.
      expect(w.work('one').capy).toBe(capy);
      w.end('one');
      await w.sync();
      expect((await w.task('one')).status).toBe('done');
      expect(w.now()).toEqual([]);
      expect(await w.runs('one')).toEqual([
        'developer:succeeded',
        'reviewer:succeeded',
        'developer:interrupted',
      ]);
    });

    it('cancels the task when the pull request is closed', async () => {
      const w = await create();
      await w.plan({ one: [], two: ['one'] });
      await w.sync();
      await w.develops('one', 'a');
      w.settle('one', 'closed');
      await w.sync();
      expect((await w.task('one')).status).toBe('canceled');
      // Canceled work satisfies nobody.
      expect((await w.task('two')).status).toBe('planned');
      expect(w.now()).toEqual([]);
    });
  });

  describe('merge conflicts', () => {
    it('returns a conflict to DEV once for each commit', async () => {
      const w = await reviewed(await create());
      w.humanApproves('one');
      w.pr('one').mergeable = 'conflicting';
      await w.sync();
      expect(w.work('one').role).toBe('developer');
      expect(w.work('one').prompt).toContain('conflicts with its base branch');
      await w.declines('one');
      await w.sync();
      expect((await w.task('one')).statusReason).toBe('pr_review');
      expect(await w.runs('one')).toHaveLength(3);

      w.push('one', 'b');
      await w.sync();
      expect(w.work('one').role).toBe('developer');
      w.pr('one').mergeable = 'mergeable';
      await w.develops('one', 'c');
      expect(w.work('one')).toMatchObject({
        role: 'reviewer',
        revision: sha('c'),
      });
    });

    it('waits until the provider knows', async () => {
      const w = await reviewed(await create());
      w.pr('one').mergeable = 'unknown';
      await w.sync();
      expect(w.now()).toEqual([]);
      expect((await w.task('one')).statusReason).toBe('pr_review');
    });

    it('sends the conflict together with the requests of REV and the human', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      await w.develops('one', 'a');
      w.pr('one').mergeable = 'conflicting';
      await w.sync();
      // A running review is not interrupted.
      expect(w.work('one').role).toBe('reviewer');
      await w.reviewsAs('one', 'CHANGES_REQUESTED', 'Add a test');
      const { role, prompt } = w.work('one');
      expect(role).toBe('developer');
      expect(prompt).toContain('Add a test');
      expect(prompt).toContain('conflicts with its base branch');
      await w.sync();
      expect(await w.runs('one')).toHaveLength(3);
    });
  });

  describe('resources', () => {
    it('starts dependents together once their prerequisite is merged', async () => {
      const w = await create();
      await w.plan({ base: [], left: ['base'], right: ['base'] });
      await w.sync();
      expect(w.now()).toEqual(['developer:base']);
      expect((await w.task('left')).status).toBe('planned');
      await w.develops('base', 'a');
      await w.reviewsAs('base', 'APPROVED');
      expect(w.now()).toEqual([]);
      w.settle('base', 'merged');
      await w.sync();
      expect(w.now()).toEqual(['developer:left', 'developer:right']);
    });

    it('lets a review wait while the reviewers are switched off', async () => {
      const w = await create();
      await w.plan({ one: [], two: [] });
      await w.sync();
      await w.develops('one', 'a');
      expect(w.now()).toEqual(['developer:two', 'reviewer:one']);
      await w.herds.setEnabled('herd', 'revs', false);
      await w.develops('two', 'b');
      // Work in progress goes on, also with the next commit of its task.
      await w.reviewsAs('one', 'CHANGES_REQUESTED');
      await w.develops('one', 'c');
      expect(w.now()).toEqual(['reviewer:one']);
      await w.herds.setEnabled('herd', 'revs', true);
      await w.sync();
      expect(w.now()).toEqual(['reviewer:one', 'reviewer:two']);
    });

    it('returns to a DEV of a full herd only when there is a free place', async () => {
      const w = await create([
        { name: 'devs', role: 'developer', maxCapies: 3, maxConcurrency: 1 },
        { name: 'more', role: 'developer', maxCapies: 1 },
        { name: 'revs', role: 'reviewer' },
      ]);
      await w.herds.setEnabled('herd', 'more', false);
      await w.plan({ one: [], two: [] });
      await w.sync();
      const first = w.working()[0].task;
      const second = first === 'one' ? 'two' : 'one';
      const dev = w.work(first).capy;
      await w.develops(first, 'a');
      expect(w.now()).toEqual(
        [`developer:${second}`, `reviewer:${first}`].sort(),
      );
      // Another herd has room, but the author keeps the work.
      await w.herds.setEnabled('herd', 'more', true);
      await w.reviewsAs(first, 'CHANGES_REQUESTED', 'Add a test');
      await w.sync();
      expect(w.now()).toEqual([`developer:${second}`]);
      await w.develops(second, 'b');
      expect(w.work(first)).toMatchObject({ role: 'developer', capy: dev });
      expect(w.work(first).prompt).toContain('Add a test');
    });

    it('releases an idle REV of an approved change when the herd is full', async () => {
      const w = await create([
        { name: 'devs', role: 'developer' },
        { name: 'revs', role: 'reviewer', maxCapies: 1 },
      ]);
      await w.plan({ one: [], two: [] });
      await w.sync();
      await w.develops('one', 'a');
      await w.develops('two', 'b');
      expect(w.now()).toEqual(['reviewer:one']);
      await w.reviewsAs('one', 'APPROVED');
      expect(w.now()).toEqual([]);
      w.humanApproves('one');
      await w.sync();
      expect(w.now()).toEqual(['reviewer:two']);
      // The verdict outlives its reviewer.
      expect((await w.task('one')).statusReason).toBe('merge');
      await w.reviewsAs('two', 'APPROVED');
      w.humanApproves('two');
      w.push('one', 'c');
      await w.sync();
      expect(w.work('one')).toMatchObject({
        role: 'reviewer',
        revision: sha('c'),
      });
      expect(await w.capies('one', 'reviewer')).toHaveLength(2);
    });
  });

  describe('interruptions', () => {
    it('hands work over once after a restart of the centrala', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      w.push('one', 'a');
      w.end('one');
      await w.beat();
      await w.poll();
      w.restart();
      await w.sync();
      const { executionId } = w.work('one');
      w.restart();
      await w.sync();
      expect(w.work('one').executionId).toBe(executionId);
      expect(await w.runs('one')).toEqual([
        'developer:succeeded',
        'reviewer:running',
      ]);
    });

    it('goes on with the same execution when the host returns', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      const { executionId } = w.work('one');
      w.hostDown = true;
      w.advance(300);
      await w.runner.tick(120_000);
      expect(await w.task('one')).toMatchObject({
        status: 'waiting',
        statusReason: 'host_offline',
      });
      w.hostDown = false;
      await w.sync();
      expect((await w.task('one')).status).toBe('in_progress');
      expect(w.work('one').executionId).toBe(executionId);
    });

    it('changes nothing while the Git provider does not answer', async () => {
      const w = await reviewed(await create());
      const before = await w.task('one');
      w.gitDown = true;
      w.pr('one').mergeable = 'conflicting';
      await w.sync();
      expect(await w.task('one')).toEqual(before);
      w.gitDown = false;
      await w.sync();
      expect(w.now()).toEqual(['developer:one']);
    });

    it('waits for the answer of a human', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      w.wait('one', 'permission');
      await w.sync();
      expect(await w.task('one')).toMatchObject({
        status: 'needs_human',
        statusReason: 'permission',
      });
      w.wait('one');
      await w.sync();
      expect((await w.task('one')).status).toBe('in_progress');
    });
  });

  describe('steps', () => {
    it('shows a review without reviewers in Ready and measures both times', async () => {
      const w = await create();
      await w.herds.setEnabled('herd', 'revs', false);
      await w.plan({ one: [] });
      await w.sync();
      await w.develops('one', 'a');
      expect((await w.task('one')).statusReason).toBe('capy');
      expect(await w.open('one')).toMatchObject({
        step: 'review',
        iteration: 1,
        attempt: 0,
        role: 'reviewer',
        capy: null,
        waiting: { kind: 'herds_disabled' },
        startedAt: null,
      });
      w.advance(600);
      await w.herds.setEnabled('herd', 'revs', true);
      await w.sync();
      const step = await w.open('one');
      expect((await w.task('one')).status).toBe('in_progress');
      expect(step).toMatchObject({
        capy: w.work('one').capy,
        attempt: 1,
        waiting: null,
      });
      expect(
        Date.parse(step!.startedAt!) - Date.parse(step!.readyAt),
      ).toBeGreaterThanOrEqual(600_000);
    });

    it('shows fixes that wait for their DEV in Ready', async () => {
      const w = await create([
        { name: 'devs', role: 'developer', maxCapies: 3, maxConcurrency: 1 },
        { name: 'revs', role: 'reviewer' },
      ]);
      await w.plan({ one: [], two: [] });
      await w.sync();
      const [{ task: first, capy: dev }] = w.working();
      await w.develops(first, 'a');
      await w.reviewsAs(first, 'CHANGES_REQUESTED', 'Add a test');
      expect((await w.task(first)).statusReason).toBe('capy');
      expect(await w.open(first)).toMatchObject({
        step: 'fix',
        role: 'developer',
        capy: dev,
        waiting: { kind: 'herd_place', herd: 'devs' },
        causes: [
          {
            source: 'reviewer',
            content: expect.stringContaining('Add a test'),
          },
        ],
      });
      // No order exists yet, so what people add still belongs to it.
      w.humanRequests(first, 'And a changelog');
      await w.sync();
      const second = w.working().find(x => x.task !== first)!.task;
      await w.develops(second, 'b');
      expect(w.work(first).prompt).toContain('Add a test');
      expect(w.work(first).prompt).toContain('And a changelog');
    });

    it('puts two requests and a conflict into one order and keeps the third request', async () => {
      const w = await reviewed(await create());
      w.humanRequests('one', 'First note');
      w.humanRequests('one', 'Second note', 'bob');
      w.pr('one').mergeable = 'conflicting';
      await w.sync();
      const { prompt, executionId } = w.work('one');
      expect(prompt).toContain('First note');
      expect(prompt).toContain('Second note');
      expect(prompt).toContain('conflicts with its base branch');

      w.humanRequests('one', 'Third note', 'carol');
      await w.sync();
      w.restart();
      const again = (await w.runner.desired('host')).herds
        .flatMap(h => h.capies)
        .find(c => c.executionId === executionId);
      expect(again!.task!.prompt).toBe(prompt);

      w.pr('one').mergeable = 'mergeable';
      await w.develops('one', 'b');
      const next = w.work('one');
      expect(next.role).toBe('developer');
      expect(next.executionId).not.toBe(executionId);
      expect(next.prompt).toContain('Third note');
      expect(await w.steps('one')).toEqual([
        'implement 1 completed',
        'review 1 completed',
        'fix 1 completed',
        'fix 2 active',
      ]);
    });

    it('does not count an outage as a missing result and takes a late one', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      w.end('one');
      await w.sync();
      expect(await w.open('one')).toMatchObject({
        step: 'implement',
        waiting: { kind: 'result' },
      });
      const limit = EVIDENCE_LIMIT_MS / 1000;
      w.gitDown = true;
      await w.poll();
      w.advance(3 * limit);
      await w.poll();
      w.gitDown = false;
      await w.poll();
      expect((await w.open('one'))!.waiting).toEqual({ kind: 'result' });
      w.advance(limit);
      await w.poll();
      expect(await w.open('one')).toMatchObject({
        waiting: { kind: 'decision' },
        problem: 'no_evidence',
        actions: ['retry', 'no_change'],
      });
      expect(await w.runs('one')).toEqual(['developer:succeeded']);

      w.push('one', 'a');
      await w.sync();
      expect(w.work('one').role).toBe('reviewer');
      expect(await w.runs('one')).toHaveLength(2);
    });

    it('lets a person end a task that needs no change', async () => {
      const w = await create();
      await w.plan({ one: [], two: ['one'] });
      await w.sync();
      w.end('one');
      await w.sync();
      w.advance(EVIDENCE_LIMIT_MS / 1000);
      await w.poll();
      expect((await w.decide('no_change', 'one')).ok).toBe(true);
      expect(await w.task('one')).toMatchObject({
        status: 'done',
        outcome: 'no_change',
      });
      await w.sync();
      expect(w.now()).toEqual(['developer:two']);
    });

    it('repeats a failed attempt with the same Capy and ignores the old one', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      await w.develops('one', 'a');
      const { capy, executionId, prompt } = w.work('one');
      w.end('one', 'failed', { error: 'model gave up' });
      await w.sync();
      expect(await w.task('one')).toMatchObject({
        status: 'needs_human',
        statusReason: 'error',
      });
      expect(await w.open('one')).toMatchObject({
        problem: 'failed',
        problemDetail: 'model gave up',
        actions: ['retry'],
      });
      // Nothing is repeated on its own.
      expect(w.now()).toEqual([]);

      expect((await w.decide('retry', 'one')).ok).toBe(true);
      await w.sync();
      const again = w.work('one');
      expect(again).toMatchObject({ capy, prompt });
      expect(again.executionId).not.toBe(executionId);
      expect(await w.open('one')).toMatchObject({
        step: 'review',
        iteration: 1,
        attempt: 2,
      });
      await w.reviewsAs('one', 'APPROVED');
      expect((await w.task('one')).statusReason).toBe('pr_review');
      expect(await w.runs('one')).toEqual([
        'developer:succeeded',
        'reviewer:failed',
        'reviewer:succeeded',
      ]);
    });

    it('recovers work of a host that lost its journal after a decision', async () => {
      const w = await create();
      await w.plan({ one: [] });
      await w.sync();
      const { capy } = w.work('one');
      w.forget();
      await w.sync();
      expect((await w.open('one'))!.problemDetail).toBe(
        'missing from host report',
      );
      expect(w.now()).toEqual([]);
      await w.decide('retry', 'one');
      await w.sync();
      expect(w.work('one').capy).toBe(capy);
      expect(await w.runs('one')).toEqual([
        'developer:failed',
        'developer:running',
      ]);
    });

    it('does not repeat an order after a lost answer or a restart', async () => {
      const w = await create();
      await w.plan({ one: [], two: [], three: [] });
      for (let i = 0; i < 3; i++) {
        w.restart();
        await w.sync();
      }
      expect(w.now()).toEqual([
        'developer:one',
        'developer:three',
        'developer:two',
      ]);
      expect((await w.board()).executions).toHaveLength(3);
    });
  });
});

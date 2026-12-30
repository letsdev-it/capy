import { workingIn } from '../domain';
import { World } from './world';

jest.setTimeout(60_000);

/**
 * The size of the first experiment on a sample service: 15 tasks in parallel. Some
 * reviews ask for changes, merges cause conflicts in the changes still open,
 * attempts fail, the provider goes away and the centrala restarts.
 */
it('finishes 15 parallel tasks within the limits and without extra work', async () => {
  const limits = { devs: 3, revs: 2 };
  const w = await World.create([
    { name: 'devs', role: 'developer', maxCapies: 6, maxConcurrency: 3 },
    { name: 'revs', role: 'reviewer', maxCapies: 4, maxConcurrency: 2 },
  ]);
  try {
    const ids = Array.from({ length: 15 }, (_, i) => `t${i}`);
    await w.plan(
      // Five chains of three tasks.
      Object.fromEntries(ids.map((id, i) => [id, i < 5 ? [] : [`t${i - 5}`]])),
    );
    const letters = 'abcdef0123456789';
    let commits = 0;
    const seen = { rejected: new Set(), failed: new Set(), retries: 0 };
    let conflicts = 0;
    let parallel = 0;

    for (let round = 0; round < 200; round++) {
      await w.sync();
      const board = await w.board();
      for (const [herd, max] of Object.entries(limits)) {
        expect(workingIn(board, herd)).toBeLessThanOrEqual(max);
      }
      if (board.tasks.every(t => t.status === 'done')) break;
      parallel = Math.max(parallel, w.working().length);
      if (round % 4 === 1) w.restart();
      w.gitDown = round % 7 === 3;

      for (const { task, role } of w.working()) {
        const n = Number(task.slice(1));
        if (n % 4 === 0 && !seen.failed.has(task)) {
          seen.failed.add(task);
          w.end(task, 'failed', { error: 'boom' });
        } else if (role === 'developer') {
          w.push(task, letters[commits++ % letters.length]);
          w.pr(task).mergeable = 'mergeable';
          w.end(task);
        } else {
          const reject = n % 3 === 0 && !seen.rejected.has(task);
          seen.rejected.add(task);
          await w.reviewsAs(task, reject ? 'CHANGES_REQUESTED' : 'APPROVED');
        }
      }
      for (const { id, statusReason } of board.tasks) {
        if (statusReason === 'error' && (await w.decide('retry', id)).ok) {
          seen.retries++;
        }
      }
      // A human merges one approved change; the others may conflict with it.
      const waiting = board.tasks.filter(t => t.statusReason === 'pr_review');
      const merged = waiting.find(t => w.pr(t.id).mergeable === 'mergeable');
      if (merged) {
        w.settle(merged.id, 'merged');
        const other = waiting.find(t => t.id !== merged.id);
        if (other) {
          w.pr(other.id).mergeable = 'conflicting';
          conflicts++;
        }
      }
    }

    const board = await w.board();
    expect(board.tasks.map(t => t.status)).toEqual(ids.map(() => 'done'));
    expect(board.goals[0].status).toBe('done');
    expect(board.capies.every(c => c.status === 'retired')).toBe(true);
    expect(parallel).toBeGreaterThan(3);
    expect(conflicts).toBeGreaterThan(0);
    expect(seen.retries).toBe(seen.failed.size);
    for (const id of ids) {
      // The author never changes, and every attempt belongs to a step.
      expect(await w.capies(id, 'developer')).toHaveLength(1);
      const steps = board.steps!.filter(s => s.taskId === id);
      expect(steps[0].definition).toBe('implement');
      expect(
        steps.every(s => ['completed', 'canceled'].includes(s.state)),
      ).toBe(true);
    }
    expect(board.executions!.every(e => e.stepId && e.endedAt)).toBe(true);
    // No commit is reviewed twice, except to repeat a failed attempt.
    const reviews = board.executions!.filter(
      e => e.revision && e.state === 'succeeded',
    );
    const keys = reviews.map(e => `${e.assignmentId}:${e.revision}`);
    expect(new Set(keys).size).toBe(keys.length);
  } finally {
    await w.close();
  }
});

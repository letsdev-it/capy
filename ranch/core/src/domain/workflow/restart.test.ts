import { boardBranches } from './engine';
import { taskWorkflow } from './position';
import { finishCleanup, pendingCleanups, restartTask } from './restart';
import { A, B, request, Sim } from './sim';
import { runsOf } from './state';
import { developmentV1, developmentV4 } from './workflows';

const human = { kind: 'human' as const, id: 'anna' };
const restart = (s: Sim, version = s.task.version) =>
  s.command((board, now) =>
    restartTask(board, { taskId: 't', version }, human, now),
  );
const runs = (s: Sim) =>
  runsOf(s.board, 't').map(r => `${r.number} ${r.state} ${r.workflow.version}`);
const cleanups = (s: Sim) =>
  pendingCleanups(s.board).map(c => [c.action, c.number, c.replacedBy]);

describe('restart with latest', () => {
  it('starts the current version from the beginning on a new branch', () => {
    const s = new Sim({ t: [] }, developmentV1);
    expect(boardBranches(s.board, s.task).branch).toBe('capy/board-t');
    s.develop(A);
    s.issue();
    expect(restart(s)).toEqual([]);
    expect(runs(s)).toEqual(['1 interrupted 1', '2 running 4']);
    expect(s.step).toMatchObject({ definition: 'implement', iteration: 1 });
    expect(s.task).toMatchObject({ status: 'waiting', pr: null });
    expect(s.task.review).toBeUndefined();
    expect(s.board.assignments.every(a => a.endedAt)).toBe(true);
    expect(boardBranches(s.board, s.task).branch).toBe('capy/board-t-r2');
    expect(s.issue().prompt).toContain('Work on branch capy/board-t-r2');
  });

  it('closes the old pull request and names the new one once it is there', () => {
    const s = new Sim();
    s.develop(A);
    restart(s);
    expect(cleanups(s)).toEqual([['close', 1, undefined]]);
    const done = () => {
      const [cleanup] = pendingCleanups(s.board);
      s.command((board, now) => finishCleanup(board, cleanup, now));
      // A repeated record of the same work changes nothing.
      s.command((board, now) => finishCleanup(board, cleanup, now));
    };
    done();
    expect(cleanups(s)).toEqual([]);
    s.issue();
    s.report('succeeded');
    s.sees(B, { number: 2 });
    expect(s.task.pr!.number).toBe(2);
    expect(cleanups(s)).toEqual([['link', 1, 2]]);
    done();
    expect(cleanups(s)).toEqual([]);
    expect(runsOf(s.board, 't')[0].pullRequest).toMatchObject({
      number: 1,
      state: 'closed',
    });
  });

  it('does not take requests or the end of the old pull request along', () => {
    const s = new Sim();
    s.develop(A);
    s.sees(A, { requests: [request('1')] });
    restart(s);
    s.develop(B);
    expect(s.step!.definition).toBe('review');
    expect(s.issue().prompt).not.toContain('note 1');
    expect(s.task.status).toBe('in_progress');
  });

  it('works for a finished task and leaves a merged change alone', () => {
    const s = new Sim({ t: [], next: ['t'] });
    s.develop(A);
    s.sees(A, { state: 'merged' });
    expect(s.board.goals[0].status).toBe('in_progress');
    expect(restart(s)).toEqual([]);
    expect(runs(s)).toEqual(['1 completed 4', '2 running 4']);
    expect(s.task).toMatchObject({ status: 'waiting', outcome: null });
    expect(cleanups(s)).toEqual([]);
  });

  it('shows every run as it was', () => {
    const s = new Sim();
    s.develop(A);
    s.sees(A, { state: 'closed' });
    expect(s.board.goals[0].status).toBe('canceled');
    restart(s);
    // A person wants it after all, so the goal goes on as well.
    expect(s.board.goals[0].status).toBe('in_progress');
    const first = taskWorkflow(s.board, s.task, 1)!;
    expect(first.run).toMatchObject({ number: 1, state: 'canceled' });
    expect(first.moves.map(m => m.block)).toEqual([
      'implement',
      'developer',
      'review',
      'reviewer',
      'closed',
      'canceled',
    ]);
    expect(taskWorkflow(s.board, s.task)!.run!.number).toBe(2);
  });

  it('keeps an interrupted run where it stopped', () => {
    const s = new Sim();
    s.develop(A);
    s.issue();
    restart(s);
    const first = taskWorkflow(s.board, s.task, 1)!;
    expect(first.current).toBeNull();
    expect(first.moves.at(-1)!.block).toBe('reviewer');
  });

  it('refuses an old version of the task and one that never started', () => {
    const s = new Sim({ t: [], next: ['t'] });
    expect(restart(s, s.task.version - 1)).toEqual(['stale_version']);
    const next = s.board.tasks.find(t => t.id === 'next')!;
    expect(
      s.command((board, now) =>
        restartTask(
          board,
          { taskId: 'next', version: next.version },
          human,
          now,
        ),
      ),
    ).toEqual(['not_restartable']);
  });

  it('can be done again', () => {
    const s = new Sim();
    restart(s);
    restart(s);
    expect(runs(s)).toEqual([
      '1 interrupted 4',
      '2 interrupted 4',
      '3 running 4',
    ]);
    expect(developmentV4.version).toBe(4);
    expect(boardBranches(s.board, s.task).branch).toBe('capy/board-t-r3');
  });
});

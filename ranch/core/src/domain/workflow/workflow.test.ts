import type { BoardChanges } from '../board/types';
import { countMissing, returnStep, startReadyTasks } from './engine';
import { EVIDENCE_LIMIT_MS, NO_EXPLANATION } from './blocks/capy/codeSteps';
import { A, B, C, request, Sim, T0 } from './sim';
import { stepsOf } from './state';

const nothing = (changes: BoardChanges) =>
  expect(changes).toEqual({
    goals: [],
    tasks: [],
    dependencies: [],
    assignments: [],
    capies: [],
    events: [],
  });

describe('the development policy', () => {
  it('opens a step for each role in turn and measures waiting and work apart', () => {
    const s = new Sim();
    expect(s.steps).toEqual(['implement 1 ready']);
    expect(s.task.statusReason).toBe('capy');
    s.issue();
    expect(s.task.status).toBe('in_progress');
    s.report('succeeded');
    // The end of the turn is not the result.
    expect(s.steps).toEqual(['implement 1 settling']);
    s.sees(A);
    expect(s.steps).toEqual(['implement 1 completed', 'review 1 ready']);
    expect(s.task).toMatchObject({
      status: 'waiting',
      statusReason: 'capy',
      waitingOn: 'role:reviewer',
    });
    expect(s.step).toMatchObject({
      input: { pullRequest: 1, revision: A },
      startedAt: null,
      assignmentId: null,
    });
    expect(s.board.goals[0].status).toBe('in_progress');
    s.review(A, 'approved');
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('pr_review');
    s.sees(A, { decision: 'approved' });
    expect(s.task.statusReason).toBe('merge');
    // The provider may not know its decision for a while.
    s.sees(A, { decision: 'unknown' });
    expect(s.task.statusReason).toBe('merge');
    const [implement, review] = stepsOf(s.board, 't');
    expect(implement.output).toEqual({
      result: 'changed',
      pullRequest: 1,
      revision: A,
    });
    expect(review.startedAt!.getTime()).toBeGreaterThan(
      review.readyAt.getTime(),
    );
    expect(review.endedAt!.getTime()).toBeGreaterThan(
      review.startedAt!.getTime(),
    );
  });

  it('changes nothing when the same facts come again', () => {
    const s = new Sim();
    nothing(s.change(startReadyTasks));
    s.develop(A);
    nothing(s.sees(A));
    const { pr } = s.task;
    s.issue();
    nothing(s.sees(A));
    s.report('succeeded');
    const verdict = s.verdict('changes_requested');
    s.sees(A, { verdict });
    expect(s.steps.at(-1)).toBe('fix 1 ready');
    nothing(s.sees(A, { verdict }));
    expect(s.task.pr).toEqual(pr);
  });

  it('returns to the author and counts the rounds of a review', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'changes_requested');
    expect(s.step).toMatchObject({ definition: 'fix', iteration: 1 });
    expect(s.step!.assignmentId).toBe('as-run-1');
    expect(s.causes).toEqual(['reviewer:r1']);
    expect(s.issue().prompt).toContain('as discussed');
    s.report('succeeded');
    s.sees(B);
    expect(s.step).toMatchObject({
      definition: 'review',
      iteration: 2,
      assignmentId: 'as-run-2',
      input: { revision: B },
    });
  });

  it('ignores what was read before the attempt ended', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'changes_requested');
    s.issue();
    const before = s.now;
    s.report('succeeded');
    // This reading still shows the old commit; it is no refusal.
    s.sees(A, { at: before });
    expect(s.steps.at(-1)).toBe('fix 1 settling');
    s.sees(B);
    expect(s.steps.slice(-2)).toEqual(['fix 1 completed', 'review 2 ready']);
  });

  it('keeps a late verdict about an old commit as history only', () => {
    const s = new Sim();
    s.develop(A);
    s.issue();
    s.sees(B);
    // The new commit does not interrupt the review.
    expect(s.steps.at(-1)).toBe('review 1 active');
    s.report('succeeded');
    s.sees(B, { verdict: s.verdict('approved'), decision: 'approved' });
    expect(stepsOf(s.board, 't')[1].output).toMatchObject({
      verdict: 'approved',
      revision: A,
      outdated: true,
    });
    expect(s.step).toMatchObject({
      definition: 'review',
      iteration: 2,
      input: { revision: B },
    });
    expect(s.task.statusReason).toBe('capy');
  });

  it('does not wait for a verdict on a commit that is gone', () => {
    const s = new Sim();
    s.develop(A);
    s.issue();
    s.report('succeeded');
    s.sees(B);
    expect(stepsOf(s.board, 't')[1].output).toMatchObject({
      verdict: 'none',
      outdated: true,
    });
    expect(s.steps.at(-1)).toBe('review 2 ready');
  });

  it('lets a waiting review follow the commit', () => {
    const s = new Sim();
    s.develop(A);
    s.sees(B);
    expect(s.steps).toEqual(['implement 1 completed', 'review 1 ready']);
    expect(s.issue().revision).toBe(B);
  });

  it('shows a refusal to the human once and adds the explanation later', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'approved');
    s.sees(A, { requests: [request('1')] });
    const { id } = s.issue();
    s.report('succeeded');
    s.sees(A, { requests: [request('1')] });
    expect(s.step).toBeUndefined();
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'pr_review',
      waitingOn: 'human:maintainer',
      refusalReason: NO_EXPLANATION,
    });
    s.sees(A, {
      requests: [request('1')],
      refusal: { executionId: id, reason: 'Out of scope' },
    });
    expect(s.task.refusalReason).toBe('Out of scope');
    nothing(s.sees(A, { requests: [request('1')] }));
    // Another request is new work and clears the explanation.
    s.sees(A, { requests: [request('1'), request('2')] });
    expect(s.causes).toEqual(['human:2']);
    expect(s.task).toMatchObject({ status: 'waiting' });
    expect(s.task.refusalReason).toBeUndefined();
  });

  it('may still be approved by people after a refusal', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'approved');
    s.sees(A, { requests: [request('1')] });
    s.issue();
    s.report('succeeded', { refusalReason: 'No' });
    s.sees(A, { requests: [request('1')] });
    s.sees(A, { decision: 'approved' });
    expect(s.task).toMatchObject({
      statusReason: 'merge',
      refusalReason: 'No',
    });
  });

  it('joins the causes known before the order and keeps later ones', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'approved');
    s.sees(A, { requests: [request('1')], mergeable: 'conflicting' });
    s.sees(A, {
      requests: [request('1'), request('2', 'bob')],
      mergeable: 'conflicting',
    });
    expect(s.steps.at(-1)).toBe('fix 1 ready');
    expect(s.causes).toEqual(['human:1', `conflict:${A}`, 'human:2']);
    const { prompt } = s.issue();
    expect(prompt).toContain('note 1');
    expect(prompt).toContain('note 2');
    expect(prompt).toContain('conflicts');

    const all = [request('1'), request('2', 'bob'), request('3')];
    s.sees(A, { requests: all, mergeable: 'conflicting' });
    expect(s.steps.at(-1)).toBe('fix 1 active');
    expect(s.causes).not.toContain('human:3');
    // The commit of the fix hides the third request from the provider.
    s.report('succeeded');
    s.sees(B);
    expect(s.steps.at(-1)).toBe('fix 2 ready');
    expect(s.causes).toEqual(['human:3']);
  });

  it('delivers a request as it reads when the order is given', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'approved');
    s.sees(A, { requests: [request('1')] });
    s.sees(A, { requests: [request('1', 'alice', 'note 1, line 7')] });
    expect(s.issue().prompt).toContain('note 1, line 7');
    expect(
      s.sees(A, { requests: [request('1', 'alice', 'too late')] }).causes,
    ).toBeUndefined();
  });

  it('tries a conflict once for each commit', () => {
    const s = new Sim();
    s.issue();
    s.report('succeeded');
    s.sees(A, { mergeable: 'conflicting' });
    // Nobody reviews code that cannot be merged.
    expect(s.steps).toEqual(['implement 1 completed', 'fix 1 ready']);
    s.issue();
    s.report('succeeded');
    s.sees(A, { mergeable: 'conflicting' });
    expect(s.task.statusReason).toBe('pr_review');
    nothing(s.sees(A, { mergeable: 'conflicting' }));
    s.sees(C, { mergeable: 'conflicting' });
    expect(s.steps.at(-1)).toBe('fix 2 ready');
    expect(s.causes).toEqual([`conflict:${C}`]);
  });

  it('drops a fix nobody started when its causes are gone', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'approved');
    s.sees(A, { mergeable: 'conflicting' });
    expect(s.steps.at(-1)).toBe('fix 1 ready');
    s.sees(A, { mergeable: 'unknown' });
    expect(s.steps.at(-1)).toBe('fix 1 ready');
    s.sees(A);
    expect(s.steps.at(-1)).toBe('fix 1 canceled');
    expect(s.task.statusReason).toBe('pr_review');
    // The base branch moved again; the round was never used.
    s.sees(A, { mergeable: 'conflicting' });
    expect(s.step).toMatchObject({ definition: 'fix', iteration: 1 });
    expect(s.causes).toEqual([`conflict:${A}`]);
  });

  it('forgets a request its author took back before anyone got it', () => {
    const s = new Sim();
    s.develop(A);
    s.issue();
    s.sees(A, { requests: [request('1')] });
    s.sees(B, { reviewers: [{ name: 'alice', state: 'APPROVED' }] });
    s.report('succeeded');
    s.sees(B);
    expect(s.steps.at(-1)).toBe('review 2 ready');
  });

  it('puts a request of a human before a review nobody started', () => {
    const s = new Sim();
    s.develop(A);
    s.sees(A, { requests: [request('1')] });
    expect(s.steps).toEqual([
      'implement 1 completed',
      'review 1 canceled',
      'fix 1 ready',
    ]);
    s.issue();
    s.report('succeeded');
    s.sees(B);
    expect(s.step).toMatchObject({ definition: 'review', iteration: 1 });
    expect(s.issue().prompt).toContain('note 1');
  });

  it('returns a draft to the human', () => {
    const s = new Sim();
    s.develop(A);
    s.sees(A, { state: 'draft' });
    expect(s.steps.at(-1)).toBe('review 1 canceled');
    expect(s.task.statusReason).toBe('pr_review');
    s.sees(A);
    expect(s.steps.at(-1)).toBe('review 1 ready');
  });

  it.each([
    ['merged', 'done', 'changed'],
    ['closed', 'canceled', null],
  ] as const)(
    'ends everything when the change is %s, also during work',
    (state, status, outcome) => {
      const s = new Sim({ t: [], next: ['t'] });
      s.develop(A);
      s.review(A, 'changes_requested');
      s.issue();
      const { effects } = s.sees(A, { state });
      expect(s.task).toMatchObject({ status, outcome });
      expect(s.steps.at(-1)).toBe('fix 1 canceled');
      expect(s.board.assignments.every(a => a.endedAt)).toBe(true);
      expect(s.board.executions!.at(-1)!.state).toBe('interrupted');
      const next = s.board.tasks.find(t => t.id === 'next')!;
      expect(next.status).toBe(state === 'merged' ? 'waiting' : 'planned');
      expect(stepsOf(s.board, 'next')).toHaveLength(state === 'merged' ? 1 : 0);
      expect(effects ?? []).toHaveLength(state === 'merged' ? 0 : 1);
      nothing(s.sees(A, { state }));
    },
  );

  it('ignores another pull request', () => {
    const s = new Sim();
    s.develop(A);
    expect(s.sees(B, { number: 2, state: 'merged' }).tasks).toEqual([]);
  });
});

describe('results that do not come', () => {
  const finished = () => {
    const s = new Sim();
    s.issue();
    s.report('succeeded');
    return s;
  };
  const later = (s: Sim, ms: number) => {
    s.seconds += ms / 1000;
  };

  it('counts only confirmed absence and accepts a late pull request', () => {
    const s = finished();
    s.observe({ kind: 'missing' });
    later(s, EVIDENCE_LIMIT_MS / 2);
    s.observe({ kind: 'missing' });
    s.observe({ kind: 'unavailable', reason: '503' });
    later(s, 10 * EVIDENCE_LIMIT_MS);
    nothing(s.observe({ kind: 'unavailable', reason: '503' }));
    s.observe({ kind: 'missing' });
    expect(s.steps).toEqual(['implement 1 settling']);
    later(s, EVIDENCE_LIMIT_MS / 2);
    s.observe({ kind: 'missing' });
    expect(s.step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'no_evidence',
    });
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
    });
    // The attempt itself was a success, and waiting costs no more writes.
    expect(s.board.executions![0].state).toBe('succeeded');
    later(s, EVIDENCE_LIMIT_MS);
    nothing(s.observe({ kind: 'missing' }));
    s.sees(A);
    expect(s.steps).toEqual(['implement 1 completed', 'review 1 ready']);
  });

  it('treats a draft as no result and an unclear answer as no information', () => {
    const s = finished();
    s.observe({ kind: 'undetermined', reason: 'two pull requests' });
    later(s, 2 * EVIDENCE_LIMIT_MS);
    s.sees(A, { state: 'draft' });
    expect(s.steps).toEqual(['implement 1 settling']);
    later(s, EVIDENCE_LIMIT_MS);
    s.sees(A, { state: 'draft' });
    expect(s.step?.problem).toBe('no_evidence');
  });

  it('waits for the verdict of REV within the same limit', () => {
    const s = new Sim();
    s.develop(A);
    s.issue();
    s.report('succeeded');
    s.sees(A);
    expect(s.steps.at(-1)).toBe('review 1 settling');
    later(s, EVIDENCE_LIMIT_MS);
    s.sees(A);
    expect(s.step?.problem).toBe('no_evidence');
    s.sees(A, { verdict: s.verdict('approved') });
    expect(s.task.statusReason).toBe('pr_review');
  });

  it.each(['failed', 'interrupted'] as const)(
    'leaves a %s attempt to the human, even with a pull request',
    state => {
      const s = new Sim();
      s.issue();
      s.report(state, { error: 'boom' });
      expect(s.step).toMatchObject({
        state: 'waiting_for_human',
        problem: state,
        problemDetail: 'boom',
      });
      expect(s.task).toMatchObject({
        status: 'needs_human',
        statusReason: 'error',
      });
      s.sees(A);
      expect(s.steps).toEqual(['implement 1 waiting_for_human']);
      expect(s.task.pr?.sha).toBe(A);
      nothing(s.sees(A));
    },
  );

  it('puts an order that never reached the work back in the queue', () => {
    const s = new Sim();
    s.issue();
    s.change(draft => returnStep(draft, 'as-run-1'));
    expect(s.step).toMatchObject({
      state: 'ready',
      iteration: 1,
      assignmentId: null,
      sealedAt: null,
    });
  });

  it('counts from the first reading that showed nothing', () => {
    const at = (s: number) => new Date(T0 + s * 1000);
    const first = countMissing(null, at(0));
    expect(first.missingMs).toBe(0);
    expect(countMissing(first, at(15)).missingMs).toBe(15_000);
    const paused = { ...first, missingMs: 15_000, lastMissingAt: null };
    expect(countMissing(paused, at(900)).missingMs).toBe(15_000);
  });
});

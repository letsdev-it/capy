import { withdraw } from '../board/commands';
import type { Capy } from '../board/types';
import { EVIDENCE_LIMIT_MS } from './blocks/capy/codeSteps';
import { confirmNoChange, FRESH_MS, retryStep, stepActions } from './operator';
import { A, B, request, Sim } from './sim';
import type { PullRequestObservation } from './types';

const human = { kind: 'human' as const, id: 'anna' };

const capyOfRun = (s: Sim, status: Capy['status']): Capy => ({
  capyId: 'c',
  assignmentId: s.board.assignments[0].id,
  name: 'c',
  herd: 'developer',
  host: 'h',
  status,
  waitingFor: null,
  statusChangedAt: s.now,
  acceptedAt: null,
  retiredAt: null,
});

/** DEV finished and the provider keeps showing no pull request. */
const withoutResult = () => {
  const s = new Sim();
  s.issue();
  s.report('succeeded');
  s.observe({ kind: 'missing' });
  s.seconds += EVIDENCE_LIMIT_MS / 1000;
  s.observe({ kind: 'missing' });
  expect(s.step?.problem).toBe('no_evidence');
  return s;
};
const failed = () => {
  const s = new Sim();
  s.issue();
  s.board.capies.push(capyOfRun(s, 'busy'));
  s.report('failed', { error: 'boom' });
  s.board.capies[0].status = 'error';
  return s;
};

const decide = (
  s: Sim,
  command: typeof retryStep,
  observation?: Partial<PullRequestObservation>,
  over: { version?: number; stepId?: string } = {},
) =>
  s.command((board, now) =>
    command(
      board,
      {
        taskId: 't',
        version: s.task.version,
        stepId: s.step!.id,
        ...(observation
          ? {
              observation: {
                at: now,
                ...observation,
              } as PullRequestObservation,
            }
          : {}),
        ...over,
      },
      human,
      now,
    ),
  );
const pr = (state: 'open' | 'draft' | 'closed', sha = A) => ({
  kind: 'confirmed' as const,
  pr: { number: 1, sha, url: 'https://example.org/1', state },
});

describe('retryStep', () => {
  it('starts another attempt of the same step after a failure', () => {
    const s = failed();
    const { id } = s.step!;
    expect(stepActions(s.board, s.task)).toEqual(['retry']);
    expect(decide(s, retryStep)).toEqual([]);
    expect(s.step).toMatchObject({
      id,
      iteration: 1,
      state: 'ready',
      problem: null,
      assignmentId: 'as-run-1',
    });
    expect(s.board.capies[0].status).toBe('idle');
    expect(s.task).toMatchObject({
      status: 'waiting',
      statusReason: 'capy',
      waitingOn: 'role:developer',
    });
    const again = s.issue();
    expect(again).toMatchObject({ id: 'run-2', stepId: id });
    expect(s.board.executions!.map(e => e.state)).toEqual([
      'failed',
      'running',
    ]);
    // The end of the first attempt is reported once more.
    s.change(draft => {
      const old = s.board.executions![0];
      draft.executions.set(old.id, { ...old });
    });
    expect(s.step).toMatchObject({ state: 'active' });
  });

  it('keeps the causes of the first order; later ones wait', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'approved');
    s.sees(A, { requests: [request('1')] });
    const first = s.issue().prompt;
    s.report('failed');
    s.sees(A, { requests: [request('1'), request('2')] });
    expect(decide(s, retryStep)).toEqual([]);
    s.sees(A, { requests: [request('1'), request('2')] });
    expect(s.causes).toEqual(['human:1']);
    expect(s.issue().prompt).toBe(first);
    s.report('succeeded');
    s.sees(B);
    expect(s.causes).toEqual(['human:2']);
  });

  it('reviews the commit that is there when the review is repeated', () => {
    const s = new Sim();
    s.develop(A);
    s.issue();
    s.report('failed');
    s.sees(B);
    decide(s, retryStep);
    s.sees(B);
    expect(s.step).toMatchObject({ definition: 'review', iteration: 1 });
    expect(s.issue().revision).toBe(B);
  });

  it('needs a fresh reading when only the result is missing', () => {
    const s = withoutResult();
    const old = new Date(s.now.getTime() - FRESH_MS);
    expect(decide(s, retryStep)).toEqual(['reading_required']);
    expect(decide(s, retryStep, { kind: 'missing', at: old })).toEqual([
      'reading_required',
    ]);
    for (const kind of ['unavailable', 'undetermined'] as const) {
      expect(decide(s, retryStep, { kind, reason: '503' })).toEqual([
        'provider_unavailable',
      ]);
    }
    expect(decide(s, retryStep, pr('open'))).toEqual(['result_found']);
    // DEV has to finish a draft.
    expect(decide(s, retryStep, pr('draft'))).toEqual([]);
    expect(s.step).toMatchObject({ state: 'ready', evidence: null });
  });

  it('brings back a Capy its host lost while the step was waiting', () => {
    const s = new Sim();
    s.develop(A);
    s.board.capies.push(capyOfRun(s, 'error'));
    s.review(A, 'changes_requested');
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'error',
    });
    expect(stepActions(s.board, s.task)).toEqual(['retry']);
    expect(decide(s, retryStep)).toEqual([]);
    expect(s.board.capies[0].status).toBe('idle');
    expect(s.task.statusReason).toBe('capy');
  });

  it('refuses decisions about something that has changed', () => {
    const s = failed();
    expect(decide(s, retryStep, undefined, { version: 1 })).toEqual([
      'stale_version',
    ]);
    expect(decide(s, retryStep, undefined, { stepId: 't:9' })).toEqual([
      'step_changed',
    ]);
    decide(s, retryStep);
    expect(stepActions(s.board, s.task)).toEqual([]);
    expect(decide(s, retryStep)).toEqual(['decision_not_allowed']);
  });
});

describe('confirmNoChange', () => {
  it('finishes the task and frees what depends on it', () => {
    const s = new Sim({ t: [], next: ['t'] });
    s.issue();
    s.report('succeeded');
    s.observe({ kind: 'missing' });
    s.seconds += EVIDENCE_LIMIT_MS / 1000;
    s.observe({ kind: 'missing' });
    expect(stepActions(s.board, s.task)).toEqual(['retry', 'no_change']);
    expect(decide(s, confirmNoChange, { kind: 'missing' })).toEqual([]);
    expect(s.task).toMatchObject({ status: 'done', outcome: 'no_change' });
    expect(s.steps).toEqual(['implement 1 completed']);
    expect(s.board.assignments[0].endedAt).not.toBeNull();
    expect(s.board.tasks.find(t => t.id === 'next')!.status).toBe('waiting');
    // A pull request that appears afterwards is nobody's business.
    expect(s.sees(A).tasks).toEqual([]);
  });

  it.each([
    ['an open pull request', pr('open'), 'result_found'],
    ['a draft', pr('draft'), 'decision_not_allowed'],
    [
      'no answer',
      { kind: 'unavailable', reason: '503' },
      'provider_unavailable',
    ],
    ['no reading', undefined, 'reading_required'],
  ])('is refused with %s', (_name, observation, code) => {
    const s = withoutResult();
    expect(
      decide(s, confirmNoChange, observation as PullRequestObservation),
    ).toEqual([code]);
    expect(s.task.status).toBe('needs_human');
  });

  it('is no answer to a failure', () => {
    expect(decide(failed(), confirmNoChange, { kind: 'missing' })).toEqual([
      'decision_not_allowed',
    ]);
  });
});

describe('cancelling a task that waits for a decision', () => {
  const cancel = (s: Sim) =>
    s.command((board, now) =>
      withdraw(
        board,
        {
          item: { kind: 'task', id: 't' },
          version: s.task.version,
          as: 'canceled',
        },
        human,
        now,
      ),
    );

  it('ends its step', () => {
    const s = failed();
    expect(cancel(s)).toEqual([]);
    expect(s.steps).toEqual(['implement 1 canceled']);
    expect(s.task.status).toBe('canceled');
  });

  it('leaves an open pull request to the provider', () => {
    const s = failed();
    s.sees(A);
    expect(cancel(s)).toEqual(['active_pr']);
  });
});

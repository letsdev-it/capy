import { workView } from '../views';
import { checksOf } from './blocks/capy/checks';
import { type WorkflowDefinition, workflowProblems } from './definition';
import { answerQuestion } from './operator';
import { taskWorkflow } from './position';
import { A, B, C, request, Sim } from './sim';
import { lastAttempt, stepsOf } from './state';
import { developmentV4, developmentV5 } from './workflows';

const by = { kind: 'human' as const, id: 'user:default/anna' };
const good = [{ name: 'test', state: 'success' }];
const bad = [
  { name: 'lint', state: 'success' },
  { name: 'test', state: 'failure', url: 'https://example.org/run/1' },
];
const start = (w: WorkflowDefinition = developmentV5) => new Sim({ t: [] }, w);
/** DEV pushed `sha`, and the checks have not shown up yet. */
const pushed = (w?: WorkflowDefinition) => {
  const s = start(w);
  s.develop(A);
  return s;
};
const later = (s: Sim, seconds: number) => {
  s.seconds += seconds;
  return s;
};
const answer = (s: Sim, value: string, comment?: string) =>
  s.command((b, now) =>
    answerQuestion(
      b,
      {
        taskId: 't',
        version: s.task.version,
        stepId: s.step!.id,
        value,
        comment,
      },
      by,
      now,
    ),
  );
const last = (s: Sim) => stepsOf(s.board, 't').at(-1)!;
const prompt = (s: Sim) => s.issue().prompt;

describe('what the checks of a commit say together', () => {
  const review = {
    decision: 'pending' as const,
    reviewers: [],
    requests: [],
    checks: [] as { name: string; state: string }[],
  };
  it.each([
    [[], 'none'],
    [['success', 'neutral', 'skipped'], 'passed'],
    [['success', 'failure'], 'failed'],
    [['cancelled'], 'failed'],
    [['failure', 'in_progress'], 'running'],
    [['pending'], 'running'],
    [['unknown'], 'unknown'],
  ])('%j is %s', (states, expected) => {
    const checks = states.map(state => ({ name: state, state }));
    expect(checksOf({ ...review, checks }).state).toBe(expected);
  });
  it('waits for a job that has no check yet', () => {
    const checks = [{ name: 'build', state: 'success' }];
    expect(checksOf({ ...review, checks, checksRunning: true }).state).toBe(
      'running',
    );
  });
  it('knows nothing without a reading', () => {
    expect(checksOf(undefined).state).toBe('unknown');
  });
});

describe('a block that waits for CI', () => {
  it('is in a valid workflow', () => {
    expect(workflowProblems(developmentV5)).toEqual([]);
  });

  it('keeps the change from REV until the checks passed', () => {
    const s = pushed();
    expect(s.step).toMatchObject({ definition: 'checks', state: 'settling' });
    expect(s.task).toMatchObject({
      status: 'waiting',
      statusReason: 'result',
      waitingOn: 'provider:git',
    });
    expect(workView(s.board, [], [], 1, s.now)).toEqual([
      expect.objectContaining({
        order: 'checks',
        role: null,
        waiting: { kind: 'result' },
      }),
    ]);
    expect(taskWorkflow(s.board, s.task)!.current).toBe('checks');
    later(s, 60).sees(A, { checks: [{ name: 'test', state: 'queued' }] });
    expect(s.step!.definition).toBe('checks');
    s.sees(A, { checks: good });
    expect(s.step!.definition).toBe('review');
    expect(s.causes).toEqual([]);
  });

  it('does not trust the first check that passes right after a push', () => {
    const s = pushed();
    s.sees(A, { checks: good });
    expect(s.step!.definition).toBe('checks');
    later(s, 30).sees(A, { checks: good });
    expect(s.step!.definition).toBe('review');
  });

  it('goes on without checks only after some time', () => {
    const s = pushed();
    later(s, 60).sees(A);
    expect(s.step!.definition).toBe('checks');
    later(s, 60).sees(A);
    expect(s.step!.definition).toBe('review');
    expect(stepsOf(s.board, 't')[1].variables).toMatchObject({
      result: 'none',
      failures: 0,
    });
  });

  it('asks a person when CI cannot be read for too long', () => {
    const s = pushed();
    const unknown = { checks: [{ name: 'CI', state: 'unknown' }] };
    later(s, 3000).sees(A, unknown);
    expect(s.step!.definition).toBe('checks');
    later(s, 600).observe({ kind: 'unavailable', reason: 'down' });
    // The limit counts, whether or not the provider answers.
    s.sees(A, unknown);
    expect(s.step).toMatchObject({
      definition: 'checks_help',
      state: 'waiting_for_human',
    });
    expect(s.step!.question).toContain('late');
  });

  it('sends what failed to the same DEV, once', () => {
    const s = pushed();
    const developer = stepsOf(s.board, 't')[0].assignmentId;
    s.sees(A, { checks: bad });
    expect(s.step).toMatchObject({
      definition: 'fix',
      state: 'ready',
      assignmentId: developer,
    });
    expect(s.causes).toHaveLength(1);
    const text = prompt(s);
    expect(text).toContain('- test: failure (https://example.org/run/1)');
    expect(text).not.toContain('lint: success');
    expect(text).toContain('question/form tool');
    s.report('succeeded');
    s.sees(B);
    expect(s.step).toMatchObject({
      definition: 'checks',
      input: { revision: B },
    });
    later(s, 30).sees(B, { checks: good });
    expect(s.step!.definition).toBe('review');
    expect(stepsOf(s.board, 't').map(x => x.definition)).toEqual([
      'implement',
      'checks',
      'fix',
      'checks',
      'review',
    ]);
  });

  /** CI fails for the third time in a row. */
  const stuck = () => {
    const s = pushed();
    s.sees(A, { checks: bad });
    s.develop(B);
    s.sees(B, { checks: bad });
    expect(s.step!.definition).toBe('fix');
    s.develop(C);
    s.sees(C, { checks: bad });
    return s;
  };

  it('asks a person after two tries', () => {
    const s = stuck();
    expect(s.step).toMatchObject({
      definition: 'checks_help',
      state: 'waiting_for_human',
    });
    expect(s.step!.question).toContain('test (failure)');
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
    });
    // Reading the same again changes nothing.
    s.sees(C, { checks: bad });
    expect(s.step!.definition).toBe('checks_help');
  });

  it('gives DEV the answer together with what failed', () => {
    const s = stuck();
    expect(answer(s, 'fix')).toEqual(['comment_required']);
    expect(answer(s, 'fix', 'Use the old port')).toEqual([]);
    s.sees(C, { checks: bad });
    expect(s.step!.definition).toBe('fix');
    const text = prompt(s);
    expect(text).toContain('Use the old port');
    expect(text).toContain('- test: failure');
  });

  it('can check the same commit again', () => {
    const s = stuck();
    answer(s, 'again');
    s.sees(C, { checks: [{ name: 'test', state: 'in_progress' }] });
    expect(s.step!.definition).toBe('checks');
    later(s, 30).sees(C, { checks: good });
    expect(s.step!.definition).toBe('review');
    expect(last(s).input.revision).toBe(C);
  });

  it('asks again when the same commit fails again', () => {
    const s = stuck();
    answer(s, 'again');
    s.sees(C, { checks: bad });
    expect(s.step).toMatchObject({
      definition: 'checks_help',
      state: 'waiting_for_human',
    });
  });

  it('can go on to the review although CI fails', () => {
    const s = stuck();
    answer(s, 'review');
    s.sees(C, { checks: bad });
    expect(s.step!.definition).toBe('review');
    s.issue();
    s.report('succeeded');
    s.sees(C, { checks: bad, verdict: s.verdict('approved') });
    // Somebody has decided about this commit; nobody is asked twice.
    expect(s.step).toBeUndefined();
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'pr_review',
    });
  });

  it('asks a person when DEV leaves the commit as it is', () => {
    const s = pushed();
    s.sees(A, { checks: bad });
    const id = s.issue().id;
    s.report('succeeded');
    s.sees(A, {
      checks: bad,
      refusal: { executionId: id, reason: 'The runner has no disk left' },
    });
    expect(s.step).toMatchObject({
      definition: 'checks_help',
      state: 'waiting_for_human',
    });
    expect(s.step!.question).toContain('The runner has no disk left');
  });

  it('leaves a refusal of what REV asked for to people, as before', () => {
    const s = pushed();
    later(s, 30).sees(A, { checks: good });
    s.issue();
    s.report('succeeded');
    s.sees(A, { checks: good, verdict: s.verdict('changes_requested') });
    expect(s.step!.definition).toBe('fix');
    s.issue();
    s.report('succeeded');
    s.sees(A, { checks: good });
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('pr_review');
  });

  it('counts the tries anew after the checks passed', () => {
    const s = pushed();
    s.sees(A, { checks: bad });
    s.develop(B);
    later(s, 30).sees(B, { checks: good });
    s.issue();
    s.report('succeeded');
    s.sees(B, { checks: good, verdict: s.verdict('changes_requested') });
    s.develop(C);
    s.sees(C, { checks: bad });
    expect(s.step!.definition).toBe('fix');
    expect(
      stepsOf(s.board, 't')
        .filter(x => x.definition === 'checks')
        .map(x => x.variables!.failures),
    ).toEqual([1, 0, 1]);
  });

  it('starts anew for a commit that came in the meantime', () => {
    const s = pushed();
    s.sees(B);
    expect(s.step).toMatchObject({
      definition: 'checks',
      input: { revision: B },
    });
  });

  it('gives way to people, conflicts and a merge', () => {
    const asked = pushed();
    asked.sees(A, { requests: [request('h1')] });
    expect(asked.step!.definition).toBe('fix');
    const conflicting = pushed();
    conflicting.sees(A, { mergeable: 'conflicting' });
    expect(conflicting.causes).toEqual([`conflict:${A}`]);
    const merged = pushed();
    merged.sees(A, { state: 'merged' });
    expect(merged.task.status).toBe('done');
  });

  it('responds to both when a person asks and CI fails at once', () => {
    const s = pushed();
    s.sees(A, { checks: bad, requests: [request('h1')] });
    expect(s.step!.definition).toBe('fix');
    expect(s.causes).toContain('human:h1');
    expect(s.steps.filter(x => x.startsWith('fix'))).toHaveLength(1);
  });
});

describe('a pull request whose checks fail later', () => {
  const approved = (w?: WorkflowDefinition) => {
    const s = start(w);
    s.develop(A);
    if (s.step!.definition === 'checks') later(s, 30).sees(A, { checks: good });
    s.issue();
    s.report('succeeded');
    s.sees(A, { checks: good, verdict: s.verdict('approved') });
    expect(s.step).toBeUndefined();
    return s;
  };

  it('goes back to the block that waits for them', () => {
    const s = approved();
    s.sees(A, { checks: [{ name: 'test', state: 'in_progress' }] });
    expect(s.step).toBeUndefined();
    s.sees(A, { checks: bad });
    expect(s.step!.definition).toBe('fix');
    expect(prompt(s)).toContain('- test: failure');
  });

  it('may go straight to DEV without that block, once for a commit', () => {
    const w: WorkflowDefinition = JSON.parse(JSON.stringify(developmentV4));
    w.blocks.pull_request.next.checks_failed = 'fix';
    expect(workflowProblems(w)).toEqual([]);
    const s = approved(w);
    s.sees(A, { checks: bad });
    expect(s.step!.definition).toBe('fix');
    expect(s.causes).toEqual([`checks:${A}`]);
    s.issue();
    s.report('succeeded');
    s.sees(A, { checks: bad });
    expect(s.step).toBeUndefined();
    expect(s.task.status).toBe('needs_human');
  });

  it('stays with people in workflows that do not use it', () => {
    const s = approved(developmentV4);
    s.sees(A, { checks: bad });
    expect(s.step).toBeUndefined();
    expect(lastAttempt(s.board, last(s).id)!.state).toBe('succeeded');
  });
});

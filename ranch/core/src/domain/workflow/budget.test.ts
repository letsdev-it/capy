import type { BoardExecution } from '../board/types';
import { workView } from '../views';
import { budgetLeft, runnerLimits, showUsd } from './budget';
import { type WorkflowDefinition, workflowProblems } from './definition';
import { raiseBudget, retryStep, stepActions } from './operator';
import { taskWorkflow } from './position';
import { A, Sim } from './sim';
import { attemptsOf, lastAttempt } from './state';
import { developmentV4, developmentV5, reviewedTextV3 } from './workflows';

const by = { kind: 'human' as const, id: 'user:default/anna' };
const MIN = 60_000;
const used = (costUsd?: number, output = 100): BoardExecution['usage'] => ({
  tokens: { input: 0, output, reasoning: 0, cacheRead: 5000, cacheWrite: 0 },
  ...(costUsd === undefined ? {} : { costUsd }),
  workedMs: MIN,
});
/** A copy with these settings on one of its Capies. */
const having = (
  w: WorkflowDefinition,
  block: string,
  settings: Record<string, unknown>,
): WorkflowDefinition => {
  const copy = JSON.parse(JSON.stringify(w));
  Object.assign(copy.blocks[block].config, settings);
  return copy;
};
const decide = (s: Sim, command: typeof retryStep) =>
  s.command((b, now) =>
    command(
      b,
      { taskId: 't', version: s.task.version, stepId: s.step!.id },
      by,
      now,
    ),
  );
const stop = (
  s: Sim,
  stopped: NonNullable<BoardExecution['stopped']>,
  usage = used(),
) => s.report('failed', { stopped, usage, error: `because of ${stopped}` });

describe('limits of a Capy', () => {
  it('has usual ones, and those of its block', () => {
    const s = new Sim({ t: [] }, developmentV4);
    expect(runnerLimits(s.board, s.step!)).toEqual({
      silenceMs: 15 * MIN,
      workMs: 120 * MIN,
    });
    const w = having(developmentV4, 'developer', {
      silence: '5',
      work: '30',
      budget_usd: 1.5,
      budget_tokens: 1000,
    });
    expect(workflowProblems(w)).toEqual([]);
    const own = new Sim({ t: [] }, w);
    expect(runnerLimits(own.board, own.step!)).toEqual({
      silenceMs: 5 * MIN,
      workMs: 30 * MIN,
      costUsd: 1.5,
      tokens: 1000,
    });
  });

  it.each([{ silence: '7' }, { budget_usd: 0 }, { budget_tokens: 1.5 }])(
    'does not take %j',
    settings => {
      expect(
        workflowProblems(having(developmentV5, 'reviewer', settings)),
      ).not.toEqual([]);
    },
  );

  it('tries again by itself when a Capy gets stuck, but only once', () => {
    const s = new Sim({ t: [] }, developmentV4);
    s.issue();
    stop(s, 'stuck');
    expect(s.step).toMatchObject({ state: 'ready', problem: null });
    expect(s.task.status).toBe('waiting');
    const { prompt } = s.issue();
    expect(prompt).toMatch(
      /^Your last attempt at this order was stopped, because it showed no sign/,
    );
    expect(prompt).toContain('You are responsible for the DEV assignment');
    stop(s, 'stuck');
    expect(s.step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'stuck',
      problemDetail: 'because of stuck',
    });
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'error',
    });
    expect(attemptsOf(s.board, s.step!.id)).toHaveLength(2);
    // A person may still let it try.
    expect(decide(s, retryStep)).toEqual([]);
    s.develop(A);
    expect(s.step!.definition).toBe('review');
  });

  it('makes an idle Capy of one that got stuck', () => {
    const s = new Sim({ t: [] }, developmentV4);
    s.issue();
    const [assignment] = s.board.assignments;
    s.board.capies = [
      {
        capyId: 'c',
        name: 'c',
        assignmentId: assignment.id,
        host: 'h',
        herd: 'developer',
        status: 'error',
        waitingFor: null,
      } as any,
    ];
    stop(s, 'stuck');
    expect(s.board.capies[0].status).toBe('idle');
  });

  it('asks a person at once when the work took too long', () => {
    const s = new Sim({ t: [] }, developmentV4);
    s.issue();
    stop(s, 'time');
    expect(s.step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'time',
    });
    expect(stepActions(s.board, s.task)).toEqual(['retry']);
  });

  it('keeps other failures as they were', () => {
    const s = new Sim({ t: [] }, developmentV4);
    s.issue();
    s.report('failed', { error: 'boom', usage: used(0.1) });
    expect(s.step!.problem).toBe('failed');
    decide(s, retryStep);
    expect(s.issue().prompt).not.toContain('was stopped');
  });
});

it.each([
  [0, '$0.00'],
  [12.345, '$12.35'],
  [0.5, '$0.50'],
  [0.0421, '$0.0421'],
  [0.002, '$0.0020'],
  [0.00069, '$0.00069'],
  [0.000042, '$0.000042'],
  [0.00000005, '$0.000000050'],
])('says %d dollars as %s', (usd, text) => {
  expect(showUsd(usd)).toBe(text);
});

describe('the budget of a Capy block', () => {
  /** A text that REV sends back; the author may use one dollar for all of it. */
  const sentBack = (first: number | undefined, settings: object) => {
    const s = new Sim(
      { t: [] },
      having(reviewedTextV3, 'writer', settings as Record<string, unknown>),
      'reviewed_text',
    );
    s.issue();
    s.report('succeeded', {
      answer: JSON.stringify({ result: 'A text' }),
      usage: used(first),
    });
    s.issue();
    s.report('succeeded', {
      answer: JSON.stringify({ result: 'change', reason: 'No.' }),
      usage: used(9),
    });
    return s;
  };

  it('is for all uses of the block together, and for no other block', () => {
    const s = sentBack(0.7, { budget_usd: 1 });
    expect(s.step).toMatchObject({ definition: 'rework', state: 'ready' });
    expect(budgetLeft(s.board, s.step!)).toEqual({ costUsd: 0.3 });
  });

  it('stops before the next round when nothing is left, until it is raised', () => {
    const s = sentBack(1.1, { budget_usd: 1 });
    expect(s.step).toMatchObject({
      definition: 'rework',
      state: 'waiting_for_human',
      problem: 'budget',
      problemDetail: 'The budget of $1.00 is used up',
    });
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
    });
    expect(stepActions(s.board, s.task)).toEqual(['raise']);
    expect(workView(s.board, [], [], 1, s.now)[0]).toMatchObject({
      problem: 'budget',
      actions: ['raise'],
    });
    expect(decide(s, retryStep)).toEqual(['decision_not_allowed']);
    expect(decide(s, raiseBudget)).toEqual([]);
    expect(s.step).toMatchObject({ state: 'ready', problem: null, raised: 1 });
    expect(budgetLeft(s.board, s.step!)).toEqual({ costUsd: 0.9 });
  });

  it('asks when the runner ended the work, and goes on after it was raised', () => {
    const s = sentBack(0.5, { budget_usd: 1 });
    s.issue();
    stop(s, 'budget', used(0.6));
    expect(s.step).toMatchObject({ problem: 'budget' });
    decide(s, raiseBudget);
    expect(budgetLeft(s.board, s.step!)).toEqual({ costUsd: 0.9 });
    expect(s.issue().prompt).toContain('it had used up its budget');
    stop(s, 'budget', used(0.95));
    decide(s, raiseBudget);
    expect(s.step!.raised).toBe(2);
    expect(budgetLeft(s.board, s.step!)).toEqual({ costUsd: 0.95 });
  });

  it('counts tokens for models without a price', () => {
    const s = sentBack(undefined, { budget_usd: 1, budget_tokens: 100 });
    expect(s.step).toMatchObject({
      problem: 'budget',
      problemDetail: 'The budget of tokens is used up',
    });
  });

  it('shows what every step has used, with all its attempts', () => {
    const s = new Sim({ t: [] }, developmentV4);
    s.issue();
    stop(s, 'stuck', used(0.2));
    s.issue();
    s.report('succeeded', { usage: used(0.3, 50) });
    s.sees(A);
    const [implement, review] = taskWorkflow(s.board, s.task)!.steps;
    expect(implement.usage).toEqual({ costUsd: 0.5, tokens: 150 });
    expect(review.usage).toBeNull();
    s.issue();
    s.report('succeeded', { usage: used() });
    expect(taskWorkflow(s.board, s.task)!.steps[1].usage).toEqual({
      costUsd: null,
      tokens: 100,
    });
    expect(lastAttempt(s.board, s.step!.id)!.usage!.workedMs).toBe(MIN);
  });
});

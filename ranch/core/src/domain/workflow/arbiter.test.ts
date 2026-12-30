import { workflowProblems, WorkflowDefinition } from './definition';
import { taskWorkflow } from './position';
import { A, B, C, request, Sim } from './sim';
import { developmentV1, developmentV2, developmentV3 } from './workflows';

const D = 'd'.repeat(40);
const E = 'e'.repeat(40);
const F = 'f'.repeat(40);
const decide = (result: 'dev' | 'rev', reason = 'Because.') =>
  JSON.stringify({ result, reason });

/** REV asks for changes in three rounds, each on another commit. */
const disputeIn = (workflow: WorkflowDefinition) => {
  const s = new Sim({ t: [] }, workflow);
  s.develop(A);
  s.review(A, 'changes_requested', 'r1');
  s.develop(B);
  s.review(B, 'changes_requested', 'r2');
  s.develop(C);
  s.review(C, 'changes_requested', 'r3');
  return s;
};

describe.each([
  ['a limit', developmentV2],
  ['a condition', developmentV3],
])('a dispute of DEV and REV with %s', (_name, workflow) => {
  const dispute = () => disputeIn(workflow);

  it('goes to an arbiter after three rounds', () => {
    const s = dispute();
    expect(s.steps.filter(x => x.startsWith('fix'))).toHaveLength(2);
    expect(s.step).toMatchObject({
      definition: 'arbitrate',
      state: 'ready',
      input: { pullRequest: 1, revision: C },
      assignmentId: null,
    });
    const order = s.issue();
    expect(order.revision).toBe(C);
    expect(order.prompt).toMatch(/3[:.]\nas discussed/);
    expect(order.prompt).toContain('can only read');
    expect(order.prompt).toContain('- "rev": REV is right');
    const { current, visits } = taskWorkflow(s.board, s.task)!;
    expect(current).toBe('arbiter');
    expect(visits).toMatchObject({ rounds: 3, arbitrate: 1, arbiter: 1 });
  });

  it('went on without end in the first version', () => {
    expect(disputeIn(developmentV1).step).toMatchObject({
      definition: 'fix',
      iteration: 3,
    });
  });

  it('goes to people when the arbiter sides with DEV', () => {
    const s = dispute();
    s.issue();
    s.report('succeeded', { answer: decide('dev') });
    s.sees(C);
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('pr_review');
    // Nobody reviews the same commit again, and people can approve it.
    s.sees(C, { decision: 'approved' });
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('merge');
    expect(taskWorkflow(s.board, s.task)).toMatchObject({
      current: 'pull_request',
    });
    s.sees(C, { state: 'merged' });
    expect(s.task.status).toBe('done');
  });

  it('goes back to the same DEV with the decision for REV', () => {
    const s = dispute();
    s.issue();
    s.report('succeeded', { answer: decide('rev', 'It loses data.') });
    s.sees(C);
    expect(s.step).toMatchObject({ definition: 'fix', iteration: 3 });
    expect(s.step!.assignmentId).toBe('as-run-1');
    expect(s.causes).toEqual([expect.stringMatching(/^arbiter:/)]);
    const { prompt } = s.issue();
    expect(prompt).toContain('It loses data.');
    expect(prompt).toContain('binding');
    s.report('succeeded');
    s.sees(D);
    // REV checks the result; a further dispute is for people.
    s.review(D, 'changes_requested', 'r4');
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('pr_review');
  });

  it('counts from the beginning after an approval', () => {
    const s = new Sim({ t: [] }, workflow);
    s.develop(A);
    s.review(A, 'changes_requested', 'r1');
    s.develop(B);
    s.review(B, 'changes_requested', 'r2');
    s.develop(C);
    s.review(C, 'approved', 'r3');
    s.sees(C, { requests: [request('1')] });
    s.issue();
    s.report('succeeded');
    s.sees(D, { requests: [request('1')] });
    s.review(D, 'changes_requested', 'r4');
    expect(s.step!.definition).toBe('fix');
    s.develop(E);
    s.review(E, 'changes_requested', 'r5');
    expect(s.step!.definition).toBe('fix');
    s.develop(F);
    s.review(F, 'changes_requested', 'r6');
    expect(s.step!.definition).toBe('arbitrate');
  });

  it('is settled by people when they are faster', () => {
    const s = dispute();
    s.sees(C, { requests: [request('7')] });
    expect(s.step!.definition).toBe('fix');
    expect(s.causes).toEqual(['human:7']);
    expect(s.issue().prompt).toContain('note 7');
  });

  it('ends for the arbiter when the commit changes while it waits', () => {
    const s = dispute();
    s.sees(D);
    expect(s.steps.at(-1)).toBe('review 4 ready');
  });

  it('lets a merge interrupt the arbiter', () => {
    const s = dispute();
    s.issue();
    s.sees(C, { state: 'merged' });
    expect(s.task.status).toBe('done');
  });

  it('asks the arbiter again for the right form, about the same commit', () => {
    const s = dispute();
    s.issue();
    s.report('succeeded', { answer: 'REV is right.' });
    expect(s.step).toMatchObject({ state: 'ready', problem: 'contract' });
    expect(s.issue().revision).toBe(C);
  });
});

describe('checks of an arbiter', () => {
  it.each<[string, (w: WorkflowDefinition) => void, string]>([
    [
      'a question that nothing disputed leads to',
      w => {
        w.blocks.rounds.next.reached = 'pull_request';
        w.blocks.arbiter.next.rev = 'arbitrate';
      },
      'arbitrate: nothing leads here',
    ],
    [
      'an unknown variable',
      w => {
        w.blocks.arbitrate.config.text = '{{pull_request.author}}';
      },
      'arbitrate: unknown variable {{pull_request.author}}',
    ],
  ])('refuses %s', (_, change, problem) => {
    const w: WorkflowDefinition = JSON.parse(JSON.stringify(developmentV2));
    change(w);
    expect(workflowProblems(w)).toContain(problem);
  });
});

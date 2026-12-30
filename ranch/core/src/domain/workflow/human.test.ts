import { workView } from '../views';
import {
  type WorkflowBlock,
  type WorkflowDefinition,
  workflowProblems,
} from './definition';
import { answerQuestion, continueRun, stepActions } from './operator';
import { taskWorkflow, workflowView } from './position';
import { A, B, request, Sim } from './sim';
import { stepsOf } from './state';
import { developmentV2, developmentV3, reviewedTextV3 } from './workflows';

type HumanConfig = {
  question: string;
  answer: Record<string, unknown> & { type: string };
  comment: 'none' | 'optional';
  comment_required?: string[];
  who?: string;
};

const by = { kind: 'human' as const, id: 'user:default/anna' };
const copy = (w: WorkflowDefinition): WorkflowDefinition =>
  JSON.parse(JSON.stringify(w));
const approval: HumanConfig = {
  question: 'Is it good?',
  answer: {
    type: 'choice',
    options: [
      { id: 'ok', label: 'Approve' },
      { id: 'change', label: 'Has to change' },
    ],
  },
  comment: 'optional',
  comment_required: ['change'],
};
const human = (
  next: Record<string, string>,
  config: Partial<HumanConfig> = {},
  title = 'Approval',
): WorkflowBlock => ({
  type: 'human',
  version: 1,
  title,
  config: { ...approval, ...config },
  next,
});
const answer = (s: Sim, value: unknown, comment?: string) =>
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
const valid = (w: WorkflowDefinition) => {
  expect(workflowProblems(w)).toEqual([]);
  return w;
};
const last = (s: Sim) => stepsOf(s.board, 't').at(-1)!;

describe('a block that asks a person', () => {
  /** A text that a person accepts or sends back. */
  const text = (config: Partial<HumanConfig> = {}) => {
    const w = copy(reviewedTextV3);
    w.blocks.approval = human({ ok: 'done', change: 'redo' }, config);
    w.blocks.redo = {
      ...copy(w).blocks.rework,
      title: 'Redo',
      config: { text: 'Change it: {{approval.comment}}', session: 'continue' },
    };
    w.blocks.critic.next.accept = 'approval';
    return w;
  };
  const written = (w = text(), result = 'A text') => {
    const s = new Sim({ t: [] }, valid(w), 'reviewed_text');
    s.issue();
    s.report('succeeded', { answer: JSON.stringify({ result }) });
    s.issue();
    s.report('succeeded', {
      answer: JSON.stringify({ result: 'accept', reason: 'Fine.' }),
    });
    return s;
  };

  it('shows the question with its values and waits for the one it names', () => {
    const s = written(
      text({ question: 'Is it good?\n\n{{writer.result}}', who: 'Editor' }),
    );
    expect(s.step).toMatchObject({
      definition: 'approval',
      state: 'waiting_for_human',
      problem: null,
      question: 'Is it good?\n\nA text',
      assignmentId: null,
    });
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
      waitingOn: 'human:Editor',
    });
    expect(stepActions(s.board, s.task)).toEqual(['answer']);
    expect(workView(s.board, [], [], 1, s.now)).toEqual([
      expect.objectContaining({
        role: null,
        title: 'Approval',
        question: {
          text: 'Is it good?\n\nA text',
          answer: approval.answer,
          comment: true,
          commentRequired: ['change'],
        },
      }),
    ]);
    expect(taskWorkflow(s.board, s.task)).toMatchObject({
      current: 'approval',
      waiting: false,
    });
  });

  it('waits for the operator when it names nobody', () => {
    expect(written().task.waitingOn).toBe('human:operator');
  });

  it('goes the way of the answer and keeps who gave it', () => {
    const s = written();
    expect(answer(s, 'ok')).toEqual([]);
    expect(s.task.status).toBe('done');
    expect(last(s)).toMatchObject({
      state: 'completed',
      output: { exit: 'ok', value: 'ok', by: by.id },
      variables: {
        result: 'ok',
        results: ['ok'],
        comments: [],
        answered_by: by.id,
      },
    });
    const { moves, steps, visits } = taskWorkflow(s.board, s.task)!;
    expect(moves.slice(-2).map(m => m.block)).toEqual(['approval', 'done']);
    expect(visits.approval).toBe(1);
    expect(steps.at(-1)!.answer).toBe('Approve');
  });

  it('hands the comment on and collects every round', () => {
    const s = written();
    expect(answer(s, 'change', ' Shorter. ')).toEqual([]);
    expect(s.step).toMatchObject({ definition: 'redo', state: 'ready' });
    // The writer goes on in its session.
    expect(s.step!.assignmentId).toBe('as-run-1');
    expect(s.issue().prompt).toContain('Change it: Shorter.');
    s.report('succeeded', { answer: JSON.stringify({ result: 'Short' }) });
    s.issue();
    s.report('succeeded', {
      answer: JSON.stringify({ result: 'accept', reason: 'Fine.' }),
    });
    answer(s, 'ok');
    expect(last(s).variables).toEqual({
      result: 'ok',
      results: ['change', 'ok'],
      comments: ['Shorter.'],
      answered_by: by.id,
    });
  });

  it.each([
    ['nope', undefined, 'invalid_answer'],
    [true, undefined, 'invalid_answer'],
    ['change', undefined, 'comment_required'],
    ['change', '  ', 'comment_required'],
  ])('refuses %j with the comment %j', (value, comment, code) => {
    const s = written();
    expect(answer(s, value, comment)).toEqual([code]);
    expect(s.step!.state).toBe('waiting_for_human');
  });

  it('takes one answer only', () => {
    const s = written();
    const { version } = s.task;
    const stepId = s.step!.id;
    answer(s, 'change', 'No.');
    expect(
      s.command((b, now) =>
        answerQuestion(
          b,
          { taskId: 't', version, stepId, value: 'ok' },
          by,
          now,
        ),
      ),
    ).toEqual(['stale_version']);
  });

  it.each([
    [{ type: 'boolean' }, true, 'yes'],
    [{ type: 'boolean' }, false, 'no'],
    [{ type: 'text' }, 'Something', 'done'],
    [{ type: 'number' }, 12.5, 'done'],
  ] as const)('takes an answer of %j', (type, value, exit) => {
    const w = text({ answer: type, comment_required: undefined });
    w.blocks.approval.next =
      type.type === 'boolean' ? { yes: 'done', no: 'redo' } : { done: 'done' };
    if (type.type !== 'boolean') w.blocks.approval.next = { done: 'done' };
    if (type.type !== 'boolean') delete w.blocks.redo;
    const s = written(w);
    expect(answer(s, value)).toEqual([]);
    expect(
      stepsOf(s.board, 't').find(x => x.definition === 'approval')!.output,
    ).toMatchObject({ exit, value });
  });

  it('can be read by a condition', () => {
    const w = text({ answer: { type: 'number' }, comment_required: undefined });
    w.blocks.approval.next = { done: 'enough' };
    w.blocks.enough = {
      type: 'condition',
      version: 1,
      title: 'Enough?',
      config: {
        mode: 'if',
        test: { left: 'approval.result', op: 'gte', right: { value: 5 } },
      },
      next: { yes: 'done', no: 'redo' },
    };
    const s = written(w);
    answer(s, 3);
    expect(s.step!.definition).toBe('redo');
  });

  it('may be the first and the only block that does something', () => {
    const w = copy(reviewedTextV3);
    w.start = 'approval';
    w.blocks = {
      approval: human({ ok: 'done', change: 'canceled' }),
      done: w.blocks.done,
      canceled: {
        type: 'end',
        version: 2,
        title: 'Canceled',
        config: { status: 'canceled' },
        next: {},
      },
    };
    w.constants = undefined;
    const s = new Sim({ t: [] }, valid(w), 'reviewed_text');
    expect(s.task.status).toBe('needs_human');
    answer(s, 'change', 'Not now.');
    expect(s.task.status).toBe('canceled');
  });

  it('is counted by the guard like any block', () => {
    const w = text();
    w.blocks.approval.max_passes = 1;
    w.blocks.approval.next.change = 'again';
    w.blocks.again = human(
      { ok: 'approval', change: 'approval' },
      { comment_required: undefined },
      'Again',
    );
    // `redo` has nothing that leads to it now.
    delete w.blocks.redo;
    const s = written(w);
    answer(s, 'change', 'No.');
    answer(s, 'ok');
    expect(s.step).toMatchObject({ definition: 'approval', problem: 'loop' });
    expect(stepActions(s.board, s.task)).toEqual(['continue']);
    s.command((b, now) =>
      continueRun(
        b,
        { taskId: 't', version: s.task.version, stepId: s.step!.id },
        by,
        now,
      ),
    );
    expect(s.step).toMatchObject({ question: 'Is it good?', problem: null });
    expect(stepActions(s.board, s.task)).toEqual(['answer']);
  });

  it('is drawn with its settings', () => {
    const view = workflowView(text({ question: 'Good? {{writer.result}}' }));
    expect(view.blocks.find(b => b.id === 'approval')!.settings).toEqual([
      { label: 'Who', value: 'Operator' },
      { label: 'Question', value: 'Good? {{Writer.result}}' },
      { label: 'Answer', value: 'Approve / Has to change' },
      { label: 'Comment', value: 'Comment' },
    ]);
  });

  it.each<[string, (w: WorkflowDefinition) => void, string]>([
    [
      'an unknown variable',
      w => {
        w.blocks.approval.config.question = '{{nobody.result}}';
      },
      'approval: unknown variable {{nobody.result}}',
    ],
    [
      'a required comment that is not allowed',
      w => {
        w.blocks.approval.config.comment = 'none';
      },
      'a required comment has to be allowed',
    ],
    [
      'a comment for an answer that is not there',
      w => {
        w.blocks.approval.config.comment_required = ['maybe'];
      },
      'there is no answer maybe',
    ],
    [
      'an answer in JSON',
      w => {
        w.blocks.approval.config.answer = { type: 'json', schema: {} };
      },
      'a person answers with',
    ],
    [
      'the old format',
      w => {
        delete w.format;
      },
      'approval: needs format 2',
    ],
  ])('is refused with %s', (_name, change, problem) => {
    const w = text();
    change(w);
    expect(workflowProblems(w).join('\n')).toContain(problem);
  });
});

describe('a person in a workflow with a pull request', () => {
  const dev = (change: (w: WorkflowDefinition) => void) => {
    const w = copy(developmentV3);
    change(w);
    return new Sim({ t: [] }, valid(w));
  };
  const input = { pullRequest: 1, revision: A };

  it('is asked before the work starts', () => {
    const s = dev(w => {
      w.start = 'approval';
      w.blocks.approval = human({ ok: 'implement', change: 'canceled' });
    });
    expect(s.step).toMatchObject({ definition: 'approval', input: {} });
    answer(s, 'ok');
    expect(s.step).toMatchObject({ definition: 'implement', state: 'ready' });
    s.develop(A);
    expect(s.step!.definition).toBe('review');
  });

  it('can end the task before the work starts', () => {
    const s = dev(w => {
      w.start = 'approval';
      w.blocks.approval = human({ ok: 'implement', change: 'canceled' });
    });
    answer(s, 'change', 'No need.');
    expect(s.task).toMatchObject({ status: 'canceled', outcome: null });
  });

  const between = () =>
    dev(w => {
      w.blocks.developer.next.changed = 'approval';
      w.blocks.approval = human({ ok: 'review', change: 'fix' });
    });

  it('is asked between DEV and REV, once for a commit', () => {
    const s = between();
    s.develop(A);
    expect(s.step).toMatchObject({ definition: 'approval', input });
    s.sees(A);
    expect(stepsOf(s.board, 't')).toHaveLength(2);
    answer(s, 'ok');
    expect(s.task).toMatchObject({ status: 'waiting', statusReason: 'result' });
    s.sees(A);
    expect(s.step).toMatchObject({ definition: 'review', state: 'ready' });
    s.sees(A);
    expect(s.step!.state).toBe('ready');
    s.review(A, 'approved');
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('pr_review');
    s.sees(A, { decision: 'approved' });
    expect(s.task.statusReason).toBe('merge');
  });

  it('sends the change back to the same DEV with the comment', () => {
    const s = between();
    s.develop(A);
    answer(s, 'change', 'Use the old name.');
    s.sees(A);
    expect(s.step).toMatchObject({ definition: 'fix', state: 'ready' });
    expect(s.step!.assignmentId).toBe('as-run-1');
    expect(s.issue().prompt).toContain('Has to change\nUse the old name.');
    s.report('succeeded');
    s.sees(B);
    // Another commit is another question.
    expect(s.step).toMatchObject({
      definition: 'approval',
      input: { revision: B },
    });
  });

  it('takes the question back when the commit changes', () => {
    const s = between();
    s.develop(A);
    s.sees(B);
    expect(s.steps).toContain('approval 1 canceled');
    expect(s.step).toMatchObject({
      definition: 'review',
      input: { revision: B },
    });
  });

  it('gives way to what people ask for in the pull request', () => {
    const s = between();
    s.develop(A);
    s.sees(A, { requests: [request('1')] });
    expect(s.step!.definition).toBe('fix');
    expect(s.causes).toEqual(['human:1']);
  });

  it('decides about the request of REV, which goes on with the answer', () => {
    const s = dev(w => {
      w.blocks.reviewer.next.changes_requested = 'approval';
      w.blocks.approval = human({ ok: 'pull_request', change: 'fix' });
      delete w.blocks.rounds;
      delete w.blocks.arbitrate;
      delete w.blocks.arbiter;
    });
    s.develop(A);
    s.review(A, 'changes_requested');
    expect(s.step!.definition).toBe('approval');
    answer(s, 'change', 'REV is right.');
    s.sees(A);
    expect(s.step!.definition).toBe('fix');
    const { prompt } = s.issue();
    expect(prompt).toContain('REV requested changes:\nas discussed');
    expect(prompt).toContain('REV is right.');
    s.report('succeeded');
    s.sees(B);
    s.review(B, 'changes_requested', 'r2');
    answer(s, 'ok');
    s.sees(B);
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('pr_review');
    // A person has overruled REV, so an approval is enough.
    s.sees(B, { decision: 'approved' });
    expect(s.task.statusReason).toBe('merge');
  });

  it('is asked after a merge, and nothing about the pull request matters', () => {
    const s = dev(w => {
      w.triggers[0].to = 'approval';
      w.blocks.approval = human({ ok: 'done', change: 'failed' });
      w.blocks.failed = {
        type: 'end',
        version: 2,
        title: 'Failed',
        config: { status: 'failed' },
        next: {},
      };
    });
    s.develop(A);
    s.issue();
    s.sees(A, { state: 'merged' });
    expect(s.steps).toEqual([
      'implement 1 completed',
      'review 1 canceled',
      'approval 1 waiting_for_human',
    ]);
    // The work it interrupted has ended, and the task has not.
    expect(s.board.executions!.at(-1)!.state).toBe('interrupted');
    expect(s.task.status).toBe('needs_human');
    s.sees(A, { state: 'merged' });
    expect(stepsOf(s.board, 't')).toHaveLength(3);
    const view = taskWorkflow(s.board, s.task)!;
    expect(view.moves.slice(-2).map(m => m.block)).toEqual([
      'merged',
      'approval',
    ]);
    answer(s, 'ok');
    expect(s.task).toMatchObject({ status: 'done', outcome: 'changed' });
    expect(
      taskWorkflow(s.board, s.task)!.moves.filter(m => m.block === 'merged'),
    ).toHaveLength(1);
  });

  it.each<[string, (w: WorkflowDefinition) => void, string]>([
    [
      'a review before there is a change',
      w => {
        w.start = 'approval';
        w.blocks.approval = human({ ok: 'implement', change: 'review' });
      },
      'review: a run may come here without an open pull request',
    ],
    [
      'a fix after the merge',
      w => {
        w.triggers[0].to = 'approval';
        w.blocks.approval = human({ ok: 'done', change: 'fix' });
      },
      'fix: a run may come here without an open pull request',
    ],
  ])('refuses %s', (_name, change, problem) => {
    const w = copy(developmentV3);
    change(w);
    expect(workflowProblems(w)).toContain(problem);
  });

  it('is not for versions from before', () => {
    const w = copy(developmentV2);
    w.blocks.approval = human({ ok: 'review', change: 'fix' });
    w.blocks.developer.next.changed = 'approval';
    expect(workflowProblems(w)).toContain('approval: needs format 2');
  });
});

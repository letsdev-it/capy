import { acceptPlan } from '../board/commands';
import type { Board } from '../board/types';
import {
  parseWorkflow,
  WorkflowDefinition,
  workflowProblems,
} from './definition';
import { retryStep } from './operator';
import { taskWorkflow, workflowView } from './position';
import { Sim } from './sim';
import { lastAttempt } from './state';
import {
  reviewedTextV1,
  reviewedTextV2,
  reviewedTextV3,
  secondOpinionV1,
} from './workflows';

const say = (result: unknown) => JSON.stringify({ result });
const start = () => new Sim({ t: [] }, undefined, 'second_opinion');
const answer = (s: Sim, text: string) => {
  s.issue();
  return s.report('succeeded', { answer: text });
};

describe('a workflow of prompts and answers', () => {
  it('follows the answer from one Capy to another and to the end', () => {
    const s = start();
    expect(s.steps).toEqual(['ask 1 ready']);
    const first = s.issue();
    expect(first.prompt).toContain('yes or no');
    expect(first.prompt).toContain('do it');
    expect(first.prompt).toContain('{"type":"boolean"}');
    s.report('succeeded', { answer: say(true) });
    expect(s.steps).toEqual(['ask 1 completed', 'challenge 1 ready']);
    const second = s.issue();
    expect(second.assignmentId).not.toBe(first.assignmentId);
    expect(second.prompt).toContain('answered yes (true)');
    s.report('succeeded', { answer: say('It costs a lot.') });
    expect(s.task).toMatchObject({ status: 'done', outcome: null });
    expect(s.board.goals[0].status).toBe('done');
    expect(s.board.assignments.every(a => a.endedAt)).toBe(true);
    const view = taskWorkflow(s.board, s.task)!;
    expect(view.current).toBe('done');
    expect(view.steps.map(x => x.answer)).toEqual(['Yes', 'It costs a lot.']);
    expect(view.moves.map(m => m.block)).toEqual([
      'ask',
      'decide',
      'challenge',
      'object',
      'done',
    ]);
  });

  it('takes the other way for the other answer', () => {
    const s = start();
    answer(s, say(false));
    expect(s.steps).toEqual(['ask 1 completed']);
    expect(s.task.status).toBe('done');
    expect(taskWorkflow(s.board, s.task)!.visits).toEqual({
      ask: 1,
      decide: 1,
      done: 1,
    });
  });

  it('asks the same Capy once for the right form, then a person', () => {
    const s = start();
    answer(s, 'Yes, I think so.');
    expect(s.step).toMatchObject({
      state: 'ready',
      problem: 'contract',
      assignmentId: 'as-run-1',
      iteration: 1,
    });
    expect(s.task.statusReason).toBe('capy');
    const again = s.issue();
    expect(again.prompt).toContain('could not be used');
    expect(again.prompt).toContain('no JSON of the form');
    expect(again.prompt).not.toContain('do it');
    s.report('succeeded', { answer: 'Still yes.' });
    expect(s.step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'contract',
    });
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'error',
    });
    // A person orders the whole question again.
    const { version } = s.task;
    expect(
      s.command((board, now) =>
        retryStep(
          board,
          { taskId: 't', version, stepId: s.step!.id },
          { kind: 'human' },
          now,
        ),
      ),
    ).toEqual([]);
    expect(s.issue().prompt).toContain('do it');
    s.report('succeeded', { answer: say(false) });
    expect(s.task.status).toBe('done');
  });

  it('accepts a corrected answer', () => {
    const s = start();
    answer(s, 'Yes');
    answer(s, say(true));
    expect(s.steps).toEqual(['ask 1 completed', 'challenge 1 ready']);
  });

  it('leaves a failed attempt to a person', () => {
    const s = start();
    s.issue();
    s.report('failed', { error: 'boom' });
    expect(s.step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'failed',
    });
    expect(lastAttempt(s.board, s.step!.id)!.answer).toBeUndefined();
  });

  it('is drawn with its texts and results', () => {
    const view = workflowView(secondOpinionV1);
    expect(view.usesRepository).toBe(false);
    expect(view.blocks.find(b => b.id === 'decide')!.settings).toEqual([
      { label: 'Role', value: 'DEV' },
      { label: 'Result', value: 'Yes or no' },
    ]);
    expect(
      view.ways.filter(w => w.from === 'decide').map(w => [w.label, w.to]),
    ).toEqual([
      ['Yes', 'challenge'],
      ['No', 'done'],
    ]);
  });
});

describe.each([
  ['a limit', reviewedTextV2],
  ['a condition', reviewedTextV3],
])('a loop with %s', (_name, workflow) => {
  const begin = () => new Sim({ t: [] }, workflow, 'reviewed_text');
  const change = (reason: string) =>
    JSON.stringify({ result: 'change', reason });

  it('sends the work back with the reason until it is accepted', () => {
    const s = begin();
    answer(s, say('First'));
    expect(s.issue().prompt).toContain('First');
    s.report('succeeded', { answer: change('Too short.') });
    expect(s.step).toMatchObject({ definition: 'rework', iteration: 1 });
    // The same writer goes on in its session.
    expect(s.step!.assignmentId).toBe('as-run-1');
    expect(s.issue().prompt).toContain('Too short.');
    s.report('succeeded', { answer: say('Second') });
    expect(s.issue().prompt).toContain('Second');
    s.report('succeeded', {
      answer: JSON.stringify({ result: 'accept', reason: 'Good.' }),
    });
    expect(s.task.status).toBe('done');
    const view = taskWorkflow(s.board, s.task)!;
    expect(view.visits).toMatchObject({ rounds: 1, writer: 2, critic: 2 });
    expect(view.steps.at(-1)!.answer).toBe('Accepted\nGood.');
  });

  it('ends when the limit is reached', () => {
    const s = begin();
    for (const text of ['1', '2', '3']) {
      answer(s, say(text));
      answer(s, change('No.'));
    }
    // It did not work out, which is not the same as giving it up.
    expect(s.task.status).toBe('failed');
    expect(s.board.runs![0].state).toBe('failed');
    const view = taskWorkflow(s.board, s.task)!;
    expect(view.current).toBe('failed');
    expect(view.visits).toMatchObject({ rounds: 3, rework: 2, failed: 1 });
  });

  it('asks for the reason when it is missing', () => {
    const s = begin();
    answer(s, say('1'));
    answer(s, say('change'));
    expect(s.step).toMatchObject({
      problem: 'contract',
      problemDetail: 'there is no "reason"',
    });
  });

  it('is refused when a way around the limit is left', () => {
    const w: WorkflowDefinition = JSON.parse(JSON.stringify(reviewedTextV1));
    w.blocks.rounds.next.exceeded = 'rework';
    expect(workflowProblems(w)).toContain(
      'workflow: a loop has to go through a limit',
    );
  });
});

describe('checks of such a workflow', () => {
  const copy = (): WorkflowDefinition =>
    JSON.parse(JSON.stringify(secondOpinionV1));

  it('accepts it as it is', () => {
    expect(parseWorkflow(copy())).toEqual(secondOpinionV1);
  });

  it.each<[string, (w: WorkflowDefinition) => void, string]>([
    [
      'a loop',
      w => {
        w.blocks.object.next.done = 'ask';
      },
      'workflow: a loop has to go through a limit',
    ],
    [
      'an unknown variable',
      w => {
        w.blocks.challenge.config.text = '{{results.nobody}} {{task.owner}}';
      },
      'challenge: unknown variable {{results.nobody}}',
    ],
    [
      'an answer without a way',
      w => {
        delete w.blocks.decide.next.no;
      },
      'decide.no: leads nowhere',
    ],
    [
      'a trigger about a pull request',
      w => {
        w.triggers.push({
          id: 'merged',
          on: 'pull_request.merged',
          effect: 'interrupt',
          to: 'done',
        });
      },
      'merged: nothing brings pull_request.merged',
    ],
  ])('refuses %s', (_, change, problem) => {
    const w = copy();
    change(w);
    expect(workflowProblems(w)).toContain(problem);
  });
});

describe('a plan with such a task', () => {
  const plan = (repo: string | null, workflowId?: string) => {
    const board: Board = {
      goals: [],
      tasks: [],
      dependencies: [],
      assignments: [],
      capies: [],
    };
    const result = acceptPlan(
      board,
      {
        goal: { id: 'n', title: 'n', description: '' },
        tasks: [
          {
            id: 't',
            title: 't',
            description: '',
            repo,
            baseBranch: null,
            workflowId,
          },
        ],
        dependencies: [],
      },
      { repoProblems: () => [] },
      { kind: 'human' },
    );
    return result.ok ? [] : result.rejections.map(r => r.code);
  };

  it('needs a repository only when the workflow uses one', () => {
    expect(plan(null, 'second_opinion')).toEqual([]);
    expect(plan('acme/api', 'second_opinion')).toEqual(['repo_not_used']);
    expect(plan(null)).toEqual(['missing_repo']);
    expect(plan(null, 'development')).toEqual(['missing_repo']);
    expect(plan('acme/api', 'nonsense')).toEqual(['unknown_workflow']);
  });
});

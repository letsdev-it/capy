import { type WorkflowDefinition, workflowProblems } from './definition';
import { DEFAULT_PASSES } from './guard';
import { continueRun, retryStep, stepActions } from './operator';
import { taskWorkflow, workflowView } from './position';
import { A, B, C, request, Sim } from './sim';
import { stepsOf } from './state';
import { showReference, typeOfReference, valueOf } from './variables';
import { developmentV2, developmentV3, reviewedTextV3 } from './workflows';

const copy = (w: WorkflowDefinition): WorkflowDefinition =>
  JSON.parse(JSON.stringify(w));
const human = { kind: 'human' as const, id: 'anna' };
const say = (result: unknown, reason?: string) =>
  JSON.stringify({ result, reason });
const last = (s: Sim, definition: string) =>
  stepsOf(s.board, 't')
    .filter(x => x.definition === definition)
    .at(-1)!;

describe('variables of a run', () => {
  it('are typed by the blocks that give them', () => {
    const type = (text: string) => typeOfReference(developmentV3, text);
    expect(type('const.max_rounds')).toBe('number');
    expect(type('task.repo')).toBe('string');
    expect(type('run.number')).toBe('number');
    expect(type('reviewer.feedback')).toBe('string[]');
    expect(type('reviewer.feedback.last(3)')).toBe('string[]');
    expect(type('reviewer.feedback.count')).toBe('number');
    for (const wrong of [
      'reviewer.nothing',
      'nobody.verdict',
      'const.nothing',
      'reviewer.verdict.count',
      'reviewer.feedback.last(0)',
      'reviewer.feedback.first(1)',
      'reviewer.constructor',
      'results.reviewer',
    ])
      expect([wrong, type(wrong)]).toEqual([wrong, undefined]);
  });

  it('take the last items of a list, and count them', () => {
    const scope = {
      ...developmentV3,
      given: new Map([['reviewer', { feedback: ['a', 'b', 'c'] }]]),
    };
    expect(valueOf(scope, 'reviewer.feedback.last(2)')).toEqual(['b', 'c']);
    expect(valueOf(scope, 'reviewer.feedback.last(9)')).toHaveLength(3);
    expect(valueOf(scope, 'reviewer.feedback.count')).toBe(3);
    expect(valueOf(scope, 'developer.revision')).toBeUndefined();
    expect(valueOf(scope, 'const.max_rounds')).toBe(3);
  });

  it('are saved by the code of a block, which knows its last value', () => {
    const s = new Sim();
    s.develop(A);
    expect(last(s, 'implement').variables).toEqual({
      result: 'changed',
      pull_request: 1,
      revision: A,
    });
    s.review(A, 'changes_requested', 'r1');
    s.develop(B);
    s.review(B, 'changes_requested', 'r2');
    expect(last(s, 'review').variables).toEqual({
      verdict: 'changes_requested',
      revision: B,
      feedback: ['as discussed', 'as discussed'],
      rejections: 2,
    });
    s.develop(C);
    s.review(C, 'approved', 'r3');
    expect(last(s, 'review').variables).toMatchObject({
      verdict: 'approved',
      feedback: ['as discussed', 'as discussed'],
      rejections: 0,
    });
    // Every round keeps what it gave.
    expect(
      stepsOf(s.board, 't')
        .filter(x => x.definition === 'review')
        .map(x => x.variables!.rejections),
    ).toEqual([1, 2, 0]);
  });

  it('explain every choice of a condition with the values of that moment', () => {
    const s = new Sim();
    for (const [sha, id] of [
      [A, 'r1'],
      [B, 'r2'],
      [C, 'r3'],
    ]) {
      s.develop(sha);
      s.review(sha, 'changes_requested', id);
    }
    const { moves, steps } = taskWorkflow(s.board, s.task)!;
    const choices = moves.flatMap(m => (m.choice ? [m.choice] : []));
    expect(choices.map(c => c.way)).toEqual([
      'Below the limit',
      'Below the limit',
      'Limit reached',
    ]);
    const rejections = (value: number) => [{ name: 'REV.rejections', value }];
    expect(choices[0].checks).toEqual([
      {
        text: 'REV.rejections < max_rounds (3)',
        holds: true,
        values: rejections(1),
      },
    ]);
    expect(choices[2].checks).toEqual([
      {
        text: 'REV.rejections < max_rounds (3)',
        holds: false,
        values: rejections(3),
      },
      {
        text: 'REV.rejections = max_rounds (3)',
        holds: true,
        values: rejections(3),
      },
    ]);
    expect(
      steps.filter(x => x.block === 'review').map(x => x.variables?.rejections),
    ).toEqual([1, 2, 3]);
  });

  it('do not count an attempt that is repeated after a failure', () => {
    const s = new Sim();
    s.develop(A);
    s.issue();
    s.report('failed', { error: 'boom' });
    s.command((b, now) =>
      retryStep(
        b,
        { taskId: 't', version: s.task.version, stepId: s.step!.id },
        human,
        now,
      ),
    );
    s.review(A, 'changes_requested');
    expect(last(s, 'review').variables!.rejections).toBe(1);
  });

  it('are not kept for workflows from before', () => {
    const s = new Sim({ t: [] }, developmentV2);
    s.develop(A);
    expect(last(s, 'implement').variables).toBeNull();
  });

  it('name blocks by their titles for people', () => {
    expect(showReference(developmentV3, 'reviewer.rejections')).toBe(
      'REV.rejections',
    );
    const { blocks } = workflowView(developmentV3);
    const settings = (id: string) => blocks.find(b => b.id === id)!.settings;
    expect(settings('rounds')).toEqual([
      { label: 'Below the limit', value: 'REV.rejections < max_rounds (3)' },
      { label: 'Limit reached', value: 'REV.rejections = max_rounds (3)' },
    ]);
    expect(settings('arbitrate')[0].value).toContain(
      '{{REV.feedback.last(5)}}',
    );
    const renamed = copy(developmentV3);
    renamed.blocks.reviewer.title = 'Critic';
    expect(workflowProblems(renamed)).toEqual([]);
    expect(
      workflowView(renamed).blocks.find(b => b.id === 'rounds')!.settings[0]
        .value,
    ).toBe('Critic.rejections < max_rounds (3)');
  });
});

describe('checks of variables and conditions', () => {
  const test = (left: string, op: string, value: unknown) => ({
    mode: 'if',
    test: { left, op, right: { value } },
  });
  it.each<[string, (w: WorkflowDefinition) => void, string]>([
    [
      'an unknown variable in a prompt',
      w => {
        w.blocks.check.config.text = '{{writer.nothing}}';
      },
      'check: unknown variable {{writer.nothing}}',
    ],
    [
      'an unknown variable in a condition',
      w => {
        w.blocks.rounds.config = test('critic.nothing', 'eq', 1);
      },
      'rounds: unknown variable critic.nothing',
    ],
    [
      'a text compared with a number',
      w => {
        w.blocks.rounds.config = test('critic.result', 'eq', 3);
      },
      'rounds: critic.result is a string and is compared with a number',
    ],
    [
      'an order of texts',
      w => {
        w.blocks.rounds.config = test('critic.result', 'lt', 'a');
      },
      'rounds: critic.result is a string, which has no order',
    ],
    [
      'a list compared as a whole',
      w => {
        w.blocks.rounds.config = test('critic.reasons', 'eq', 'a');
      },
      'rounds: critic.reasons (string[]) cannot be compared with a string',
    ],
    [
      'two blocks with one title',
      w => {
        w.blocks.critic.title = w.blocks.writer.title;
      },
      'critic: has the same title as writer',
    ],
    [
      'conditions that lead only to each other',
      w => {
        w.blocks.rounds.next.yes = 'rounds';
      },
      'workflow: blocks without steps lead only to each other',
    ],
    [
      'a limit',
      w => {
        w.blocks.rounds = {
          type: 'limit',
          version: 1,
          title: 'Rounds',
          config: { rounds: 3 },
          next: { below: 'rework', reached: 'failed', exceeded: 'failed' },
        };
      },
      'rounds: limit is not for format 2',
    ],
    [
      'conditions in the old format',
      w => {
        delete w.format;
        delete w.constants;
      },
      'rounds: needs format 2',
    ],
  ])('refuse %s', (_name, change, problem) => {
    const w = copy(reviewedTextV3);
    change(w);
    expect(workflowProblems(w)).toContain(problem);
  });

  it.each([0, 100, 1.5])('refuse %s passes', passes => {
    const w = copy(reviewedTextV3);
    w.blocks.writer.max_passes = passes;
    expect(workflowProblems(w)[0]).toMatch('blocks.writer.max_passes');
  });

  it('allow a loop without a counter, as the guard ends it', () => {
    const w = copy(reviewedTextV3);
    w.blocks.rounds.config = test('critic.result', 'ne', 'accept');
    expect(workflowProblems(w)).toEqual([]);
  });

  it.each([
    [test('writer.result', 'contains', 'cat'), 'A cat', 'yes'],
    [test('writer.result', 'contains', 'cat'), 'A dog', 'no'],
    [test('critic.reasons', 'contains', 'No.'), 'A dog', 'yes'],
    [test('critic.result', 'ne', 'change'), 'A dog', 'no'],
    // Nothing holds about a block the run has not come to.
    [test('unused.result', 'ne', 'x'), 'A dog', 'no'],
  ])('pick a way by %j', (config, text, way) => {
    const w = copy(reviewedTextV3);
    w.blocks.rounds.config = config;
    if (config.test.left.startsWith('unused')) {
      // Reached only from a way the run does not take.
      w.blocks.rounds.next.no = 'failed';
      w.blocks.again = { ...copy(w).blocks.write, title: 'Again' };
      w.blocks.again.config = { text: 'x', session: 'continue' };
      w.blocks.again.next = { next: 'unused' };
      w.blocks.unused = { ...copy(w).blocks.writer, title: 'Unused' };
      w.blocks.unused.next = { done: 'done' };
      w.blocks.critic.next.accept = 'again';
    }
    expect(workflowProblems(w)).toEqual([]);
    const s = new Sim({ t: [] }, w, 'reviewed_text');
    s.issue();
    s.report('succeeded', { answer: say(text) });
    s.issue();
    s.report('succeeded', { answer: say('change', 'No.') });
    expect(s.step?.definition).toBe(way === 'yes' ? 'rework' : undefined);
  });
});

describe('the guard against loops', () => {
  /** A loop whose condition never ends it. */
  const endless = (max?: number) => {
    const w = copy(reviewedTextV3);
    w.blocks.rounds.config = {
      mode: 'if',
      test: {
        left: 'critic.results.count',
        op: 'gt',
        right: { value: 0 },
      },
    };
    if (max) w.blocks.writer.max_passes = max;
    return new Sim({ t: [] }, w, 'reviewed_text');
  };
  /** Goes round until somebody has to step in; tells how often it wrote. */
  const goOn = (s: Sim) => {
    let written = 0;
    for (let i = 0; i < 500 && s.step?.state === 'ready'; i++) {
      const writes = s.step.definition !== 'check';
      if (writes) written++;
      s.issue();
      s.report('succeeded', {
        answer: writes ? say('Text') : say('change', 'No.'),
      });
    }
    return written;
  };
  const allow = (s: Sim) =>
    s.command((b, now) =>
      continueRun(
        b,
        { taskId: 't', version: s.task.version, stepId: s.step!.id },
        human,
        now,
      ),
    );

  it('asks a person before a block is passed too often', () => {
    const s = endless();
    expect(goOn(s)).toBe(DEFAULT_PASSES);
    expect(s.step).toMatchObject({
      definition: 'rework',
      state: 'waiting_for_human',
      problem: 'loop',
      problemDetail: 'The run has passed Writer 10 times',
    });
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'loop',
      waitingOn: 'human:operator',
    });
    expect(stepActions(s.board, s.task)).toEqual(['continue']);
    expect(taskWorkflow(s.board, s.task)!.waiting).toBe(false);
  });

  it('counts from the beginning once a person lets the run go on', () => {
    const s = endless(3);
    expect(goOn(s)).toBe(3);
    expect(allow(s)).toEqual([]);
    expect(s.task).toMatchObject({ status: 'waiting', statusReason: 'capy' });
    expect(goOn(s)).toBe(3);
    expect(s.step!.problem).toBe('loop');
    // The variables go on, as they are not what the guard counts.
    expect(last(s, 'check').variables!.results).toHaveLength(6);
  });

  it('allows no other decision, and a run that is not stuck needs none', () => {
    const s = endless(1);
    expect(allow(s)).toEqual(['decision_not_allowed']);
    goOn(s);
    expect(
      s.command((b, now) =>
        retryStep(
          b,
          { taskId: 't', version: s.task.version, stepId: s.step!.id },
          human,
          now,
        ),
      ),
    ).toEqual(['decision_not_allowed']);
  });

  it('counts passes through a condition', () => {
    const w = copy(reviewedTextV3);
    w.constants!.max_rounds = 50;
    w.blocks.rounds.max_passes = 2;
    const s = new Sim({ t: [] }, w, 'reviewed_text');
    expect(goOn(s)).toBe(3);
    expect(s.step!.problemDetail).toBe(
      'The run has passed Another round? 2 times',
    );
  });

  it('also counts rounds people ask for, and a merge still ends the task', () => {
    const w = copy(developmentV3);
    w.blocks.developer.max_passes = 2;
    const s = new Sim({ t: [] }, w);
    s.develop(A);
    s.review(A, 'approved');
    s.sees(A, { requests: [request('1')] });
    s.develop(B);
    s.review(B, 'approved', 'r2');
    s.sees(B, { requests: [request('1'), request('2')] });
    expect(s.step).toMatchObject({ definition: 'fix', problem: 'loop' });
    expect(s.causes).toEqual(['human:2']);
    expect(allow(s)).toEqual([]);
    expect(s.issue().prompt).toContain('note 2');
    s.sees(B, { state: 'merged' });
    expect(s.task.status).toBe('done');
  });

  it('leaves workflows from before alone', () => {
    const s = new Sim({ t: [] }, developmentV2);
    s.develop(A);
    for (let i = 0; i < 12; i++) {
      s.sees(A, {
        requests: Array.from({ length: i + 1 }, (_, n) => request(`${n}`)),
      });
      expect(s.step).toMatchObject({ definition: 'fix', state: 'ready' });
      s.issue();
      s.report('succeeded', { refusalReason: 'No' });
      s.sees(A, {
        requests: Array.from({ length: i + 1 }, (_, n) => request(`${n}`)),
      });
    }
  });
});

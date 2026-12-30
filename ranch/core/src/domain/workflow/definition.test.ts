import { createHash } from 'node:crypto';
import { blockTypes } from './blocks';
import {
  parseWorkflow,
  WorkflowDefinition,
  workflowProblems,
} from './definition';
import { advanceTask, startReadyTasks } from './engine';
import { taskWorkflow, workflowView } from './position';
import { A, B, request, Sim } from './sim';
import { runsOf, stepsOf } from './state';
import {
  developmentV1,
  developmentV2,
  developmentV3,
  developmentV4,
  developmentV5,
  planWithCode,
  planWithCodeV1,
  planWithCodeV2,
  planWithoutCode,
  planWithoutCodeV1,
  planWithoutCodeV2,
  reviewedTextV1,
  reviewedTextV2,
  reviewedTextV3,
  secondOpinionV1,
  secondOpinionV2,
} from './workflows';

const copy = (): WorkflowDefinition =>
  JSON.parse(JSON.stringify(developmentV1));

/** People review what DEV made; there is no REV and conflicts stay with them. */
const withoutReview = () => {
  const w = copy();
  w.id = 'solo';
  w.title = 'Without review';
  w.start = 'write';
  w.blocks.write = w.blocks.implement;
  w.blocks.rework = w.blocks.fix;
  for (const name of ['implement', 'fix', 'review', 'reviewer'])
    delete w.blocks[name];
  w.blocks.developer.next.changed = 'pull_request';
  w.blocks.pull_request.next = { changes_requested: 'rework' };
  return parseWorkflow(w);
};

describe('a workflow as data', () => {
  it('survives being stored', () => {
    expect(parseWorkflow(copy())).toEqual(developmentV1);
    expect(JSON.stringify(parseWorkflow(copy()))).toBe(
      JSON.stringify(developmentV1),
    );
  });

  it('keeps a published version as it is', () => {
    // If this fails, give the workflow a new version instead of a new hash.
    const hash = (value: object) =>
      createHash('sha256')
        .update(JSON.stringify(value))
        .digest('hex')
        .slice(0, 16);
    expect(
      [
        developmentV1,
        developmentV2,
        secondOpinionV1,
        reviewedTextV1,
        reviewedTextV2,
        developmentV3,
        secondOpinionV2,
        reviewedTextV3,
        developmentV4,
        developmentV5,
        planWithCodeV1,
        planWithoutCodeV1,
        planWithCodeV2,
        planWithoutCodeV2,
        planWithCode,
        planWithoutCode,
      ].map(w => `${w.id}@${w.version} ${hash(w)}`),
    ).toMatchInlineSnapshot(`
      [
        "development@1 3f281bc8ca0606f3",
        "development@2 a0f7c964f8371bed",
        "second_opinion@1 7d7e84a789f0c461",
        "reviewed_text@1 bccde0410c6c181e",
        "reviewed_text@2 e1b1c0e3c2915650",
        "development@3 2bbae9e37973211a",
        "second_opinion@2 370558df3a90bf40",
        "reviewed_text@3 a17b7b62f229da0a",
        "development@4 f7cecf7029cf3504",
        "development@5 de96c13cc411ddef",
        "plan_with_code@1 f41d8bb0268c7532",
        "plan_without_code@1 7e95dbda99e4b441",
        "plan_with_code@2 947b2153356398b1",
        "plan_without_code@2 727154eceb4d6345",
        "plan_with_code@3 44270952a64223a4",
        "plan_without_code@3 34082c3fd4b525ba",
      ]
    `);
  });

  const broken: [string, (w: WorkflowDefinition) => void, string][] = [
    [
      'an unknown block',
      w => {
        w.blocks.fix.version = 9;
      },
      'fix: unknown block prompt@9',
    ],
    [
      'a wrong setting',
      w => {
        w.blocks.fix.config.session = 'maybe';
      },
      'fix.session:',
    ],
    [
      'a missing way',
      w => {
        delete w.blocks.reviewer.next.changes_requested;
      },
      'reviewer.changes_requested: leads nowhere',
    ],
    [
      'a way to no block',
      w => {
        w.blocks.reviewer.next.approved = 'party';
      },
      'reviewer.approved: no block party',
    ],
    [
      'a name every object has',
      w => {
        w.blocks.reviewer.next.approved = 'constructor';
      },
      'reviewer.approved: no block constructor',
    ],
    [
      'an output the block does not have',
      w => {
        w.blocks.reviewer.next.bored = 'fix';
      },
      'reviewer.bored: no such output',
    ],
    [
      'a Capy at the start, without an order',
      w => {
        w.start = 'developer';
      },
      'start: DEV follows only “Write the code” and “Respond to feedback”',
    ],
    [
      'a Capy after a Capy, without an order between them',
      w => {
        w.blocks.developer.next.changed = 'reviewer';
      },
      'developer.changed: REV follows only the block “Review the change”',
    ],
    [
      'a Capy after people, without an order between them',
      w => {
        w.blocks.pull_request.next.conflict = 'developer';
      },
      'pull_request.conflict: DEV follows only “Write the code” and “Respond to feedback”',
    ],
    [
      'a trigger that leads to a Capy',
      w => {
        w.triggers[0].to = 'developer';
      },
      'merged: DEV follows only “Write the code” and “Respond to feedback”',
    ],
    [
      'an order no Capy gets',
      w => {
        w.blocks.fix.next.next = 'done';
      },
      'fix.next: a prompt leads only to a Capy',
    ],
    [
      'an order that leads to another order',
      w => {
        w.blocks.implement.next.next = 'fix';
      },
      'implement.next: a prompt leads only to a Capy',
    ],
    [
      'a block nothing leads to',
      w => {
        w.blocks.spare = w.blocks.done;
      },
      'spare: nothing leads here',
    ],
    [
      'a fresh session the runner cannot start',
      w => {
        w.blocks.fix.config.session = 'fresh';
      },
      'fix: a fresh session is possible only at the start',
    ],
    [
      'a trigger with the name of a block',
      w => {
        w.triggers[0].id = 'fix';
      },
      'fix: the name is taken',
    ],
    [
      'two triggers for one event',
      w => {
        w.triggers.push({ ...w.triggers[0], id: 'again' });
      },
      'again: another trigger responds to pull_request.merged',
    ],
    [
      'a closed pull request nothing responds to',
      w => {
        w.triggers.pop();
      },
      'workflow: nothing responds to pull_request.closed',
    ],
    [
      'an unknown start',
      w => {
        w.start = 'nowhere';
      },
      'start: no block nowhere',
    ],
  ];
  it.each(broken)('refuses %s', (_, change, problem) => {
    const w = copy();
    change(w);
    expect(workflowProblems(w)).toContainEqual(
      expect.stringContaining(problem),
    );
  });

  it('lets only a prompt lead to a Capy', () => {
    const w = JSON.parse(JSON.stringify(developmentV1));
    w.blocks.reviewer.next.approved = 'developer';
    w.blocks.implement.next.next = 'reviewer';
    expect(workflowProblems(w)).toEqual(
      expect.arrayContaining([
        'reviewer.approved: DEV follows only “Write the code” and “Respond to feedback”',
        'implement.next: REV follows only the block “Review the change”',
      ]),
    );
  });

  it('describes every setting of every block', () => {
    for (const { type, version } of blockTypes()) {
      const same = blockTypes().filter(
        b => b.type === type && b.version === version,
      );
      expect(same).toHaveLength(1);
    }
    const view = workflowView(developmentV1);
    expect(view.blocks.find(b => b.id === 'fix')).toEqual({
      id: 'fix',
      type: 'prompt',
      typeTitle: 'Prompt',
      ends: null,
      look: expect.objectContaining({ color: 'amber' }),
      title: 'Respond to feedback',
      settings: [
        { label: 'Order', value: 'Respond to feedback' },
        { label: 'Session', value: 'Continue the session' },
      ],
    });
    expect(view.blocks.filter(b => b.ends).map(b => [b.id, b.ends])).toEqual([
      ['done', 'done'],
      ['canceled', 'canceled'],
    ]);
    expect(
      view.ways.filter(w => w.to === 'fix').map(w => `${w.from}.${w.output}`),
    ).toEqual([
      'reviewer.changes_requested',
      'pull_request.changes_requested',
      'pull_request.conflict',
    ]);
    expect(JSON.parse(JSON.stringify(view))).toEqual(view);
  });
});

describe('another workflow, only by its data', () => {
  it('goes from DEV to people and back without REV', () => {
    const s = new Sim({ t: [] }, withoutReview());
    expect(s.steps).toEqual(['write 1 ready']);
    s.develop(A);
    expect(s.step).toBeUndefined();
    expect(s.task.statusReason).toBe('pr_review');
    s.sees(A, { requests: [request('1')] });
    expect(s.steps.at(-1)).toBe('rework 1 ready');
    expect(s.issue().prompt).toContain('note 1');
    s.report('succeeded');
    s.sees(B, { requests: [request('1')] });
    expect(s.step).toBeUndefined();
    s.sees(B, { decision: 'approved' });
    expect(s.task.statusReason).toBe('merge');
    s.sees(B, { state: 'merged' });
    expect(s.task).toMatchObject({ status: 'done', outcome: 'changed' });
  });

  it('leaves a conflict and a pushed commit with people', () => {
    const s = new Sim({ t: [] }, withoutReview());
    s.develop(A);
    s.sees(A, { mergeable: 'conflicting' });
    s.sees(B);
    expect(s.steps).toEqual(['write 1 completed']);
    expect(s.task.statusReason).toBe('pr_review');
  });
});

describe('a run of a workflow', () => {
  const ids = (s: Sim) => stepsOf(s.board, 't').map(x => x.id);

  it('starts with the first step and ends with the task', () => {
    const s = new Sim({ t: [], later: ['t'] });
    expect(runsOf(s.board, 't')).toEqual([
      expect.objectContaining({
        number: 1,
        workflow: developmentV4,
        state: 'running',
      }),
    ]);
    expect(runsOf(s.board, 'later')).toEqual([]);
    s.develop(A);
    s.sees(A, { state: 'merged' });
    expect(runsOf(s.board, 't')[0]).toMatchObject({
      state: 'completed',
      endReason: 'task done',
    });
    expect(runsOf(s.board, 'later')).toHaveLength(1);
  });

  /** What a restart will do to the board; the command itself comes later. */
  const restart = (s: Sim) =>
    s.change(draft => {
      draft.endAssignmentsOf('t', 'restart', { kind: 'human' });
      draft.endRunOf('t', 'interrupted', 'restart', { kind: 'human' });
      draft.setTask(
        s.task,
        { pr: null, review: undefined, status: 'ready', statusReason: null },
        { kind: 'human' },
      );
      startReadyTasks(draft);
    });

  it('starts again from the beginning and keeps the earlier run', () => {
    const s = new Sim();
    s.develop(A);
    s.review(A, 'changes_requested');
    s.issue();
    restart(s);
    expect(runsOf(s.board, 't').map(r => [r.number, r.state])).toEqual([
      [1, 'interrupted'],
      [2, 'running'],
    ]);
    expect(s.step).toMatchObject({
      definition: 'implement',
      iteration: 1,
      assignmentId: null,
      state: 'ready',
    });
    expect(new Set(ids(s)).size).toBe(4);
    expect(taskWorkflow(s.board, s.task)).toMatchObject({
      run: { number: 2, state: 'running' },
      current: 'developer',
      waiting: true,
      steps: [{ block: 'implement', capy: null }],
    });
  });

  it('is not changed by what comes late to an earlier one', () => {
    const s = new Sim();
    s.develop(A);
    s.sees(A, { requests: [request('early')] });
    const late = s.issue();
    restart(s);
    const before = s.steps.length;
    // The old Capy reports success and its request is still not answered.
    s.change(draft => {
      draft.executions.set(late.id, {
        ...late,
        state: 'succeeded',
        endedAt: draft.now,
      });
      advanceTask(draft, 't');
    });
    expect(s.steps).toHaveLength(before);
    expect(s.step).toMatchObject({ definition: 'implement', state: 'ready' });
    // The first review of the new run hears nothing of the old request.
    s.develop(B);
    expect(s.step).toMatchObject({ definition: 'review', iteration: 1 });
    expect(s.issue().prompt).not.toContain('note early');
  });
});

describe('the workflow of a task', () => {
  it('is the current version until the first step', () => {
    const s = new Sim({ t: [], later: ['t'] });
    const later = s.board.tasks.find(t => t.id === 'later')!;
    expect(taskWorkflow(s.board, later)).toEqual({
      definition: developmentV4,
      run: null,
      current: null,
      waiting: false,
      visits: {},
      moves: [],
      steps: [],
    });
    // Finished before there were runs: nothing is known about its way.
    expect(taskWorkflow(s.board, { ...later, status: 'done' })).toBeNull();
  });

  it('shows where the task is', () => {
    const s = new Sim();
    const at = () => {
      const { current, waiting } = taskWorkflow(s.board, s.task)!;
      return waiting ? `${current} waits` : current;
    };
    expect(at()).toBe('developer waits');
    s.issue();
    expect(at()).toBe('developer');
    s.report('succeeded');
    s.sees(A);
    expect(at()).toBe('reviewer waits');
    s.issue();
    expect(at()).toBe('reviewer');
    s.report('succeeded');
    s.sees(A, { verdict: s.verdict('changes_requested') });
    expect(at()).toBe('developer waits');
    s.develop(B);
    s.review(B, 'approved', 'r2');
    expect(at()).toBe('pull_request');
    expect(
      taskWorkflow(s.board, s.task)!.steps.map(x => `${x.block}>${x.worker}`),
    ).toEqual([
      'implement>developer',
      'review>reviewer',
      'fix>developer',
      'review>reviewer',
    ]);
    const visits = () => taskWorkflow(s.board, s.task)!.visits;
    const soFar = {
      implement: 1,
      developer: 2,
      review: 2,
      reviewer: 2,
      rounds: 1,
      fix: 1,
      pull_request: 1,
    };
    expect(visits()).toEqual(soFar);
    s.sees(B, { state: 'closed' });
    expect(at()).toBe('canceled');
    expect(visits()).toEqual({ ...soFar, closed: 1, canceled: 1 });
    const { moves } = taskWorkflow(s.board, s.task)!;
    expect(moves.map(m => m.block)).toEqual([
      'implement',
      'developer',
      'review',
      'reviewer',
      'rounds',
      'fix',
      'developer',
      'review',
      'reviewer',
      'pull_request',
      'closed',
      'canceled',
    ]);
    // The first step has the real clock, as the plan was accepted with it.
    const times = moves.slice(2).map(m => m.at.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(moves[6].stepId).toBe('t:3');
    // The time before the work belongs to the Capy that was waited for.
    expect(moves[5].at).toEqual(moves[6].at);
    expect(moves[6].workedFrom!.getTime()).toBeGreaterThan(
      moves[6].at.getTime(),
    );
  });

  it('counts a Capy block once it has an order', () => {
    const s = new Sim();
    const visits = () => taskWorkflow(s.board, s.task)!.visits;
    expect(visits()).toEqual({ implement: 1, developer: 1 });
    s.issue();
    expect(visits()).toEqual({ implement: 1, developer: 1 });
    s.report('succeeded');
    s.sees(A, { state: 'merged' });
    expect(visits()).toEqual({
      implement: 1,
      developer: 1,
      merged: 1,
      done: 1,
    });
  });
});

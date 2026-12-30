import { acceptPlan, type PlanInput } from '../board/commands';
import { dependenciesSatisfied } from '../board/graph';
import type { Board } from '../board/types';
import { noticeChanges } from '../notices';
import { workView } from '../views';
import { parseWorkflow, workflowProblems } from './definition';
import { checkDraft, draftOf } from './drafts';
import { proposalProblems } from './proposalForm';
import { decideTasks, type TasksDecision } from './propose';
import { Sim } from './sim';
import { lastAttempt } from './state';
import { planWithCode, planWithoutCode, reviewedTextV3 } from './workflows';

const ada = { kind: 'human' as const, id: 'ada' };
const env = { repoProblems: () => [] };
const proposed = (key: string, more: object = {}) => ({
  key,
  title: `Do ${key}`,
  description: `All about ${key}`,
  workflow: 'development',
  repo: 'acme/api',
  ...more,
});
const PLAN = {
  summary: 'First the API, then the page.',
  tasks: [
    proposed('api'),
    proposed('page', { depends_on: ['api'], waits_for: ['old'] }),
  ],
};

/** The goal `n` is divided by the task `t`; `old` goes on at the same time. */
const planning = () => {
  const s = new Sim({ t: [] }, planWithoutCode, 'plan_without_code');
  const change = (edit: (b: Board) => Board) => {
    s.board = edit(s.board);
  };
  change(b => ({
    ...b,
    goals: [...b.goals, { ...b.goals[0], id: 'm', title: 'Other goal' }],
    tasks: [
      ...b.tasks,
      {
        ...b.tasks[0],
        id: 'old',
        goalId: 'm',
        title: 'Move the database',
        description: 'x'.repeat(5000),
        repo: 'acme/api',
        workflowId: null,
        status: 'waiting',
      },
      {
        ...b.tasks[0],
        id: 'gone',
        goalId: 'm',
        title: 'Given up',
        workflowId: null,
        status: 'canceled',
      },
    ],
  }));
  return s;
};
const propose = (s: Sim, plan: unknown = PLAN) => {
  if (s.step!.state === 'ready') s.issue();
  s.report('succeeded', { answer: JSON.stringify({ result: plan }) });
};
const decide = (s: Sim, more: object, problems = env) => {
  let n = 0;
  return s.command((b, now) =>
    decideTasks(
      b,
      {
        taskId: 't',
        version: s.task.version,
        stepId: s.step!.id,
        ...more,
      } as TasksDecision,
      problems,
      () => `new-${++n}`,
      ada,
      now,
    ),
  );
};
const task = (s: Sim, id: string) => s.board.tasks.find(t => t.id === id)!;

describe('a goal divided by a workflow', () => {
  it('shows the Capy the workflows and the board', () => {
    const s = planning();
    const { prompt } = s.issue();
    expect(prompt).toContain('"development": Development; changes code');
    // Nobody who divides is given a task.
    expect(prompt).not.toContain('"plan_with_code"');
    expect(prompt).toContain('"id":"old","status":"waiting","repo":"acme/api"');
    expect(prompt).toContain('"goal":"Other goal"');
    expect(prompt).not.toContain('Given up');
    expect(prompt).not.toContain('"id":"t"');
    expect(prompt).not.toContain('x'.repeat(400));
    expect(prompt).toContain('waits_for');
    expect(prompt).toContain('Leave out "base_branch"');
  });

  it('makes tasks only once a person accepts them', () => {
    const s = planning();
    propose(s);
    expect(s.board.tasks).toHaveLength(3);
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
    });
    const [work] = workView(s.board, [], [], 1, s.now);
    expect(work).toMatchObject({
      actions: ['decide_tasks'],
      proposal: { value: PLAN, problems: [] },
    });
    expect(decide(s, { accept: true })).toEqual([]);
    expect(s.task.status).toBe('done');
    expect(task(s, 'new-1')).toMatchObject({
      goalId: 'n',
      title: 'Do api',
      repo: 'acme/api',
      workflowId: 'development',
      status: 'waiting',
    });
    expect(task(s, 'new-2').status).toBe('planned');
    expect(dependenciesSatisfied(s.board, task(s, 'new-2'))).toBe(false);
    expect(
      s.board.dependencies
        .filter(d => d.dependent.id === 'new-2')
        .map(d => d.prerequisite.id),
    ).toEqual(['new-1', 'old']);
    expect(s.board.goals[0].status).toBe('in_progress');
  });

  it('begins tasks at the branch that was planned for', () => {
    const s = planning();
    s.board = {
      ...s.board,
      tasks: s.board.tasks.map(t =>
        t.id === 't' ? { ...t, repo: 'Acme/api', baseBranch: 'next' } : t,
      ),
    };
    propose(s, {
      ...PLAN,
      tasks: [
        proposed('a'),
        proposed('b', { base_branch: 'old' }),
        proposed('c', { repo: 'acme/other' }),
      ],
    });
    const [work] = workView(s.board, [], [], 1, s.now);
    expect(work.proposal!.value.tasks[0].base_branch).toBe('next');
    expect(decide(s, { accept: true })).toEqual([]);
    expect(s.board.tasks.slice(3).map(t => t.baseBranch)).toEqual([
      'next',
      'old',
      null,
    ]);
  });

  it('takes the tasks as the person changed them', () => {
    const s = planning();
    propose(s);
    const proposal = {
      ...PLAN,
      tasks: [proposed('api', { title: 'Only this' })],
    };
    expect(decide(s, { accept: true, proposal })).toEqual([]);
    expect(s.board.tasks.slice(3).map(t => t.title)).toEqual(['Only this']);
  });

  it('goes back to the same Capy with the comment, as often as needed', () => {
    const s = planning();
    propose(s);
    const { assignmentId } = lastAttempt(s.board, s.board.steps![0].id)!;
    expect(decide(s, { accept: false, comment: ' ' })).toEqual([
      'comment_required',
    ]);
    expect(decide(s, { accept: false, comment: 'Too many tasks' })).toEqual([]);
    const again = s.issue();
    expect(again.assignmentId).toBe(assignmentId);
    expect(again.prompt).toContain('Too many tasks');
    // It sees the board as it is by now.
    expect(again.prompt).toContain('"id":"old"');
    propose(s, { ...PLAN, summary: 'Just one.', tasks: [proposed('all')] });
    expect(workView(s.board, [], [], 1, s.now)[0].proposal!.value.summary).toBe(
      'Just one.',
    );
    expect(decide(s, { accept: true })).toEqual([]);
    expect(s.board.tasks).toHaveLength(4);
  });

  it.each([
    [{ workflow: 'nope' }, 'there is no workflow nope'],
    [{ workflow: 'plan_with_code' }, 'there is no workflow plan_with_code'],
    [{ repo: null }, 'needs a repo'],
    [{ workflow: 'reviewed_text' }, 'works without a repo'],
    [{ waits_for: ['x'] }, 'there is no task x on the board'],
    [{ waits_for: ['gone'] }, 'was given up'],
    [{ waits_for: ['t'] }, 'its own planning'],
    [{ depends_on: ['b'] }, 'which is not proposed'],
  ])('asks the Capy once more about %j', (more, problem) => {
    const s = planning();
    propose(s, { ...PLAN, tasks: [proposed('a', more)] });
    expect(s.step).toMatchObject({ definition: 'plan', state: 'ready' });
    expect(s.issue().prompt).toContain(problem);
    propose(s);
    expect(s.step!.definition).toBe('approve');
  });

  it('writes nothing when one of the tasks cannot be', () => {
    const s = planning();
    propose(s);
    const before = s.board;
    expect(
      decide(
        s,
        { accept: true },
        { repoProblems: () => ['no access'] as never[] },
      ),
    ).toEqual(['repo_not_executable', 'repo_not_executable']);
    // What was fine when it was proposed may be gone by now.
    s.board = {
      ...s.board,
      tasks: s.board.tasks.map(t =>
        t.id === 'old' ? { ...t, status: 'canceled' } : t,
      ),
    };
    expect(workView(s.board, [], [], 1, s.now)[0].proposal!.problems).toEqual([
      'page: the task old was given up',
    ]);
    expect(decide(s, { accept: true })).toEqual(['withdrawn_prerequisite']);
    expect(s.board.tasks).toHaveLength(before.tasks.length);
  });

  it('refuses a dependency that goes in a circle through the board', () => {
    const s = planning();
    propose(s);
    s.board = {
      ...s.board,
      dependencies: [
        {
          dependent: { kind: 'task', id: 'old' },
          prerequisite: { kind: 'goal', id: 'n' },
        },
      ],
    };
    expect(decide(s, { accept: true })).toEqual(['cycle']);
  });

  it('asks in the inbox and says nothing more once that is done', () => {
    const s = planning();
    propose(s);
    const board = s.board;
    let notices;
    s.command((b, now) => {
      const result = decideTasks(
        b,
        {
          taskId: 't',
          version: s.task.version,
          stepId: s.step!.id,
          accept: true,
        },
        env,
        () => String(Math.random()),
        ada,
        now,
      );
      if (result.ok) notices = noticeChanges(board, result.changes);
      return result;
    });
    expect(notices).toEqual([{ taskId: 't', notice: null }]);
  });
});

describe('the form of a proposal', () => {
  it('finds tasks that wait for each other', () => {
    expect(
      proposalProblems({
        summary: 's',
        tasks: [
          proposed('a', { depends_on: ['b'] }),
          proposed('b', { depends_on: ['a'] }),
        ],
      }),
    ).toEqual(['some tasks depend on each other in a circle']);
    expect(
      proposalProblems({ summary: 's', tasks: [proposed('a'), proposed('a')] }),
    ).toEqual(['two tasks have the key a']);
    expect(proposalProblems({ summary: 's', tasks: [] })).toHaveLength(1);
    expect(proposalProblems(undefined)).toHaveLength(1);
  });
});

describe('kinds of workflows', () => {
  const plan = (more: Partial<PlanInput>, workflowId: string) => {
    const { board } = new Sim({ t: [] });
    const result = acceptPlan(
      { ...board, goals: [], tasks: [] },
      {
        goal: { id: 'n', title: 'n', description: '' },
        tasks: [
          {
            id: 'x',
            title: 'x',
            description: '',
            repo: null,
            baseBranch: null,
            workflowId,
          },
        ],
        dependencies: [],
        ...more,
      },
      env,
      ada,
    );
    return result.ok ? [] : result.rejections.map(r => r.code);
  };
  it('lets only Planning divide, and only the others do tasks', () => {
    expect(plan({ divide: true }, 'plan_without_code')).toEqual([]);
    expect(plan({}, 'plan_without_code')).toEqual(['wrong_kind']);
    expect(plan({ divide: true }, 'reviewed_text')).toEqual(['wrong_kind']);
  });

  it('keeps what belongs to Planning out of the others', () => {
    const { kind, ...other } = planWithoutCode;
    const problems = workflowProblems(other).join('\n');
    expect(problems).toContain('planner: only a Planning workflow');
    expect(problems).toContain('approve: only a Planning workflow');
  });

  it('never ends well without accepted tasks', () => {
    const w = JSON.parse(JSON.stringify(planWithCode));
    w.blocks.approve.next.changes = 'done';
    expect(workflowProblems(w).join()).toContain(
      'done: a run may come here without accepted tasks',
    );
    expect(
      workflowProblems({ ...reviewedTextV3, kind: 'planning' }).join(),
    ).toContain('without accepted tasks');
  });

  it('keeps its kind for ever', () => {
    const { kind, ...draft } = draftOf(planWithoutCode)!;
    expect(kind).toBe('planning');
    const current = parseWorkflow(planWithoutCode);
    expect(
      checkDraft('x', { kind, ...draft }, { current, next: 2 }).problems,
    ).toEqual([]);
    const text = draftOf(reviewedTextV3)!;
    expect(
      checkDraft('x', text, { current, next: 2 }).problems.map(p => p.message),
    ).toEqual(['its kind cannot change; make a new workflow instead']);
  });
});

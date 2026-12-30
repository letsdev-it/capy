import {
  changesRepository,
  isMissing,
  usesRepository,
} from '../workflow/blocks/registry';
import { PLANNING_RULES, type Proposal } from '../workflow/proposalForm';
import { currentWorkflows, isDeleted } from '../workflow/workflows';
import { findGoal, findTask, isWithdrawn } from './graph';
import { isTerminal } from './statuses';
import type { Board, Dependency, Task } from './types';

/**
 * How a goal is to be divided into tasks. A Capy proposes it, a person
 * may change it, and only when a person accepts it there are tasks.
 */

type View = Pick<
  Board,
  'goals' | 'tasks' | 'workflows' | 'deletedWorkflows' | 'dependencies'
>;

/** The workflows a task can be given. */
export const deliveryWorkflows = (board: View) =>
  currentWorkflows(board).filter(
    w =>
      w.kind !== 'planning' &&
      !isDeleted(board, w.id) &&
      !Object.values(w.blocks).some(isMissing),
  );

/** What is wrong about it on this board, as it is now. */
export function proposalMisfits(
  board: View,
  { tasks }: Proposal,
  /** The task that divides the goal. */
  taskId: string,
): string[] {
  const workflows = new Map(deliveryWorkflows(board).map(w => [w.id, w]));
  return tasks.flatMap(({ key, workflow: id, repo, waits_for = [] }) => {
    const workflow = workflows.get(id);
    const problems: string[] = [];
    if (!workflow) problems.push(`there is no workflow ${id} for tasks`);
    else if (usesRepository(workflow) && !repo)
      problems.push(`the workflow ${id} needs a repo`);
    else if (!usesRepository(workflow) && repo)
      problems.push(`the workflow ${id} works without a repo`);
    for (const other of waits_for) {
      if (other === taskId)
        problems.push('it cannot wait for its own planning');
      else if (!findTask(board as Board, other))
        problems.push(`there is no task ${other} on the board`);
      else if (isWithdrawn(board as Board, { kind: 'task', id: other }))
        problems.push(`the task ${other} was given up`);
    }
    return problems.map(problem => `${key}: ${problem}`);
  });
}

/** The proposal as tasks of the goal, with the ids they are to have. */
export function tasksOfProposal(
  { tasks }: Proposal,
  ids: ReadonlyMap<string, string>,
) {
  const ref = (id: string) => ({ kind: 'task' as const, id });
  const dependencies: Dependency[] = tasks.flatMap(t =>
    [
      ...new Set([
        ...(t.depends_on ?? []).map(key => ids.get(key)!),
        ...(t.waits_for ?? []),
      ]),
    ].map(id => ({
      dependent: ref(ids.get(t.key)!),
      prerequisite: ref(id),
    })),
  );
  return {
    tasks: tasks.map(t => ({
      id: ids.get(t.key)!,
      title: t.title,
      description: t.description,
      repo: t.repo || null,
      baseBranch: t.base_branch || null,
      workflowId: t.workflow,
    })),
    dependencies,
  };
}

// ─── What the Capy is told ─────────────────────────────────────────────────

/** Enough to see what goes on, and little enough to be read. */
const MAX_OPEN = 80;
const MAX_OVER = 30;

const short = (value: string, max: number) => {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function describeWorkflows(board: View) {
  return deliveryWorkflows(board)
    .map(w => {
      let use = 'works without a repository';
      if (changesRepository(w))
        use = 'changes code of a repository and brings a pull request';
      else if (usesRepository(w)) use = 'only reads a repository';
      const steps = Object.values(w.blocks).map(b => b.title);
      return `- ${JSON.stringify(w.id)}: ${
        w.title
      }; ${use}. Its blocks: ${steps.join(', ')}.`;
    })
    .join('\n');
}

/**
 * The board as somebody sees it who plans: what goes on, in the same
 * repository first, and what is over lately, so that nothing is done twice.
 */
function describeTasks(board: View, about: Task): string {
  const sameRepo = (t: Task) => !!about.repo && t.repo === about.repo;
  const others = board.tasks.filter(
    t => t.id !== about.id && !['canceled', 'failed'].includes(t.status),
  );
  const first = (a: Task, b: Task) => Number(sameRepo(b)) - Number(sameRepo(a));
  const open = others.filter(t => !isTerminal(t.status)).sort(first);
  // The last ones on the board are the newest.
  const over = others
    .filter(t => isTerminal(t.status))
    .reverse()
    .sort(first);
  const line = (t: Task) =>
    `- ${JSON.stringify({
      id: t.id,
      status: t.status,
      ...(t.repo ? { repo: t.repo } : {}),
      title: short(t.title, 200),
      goal: short(findGoal(board as Board, t.goalId)?.title ?? '', 200),
      ...(t.description ? { description: short(t.description, 300) } : {}),
      ...(t.pr ? { pull_request: t.pr.number } : {}),
    })}`;
  const list = (tasks: Task[], max: number) =>
    tasks.length
      ? [
          ...tasks.slice(0, max).map(line),
          ...(tasks.length > max ? [`(and ${tasks.length - max} more)`] : []),
        ].join('\n')
      : 'None.';
  const repos = [...new Set(others.flatMap(t => t.repo ?? []))].sort();
  return `Tasks that go on or are planned:
${list(open, MAX_OPEN)}

Tasks that were done lately:
${list(over, MAX_OVER)}

Repositories of these tasks: ${repos.join(', ') || 'none'}.`;
}

/** Stands after the text of an order that asks for a proposal. */
export const planningPlace = (board: View, about: Task): string =>
  `${PLANNING_RULES}

Workflows a task can have:
${describeWorkflows(board)}

${describeTasks(board, about)}`;

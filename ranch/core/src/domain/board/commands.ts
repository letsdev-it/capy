import {
  activeDependents,
  exists,
  findCycle,
  findGoal,
  findTask,
  isActive,
  isWithdrawn,
  sameRef,
  tasksOf,
} from './graph';
import { missingIn } from '../workflow/blocks';
import { usesRepository } from '../workflow/definition';
import {
  refreshStatus,
  resumeBlocked,
  startReadyTasks,
} from '../workflow/engine';
import {
  currentWorkflow,
  findWorkflow,
  isDeleted,
} from '../workflow/workflows';
import { isTerminal } from './statuses';
import { checkVersion, Draft, reject } from './draft';
import {
  Actor,
  Board,
  CommandResult,
  Dependency,
  ItemRef,
  Goal,
  Rejection,
  Task,
} from './types';

/**
 * Commands of the board. Only the Ranch Foreman writes the board: each command is
 * decided here against the current board and returns the changes and log
 * events to write in one transaction, or the reasons it was rejected. The
 * `requestedBy` actor is the one the log names (the Ranch Planner, a human, the Ranch Foreman itself).
 */

// ─── Accepting a plan ──────────────────────────────────────────────────────

export type PlanInput = {
  goal: { id: string; title: string; description: string };
  tasks: {
    id: string;
    title: string;
    description: string;
    repo: string | null;
    baseBranch: string | null;
    /** Development when not given. */
    workflowId?: string | null;
  }[];
  /** Dependencies of the new goal and its tasks on any item. */
  dependencies: Dependency[];
  /** Its tasks divide the goal and do nothing else. */
  divide?: boolean;
};

/**
 * What the backend knows about a repository: why a task in it cannot be
 * executed (not in the catalog, no Git integration, no access, no herd with
 * the developer role). Empty when it can.
 */
export type PlanEnvironment = {
  repoProblems(repo: string): string[];
};

/**
 * The Ranch Planner hands over a goal with all its tasks. It lands on the board as
 * a whole, planned, with the tasks whose dependencies are met already ready,
 * or nothing changes and the Ranch Planner gets every reason at once.
 */
export function acceptPlan(
  board: Board,
  plan: PlanInput,
  env: PlanEnvironment,
  requestedBy: Actor,
): CommandResult {
  const goalRef: ItemRef = { kind: 'goal', id: plan.goal.id };
  const problems: Rejection[] = [];
  if (findGoal(board, plan.goal.id)) {
    problems.push({
      code: 'duplicate_id',
      message: 'goal exists',
      item: goalRef,
    });
  }
  if (!plan.tasks.length) {
    problems.push({
      code: 'empty_goal',
      message: 'a goal needs tasks',
      item: goalRef,
    });
  }
  problems.push(
    ...taskProblems(board, plan, env, plan.divide ? 'planning' : undefined),
  );
  if (problems.length) return reject(...problems);

  const draft = new Draft(board);
  const goal: Goal = {
    ...plan.goal,
    status: 'planned',
    supersededBy: null,
    version: 1,
  };
  draft.setGoal(goal, {}, requestedBy);
  draft.events.push({
    kind: 'goal.accepted',
    actor: requestedBy,
    item: goalRef,
    data: { tasks: plan.tasks.map(t => t.id) },
  });
  writeTasks(draft, plan, requestedBy);
  startReadyTasks(draft);
  return { ok: true, changes: draft.changes() };
}

/**
 * Adds tasks to a goal that is on the board already. Returns why it
 * cannot; then nothing is written.
 */
export function addTasks(
  draft: Draft,
  goal: Goal,
  { tasks, dependencies }: Pick<PlanInput, 'tasks' | 'dependencies'>,
  env: PlanEnvironment,
  requestedBy: Actor,
): Rejection[] {
  const plan = { goal, tasks, dependencies };
  const problems = taskProblems(draft.board, plan, env, undefined);
  if (problems.length) return problems;
  draft.events.push({
    kind: 'goal.tasks_added',
    actor: requestedBy,
    item: { kind: 'goal', id: goal.id },
    data: { tasks: tasks.map(t => t.id) },
  });
  writeTasks(draft, plan, requestedBy);
  return [];
}

/** Why these tasks cannot be on the board; empty when they can. */
function taskProblems(
  board: Board,
  plan: Pick<PlanInput, 'goal' | 'tasks' | 'dependencies'>,
  env: PlanEnvironment,
  /** What their workflows have to be for. */
  kind: 'planning' | undefined,
): Rejection[] {
  const goalRef: ItemRef = { kind: 'goal', id: plan.goal.id };
  const problems: Rejection[] = [];
  const ids = new Set<string>();
  for (const t of plan.tasks) {
    const ref: ItemRef = { kind: 'task', id: t.id };
    if (ids.has(t.id) || findTask(board, t.id)) {
      problems.push({
        code: 'duplicate_id',
        message: 'task id is taken',
        item: ref,
      });
    }
    ids.add(t.id);
    const workflow = t.workflowId
      ? findWorkflow(board, t.workflowId)
      : currentWorkflow(board);
    if (!workflow || isDeleted(board, workflow.id)) {
      problems.push({
        code: 'unknown_workflow',
        message: `there is no workflow ${t.workflowId}`,
        item: ref,
      });
    } else if (workflow.kind !== kind) {
      problems.push({
        code: 'wrong_kind',
        message: kind
          ? `${workflow.title} does not divide goals`
          : `${workflow.title} divides goals and cannot do a task`,
        item: ref,
      });
    } else if (missingIn(workflow).length) {
      const names = missingIn(workflow).map(
        x => `“${workflow.blocks[x].title}”`,
      );
      problems.push({
        code: 'missing_block',
        message: `${
          workflow.title
        } has blocks that are not installed: ${names.join(', ')}`,
        item: ref,
      });
    } else if (!usesRepository(workflow)) {
      if (t.repo) {
        problems.push({
          code: 'repo_not_used',
          message: `${workflow.title} works without a repository`,
          item: ref,
        });
      }
    } else if (!t.repo) {
      problems.push({
        code: 'missing_repo',
        message: `${workflow.title} needs a repository, and the task names none`,
        item: ref,
      });
    } else {
      for (const p of env.repoProblems(t.repo)) {
        problems.push({
          code: 'repo_not_executable',
          message: `${t.repo}: ${p}`,
          item: ref,
        });
      }
    }
  }

  const inPlan = (r: ItemRef) =>
    sameRef(r, goalRef) || (r.kind === 'task' && ids.has(r.id));
  for (const d of plan.dependencies) {
    if (!inPlan(d.dependent)) {
      problems.push({
        code: 'foreign_dependent',
        message: 'a plan only adds dependencies of its own goal and tasks',
        item: d.dependent,
      });
    }
    if (sameRef(d.dependent, d.prerequisite)) {
      problems.push({
        code: 'self_dependency',
        message: 'depends on itself',
        item: d.dependent,
      });
    } else if (!inPlan(d.prerequisite)) {
      if (!exists(board, d.prerequisite)) {
        problems.push({
          code: 'unknown_prerequisite',
          message: 'prerequisite does not exist',
          item: d.prerequisite,
        });
      } else if (isWithdrawn(board, d.prerequisite)) {
        problems.push({
          code: 'withdrawn_prerequisite',
          message: 'prerequisite failed, was canceled or replaced',
          item: d.prerequisite,
        });
      }
    }
  }

  const cycle = findCycle(
    [...board.goals.filter(n => n.id !== plan.goal.id), plan.goal],
    [
      ...board.tasks,
      ...plan.tasks.map(t => ({ id: t.id, goalId: plan.goal.id })),
    ],
    [...board.dependencies, ...plan.dependencies],
  );
  if (cycle) {
    problems.push({
      code: 'cycle',
      message: `dependency cycle: ${cycle.join(' → ')}`,
    });
  }
  return problems;
}

function writeTasks(
  draft: Draft,
  plan: Pick<PlanInput, 'goal' | 'tasks' | 'dependencies'>,
  requestedBy: Actor,
) {
  draft.dependencies.push(...plan.dependencies);
  for (const t of plan.tasks) {
    const task: Task = {
      ...t,
      goalId: plan.goal.id,
      status: 'planned',
      statusReason: null,
      outcome: null,
      supersededBy: null,
      version: 1,
    };
    draft.setTask(task, {}, requestedBy);
  }
}

// ─── Readiness ─────────────────────────────────────────────────────────────

/**
 * Brings statuses in line with the steps and starts the tasks that may start
 *. Commands do it at once; this is the periodic check in case that was
 * missed, a migration only came close or a limit was raised.
 */
export function refreshReadiness(board: Board): CommandResult {
  const draft = new Draft(board);
  for (const { id } of board.tasks) refreshStatus(draft, id);
  resumeBlocked(draft);
  startReadyTasks(draft);
  return { ok: true, changes: draft.changes() };
}

// ─── Withdrawal ────────────────────────────────────────────────────────────

export type Withdraw = {
  item: ItemRef;
  version: number;
  /** `failed` is only for tasks: a person says that it did not work out. */
  as: 'canceled' | 'superseded' | 'failed';
  /** The successor of the same kind, for `superseded`. */
  supersededBy?: string;
  reason?: string;
};

/**
 * The Ranch Foreman cancels or supersedes a task or a whole goal, on its own or because a
 * human or the Ranch Planner asked. Refused while an active item depends on it: the Ranch Planner
 * must first replan that dependency, so no work another goal waits for is
 * dropped silently.
 */
export function withdraw(
  board: Board,
  cmd: Withdraw,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const target =
    cmd.item.kind === 'task'
      ? findTask(board, cmd.item.id)
      : findGoal(board, cmd.item.id);
  if (!target) {
    return reject({
      code: 'unknown_item',
      message: 'no such item',
      item: cmd.item,
    });
  }
  const problems = checkVersion(target, cmd.version, cmd.item);
  if (!isActive(board, cmd.item)) {
    problems.push({
      code: 'not_active',
      message: 'already finished or withdrawn',
      item: cmd.item,
    });
  }
  if (cmd.as === 'failed' && cmd.item.kind !== 'task') {
    problems.push({
      code: 'not_a_task',
      message: 'only a task can fail',
      item: cmd.item,
    });
  }
  if (cmd.as === 'superseded') {
    const successor: ItemRef | null = cmd.supersededBy
      ? { kind: cmd.item.kind, id: cmd.supersededBy }
      : null;
    if (
      !successor ||
      sameRef(successor, cmd.item) ||
      !exists(board, successor)
    ) {
      problems.push({
        code: 'missing_successor',
        message: `superseding needs an existing ${cmd.item.kind} as successor`,
        item: cmd.item,
      });
    }
  }
  const prTasks =
    cmd.item.kind === 'task' ? [target as Task] : tasksOf(board, cmd.item.id);
  if (prTasks.some(t => !!t.pr && !isTerminal(t.status))) {
    problems.push({
      code: 'active_pr',
      message: 'Close or merge the pull request at the Git provider first',
      item: cmd.item,
    });
  }
  const dependents = activeDependents(board, cmd.item);
  // A failure is a fact, whoever waits for the task; it can be restarted.
  if (dependents.length && cmd.as !== 'failed') {
    problems.push({
      code: 'has_dependents',
      message: `active items depend on it: ${dependents
        .map(d => {
          const title =
            d.kind === 'task'
              ? findTask(board, d.id)?.title
              : findGoal(board, d.id)?.title;
          return `${d.kind} ${title ?? d.id}`;
        })
        .join(', ')}`,
      item: cmd.item,
    });
  }
  if (problems.length) return reject(...problems);

  const draft = new Draft(board, now);
  const data = cmd.reason ? { reason: cmd.reason } : undefined;
  const superseded = cmd.as === 'superseded';
  const supersededBy = superseded ? cmd.supersededBy! : null;
  // For a task, being replaced is a reason and not a status.
  const patch: Partial<Task> = {
    status: cmd.as === 'failed' ? 'failed' : 'canceled',
    statusReason: superseded ? 'superseded' : null,
    supersededBy,
  };
  if (cmd.item.kind === 'task') {
    const { id, goalId } = target as Task;
    draft.setTask(target as Task, patch, requestedBy, data);
    draft.syncGoal(goalId, { kind: 'foreman' });
    if (cmd.as === 'failed') {
      draft.effects.push({
        type: 'notify_planner',
        goalId,
        taskId: id,
        dependents,
      });
    }
  } else {
    draft.setGoal(
      target as Goal,
      { status: superseded ? 'superseded' : 'canceled', supersededBy },
      requestedBy,
    );
    for (const t of tasksOf(board, cmd.item.id)) {
      if (!isTerminal(t.status)) {
        draft.setTask(t, { ...patch, supersededBy: null }, requestedBy, data);
      }
    }
  }
  // Runs that ended here leave their places to others.
  startReadyTasks(draft);
  return { ok: true, changes: draft.changes() };
}

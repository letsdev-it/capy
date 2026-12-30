import { Draft, checkVersion, reject } from '../board/draft';
import { findGoal, findTask } from '../board/graph';
import { isTerminal } from '../board/statuses';
import type {
  Actor,
  Board,
  CommandResult,
  ItemRef,
  Task,
} from '../board/types';
import type { WorkflowDefinition } from './definition';
import { startReadyTasks } from './engine';
import { runningRunOf, runsOf } from './state';
import type { WorkflowRun } from './types';
import { currentWorkflow } from './workflows';

/**
 * Restart with latest: the run ends where it is and a new one goes from
 * the beginning of the current version. Nothing is carried over. What the old
 * run left at the Git provider is cleaned up afterwards, so a provider
 * that does not answer cannot stop a restart.
 */

/** What a restart would do, for the person who is about to order it. */
export type RestartPreview = {
  workflow: Pick<WorkflowDefinition, 'title' | 'version'>;
  /** Whether work in progress would be stopped. */
  interrupts: boolean;
  /** The pull request that would be closed. */
  closes: number | null;
};

const isOpen = (pr: Task['pr']) =>
  !!pr && pr.state !== 'merged' && pr.state !== 'closed';

/** Null when there is nothing to restart. */
export function restartPreview(
  board: Board,
  task: Task,
): RestartPreview | null {
  const goal = findGoal(board, task.goalId);
  if (
    !runsOf(board, task.id).length ||
    task.statusReason === 'superseded' ||
    goal?.status === 'superseded'
  )
    return null;
  const { title, version } = currentWorkflow(board, task.workflowId);
  return {
    workflow: { title, version },
    interrupts: !!runningRunOf(board, task.id),
    closes: isOpen(task.pr) ? task.pr!.number : null,
  };
}

export function restartTask(
  board: Board,
  cmd: { taskId: string; version: number },
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const item: ItemRef = { kind: 'task', id: cmd.taskId };
  const task = findTask(board, cmd.taskId);
  if (!task) {
    return reject({ code: 'unknown_task', message: 'no such task', item });
  }
  const stale = checkVersion(task, cmd.version, item);
  if (stale.length) return reject(...stale);
  const preview = restartPreview(board, task);
  if (!preview) {
    return reject({
      code: 'not_restartable',
      message: 'the task has not started or was replaced',
      item,
    });
  }

  const draft = new Draft(board, now);
  const last = runsOf(board, task.id).at(-1)!;
  draft.events.push({
    kind: 'human.decided',
    actor: requestedBy,
    item,
    data: {
      decision: 'restart',
      run: last.number,
      workflow: `${preview.workflow.title}, version ${preview.workflow.version}`,
    },
  });
  draft.endAssignmentsOf(task.id, 'restart', requestedBy);
  draft.endRunOf(task.id, 'interrupted', 'restart', requestedBy);
  if (task.pr) {
    const { number, url, state } = task.pr;
    draft.setRun({
      ...draft.board.runs!.find(r => r.id === last.id)!,
      pullRequest: { number, url, state },
      cleanup: preview.closes ? 'close' : null,
    });
  }
  draft.setTask(
    findTask(draft.board, task.id)!,
    {
      // The new run starts below, or once it has a place and its dependencies.
      status: 'planned',
      statusReason: null,
      outcome: null,
      pr: null,
      review: undefined,
      refusalReason: undefined,
    },
    requestedBy,
  );
  const goal = findGoal(draft.board, task.goalId);
  if (goal?.status === 'canceled') {
    // It ended with its last task; there is work to do for it again.
    draft.setGoal(goal, { status: 'planned' }, requestedBy);
  }
  // Work that was going on keeps its place in the limit.
  startReadyTasks(draft, preview.interrupts ? task.id : undefined);
  draft.syncGoal(task.goalId, { kind: 'foreman' });
  return { ok: true, changes: draft.changes() };
}

/** One thing that is left to do about the pull request of an old run. */
export type Cleanup = {
  run: WorkflowRun;
  repo: string;
  number: number;
  /** `drop`: there will be no pull request to name. */
  action: 'close' | 'link' | 'drop';
  replacedBy?: number;
};

export function pendingCleanups(board: Board): Cleanup[] {
  return (board.runs ?? []).flatMap((run): Cleanup[] => {
    const task = findTask(board, run.taskId);
    if (!run.cleanup || !run.pullRequest || !task?.repo) return [];
    const base = { run, repo: task.repo, number: run.pullRequest.number };
    if (run.cleanup === 'close') return [{ ...base, action: 'close' }];
    if (task.pr) {
      return [{ ...base, action: 'link', replacedBy: task.pr.number }];
    }
    return isTerminal(task.status) ? [{ ...base, action: 'drop' }] : [];
  });
}

/** Records that it was done; a repeated or late record changes nothing. */
export function finishCleanup(
  board: Board,
  { run: { id }, action }: Pick<Cleanup, 'run' | 'action'>,
  now: Date = new Date(),
): CommandResult {
  const draft = new Draft(board, now);
  const run = board.runs?.find(r => r.id === id);
  if (run?.cleanup === 'close' && action === 'close') {
    draft.setRun({
      ...run,
      cleanup: 'link',
      pullRequest: { ...run.pullRequest!, state: 'closed' },
    });
  } else if (run?.cleanup === 'link' && action !== 'close') {
    draft.setRun({ ...run, cleanup: null });
  }
  return { ok: true, changes: draft.changes() };
}

import type { Board, BoardChanges, StatusReason, Task } from './board/types';
import {
  currentStepsOf,
  isOpenStep,
  lastAttempt,
  runsOf,
} from './workflow/state';

/**
 * What people are told. A notice about a task that needs a person lasts
 * exactly as long as the need for one, so it cannot be put away before that.
 * One about a result lasts until somebody has read it.
 */

export const NOTICE_CATEGORIES = [
  'question',
  'review',
  'problem',
  'result',
] as const;
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number];

export type Notice = {
  taskId: string;
  category: NoticeCategory;
  /** The reason of `needs_human`, or how the task ended. */
  reason: StatusReason | 'done' | 'failed';
  /** What is asked or what went wrong, in the words of the step. */
  detail: string | null;
};

/** What a change of the board means for the notices of one task. */
export type NoticeChange = {
  taskId: string;
  /** Null when nothing is to be said now; earlier requests are over anyway. */
  notice: Notice | null;
};

type View = Pick<Board, 'tasks' | 'runs' | 'steps' | 'executions'>;

/** The notice for the state a task is in, and what tells it from another. */
function noticeOf(
  view: View,
  task: Task,
): { key: string; notice: Notice } | undefined {
  const { id: taskId, status } = task;
  const { workflow } = runsOf(view, taskId).at(-1) ?? {};
  // Whoever accepted the tasks of a goal knows that it is divided.
  if (status === 'done' && workflow?.kind === 'planning') return undefined;
  if (status === 'done' || status === 'failed') {
    return {
      key: status,
      notice: { taskId, category: 'result', reason: status, detail: null },
    };
  }
  if (status !== 'needs_human' || !task.statusReason) return undefined;
  const reason = task.statusReason;
  if (reason === 'pr_review' || reason === 'merge') {
    return {
      key: reason,
      notice: {
        taskId,
        category: 'review',
        reason,
        detail: task.refusalReason ?? null,
      },
    };
  }
  const step = currentStepsOf(view, taskId).find(isOpenStep);
  const attempt = step && lastAttempt(view, step.id);
  // A person is asked by a block, or by a Capy in the middle of its work.
  const asks =
    reason === 'question' ||
    reason === 'permission' ||
    (reason === 'decision' && !step?.problem);
  return {
    key: [reason, step?.id, attempt?.id, step?.problem].join(':'),
    notice: {
      taskId,
      category: asks ? 'question' : 'problem',
      reason,
      detail: asks
        ? step?.question ?? null
        : step?.problemDetail ?? attempt?.error ?? null,
    },
  };
}

const merge = <T>(
  before: readonly T[] = [],
  changed: readonly T[] = [],
  id: (item: T) => string,
) => {
  const next = new Map(before.map(item => [id(item), item]));
  for (const item of changed) next.set(id(item), item);
  return [...next.values()];
};

/** Which notices end and begin with these changes of a board. */
export function noticeChanges(
  board: View,
  changes: Pick<BoardChanges, 'tasks' | 'runs' | 'steps' | 'executions'>,
): NoticeChange[] {
  if (!changes.tasks.length) return [];
  const after: View = {
    tasks: merge(board.tasks, changes.tasks, t => t.id),
    runs: merge(board.runs, changes.runs, r => r.id),
    steps: merge(board.steps, changes.steps, s => s.id),
    executions: merge(board.executions, changes.executions, e => e.id),
  };
  return changes.tasks.flatMap(task => {
    const old = board.tasks.find(t => t.id === task.id);
    const was = old && noticeOf(board, old);
    const is = noticeOf(after, task);
    return was?.key === is?.key
      ? []
      : [{ taskId: task.id, notice: is?.notice ?? null }];
  });
}

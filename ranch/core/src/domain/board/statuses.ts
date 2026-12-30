import { Goal, GoalStatus, STATUS_CATEGORY, Task, TaskStatus } from './types';

export const isTerminal = (s: TaskStatus) =>
  STATUS_CATEGORY[s] === 'completed' || STATUS_CATEGORY[s] === 'canceled';

/**
 * A goal's status follows its tasks, unless it was withdrawn as a whole:
 * in progress once a task started, done when nothing is left to do and
 * something was done, canceled when everything was withdrawn or failed.
 */
export function deriveGoalStatus(
  goal: Goal,
  tasks: Task[],
  /** Tasks somebody has worked on; after a restart they may be `ready`. */
  started: ReadonlySet<string> = new Set(),
): GoalStatus {
  if (goal.status === 'canceled' || goal.status === 'superseded') {
    return goal.status;
  }
  const active = tasks.filter(t => !isTerminal(t.status));
  if (active.length) {
    return active.some(
      t => STATUS_CATEGORY[t.status] === 'in_progress' || started.has(t.id),
    ) || tasks.some(t => t.status === 'done')
      ? 'in_progress'
      : 'planned';
  }
  return tasks.some(t => t.status === 'done') ? 'done' : 'canceled';
}

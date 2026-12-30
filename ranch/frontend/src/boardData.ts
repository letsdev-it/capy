import type { BoardData, BoardGoal, BoardRef, BoardTask } from './boardTypes';

const isClosed = (status: string) =>
  ['done', 'failed', 'canceled', 'superseded'].includes(status);
const hasActivePr = (task: BoardTask) => !!task.pr && !isClosed(task.status);

/** An active pull request is settled at the Git provider first. */
export const canCancelTask = (task: BoardTask) =>
  !isClosed(task.status) && !hasActivePr(task);
export const canCancelGoal = (data: BoardData, goal: BoardGoal) =>
  !isClosed(goal.status) &&
  !data.tasks.some(t => t.goalId === goal.id && hasActivePr(t));

/** What a task that is ready still waits for: a place in its workflow. */
export function placeText(data: BoardData, task: BoardTask) {
  const id = task.workflowId ?? 'development';
  const runs = data.parallel?.find(p => p.workflow === id);
  return runs
    ? `Waiting for a place: ${runs.running} of ${runs.limit} ${runs.title} running`
    : 'Waiting for a place';
}

/** The task or goal that took over from one that was replaced. */
export function successorOf(data: BoardData, task: BoardTask) {
  if (task.statusReason !== 'superseded') return undefined;
  const goal = data.goals.find(n => n.id === task.goalId);
  const [kind, id] = task.supersededBy
    ? (['task', task.supersededBy] as const)
    : (['goal', goal?.supersededBy] as const);
  const item = (kind === 'task' ? data.tasks : data.goals).find(
    x => x.id === id,
  );
  return item && { kind, id: item.id, title: item.title };
}

export const openStep = (data: BoardData, taskId: string) =>
  data.work.find(w => w.taskId === taskId);

/** Working Capies of a task, with the role of their assignment. */
export function activeCapies(data: BoardData, taskId: string) {
  const roles = new Map(
    data.assignments
      .filter(a => a.taskId === taskId && !a.endedAt)
      .map(a => [a.id, a.role]),
  );
  return data.capies
    .filter(c => roles.has(c.assignmentId) && !c.retiredAt)
    .map(c => ({ ...c, role: roles.get(c.assignmentId) ?? null }));
}

export type Relation = BoardRef & { title: string; status?: string };

/** What this item waits for (prerequisites) and what waits for it. */
export function relations(data: BoardData, item: BoardRef) {
  const describe = (ref: BoardRef): Relation => {
    const target = (ref.kind === 'task' ? data.tasks : data.goals).find(
      x => x.id === ref.id,
    );
    return { ...ref, title: target?.title ?? ref.id, status: target?.status };
  };
  const isMe = (ref: BoardRef) => ref.kind === item.kind && ref.id === item.id;
  return {
    waitsFor: data.dependencies
      .filter(d => isMe(d.dependent))
      .map(d => describe(d.prerequisite)),
    waitedBy: data.dependencies
      .filter(d => isMe(d.prerequisite))
      .map(d => describe(d.dependent)),
  };
}

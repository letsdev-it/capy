import {
  Board,
  Dependency,
  ItemRef,
  Goal,
  STATUS_CATEGORY,
  Task,
} from './types';

const key = (r: ItemRef) => `${r.kind}:${r.id}`;
export const sameRef = (a: ItemRef, b: ItemRef) =>
  a.kind === b.kind && a.id === b.id;

export const findTask = (board: Board, id: string) =>
  board.tasks.find(t => t.id === id);
export const findGoal = (board: Board, id: string) =>
  board.goals.find(n => n.id === id);
export const tasksOf = (board: Board, goalId: string) =>
  board.tasks.filter(t => t.goalId === goalId);

export function exists(board: Board, ref: ItemRef): boolean {
  return ref.kind === 'task'
    ? !!findTask(board, ref.id)
    : !!findGoal(board, ref.id);
}

/** Not finished and not withdrawn: it still needs its prerequisites. */
export function isActive(board: Board, ref: ItemRef): boolean {
  if (ref.kind === 'task') {
    const t = findTask(board, ref.id);
    if (!t) return false;
    const c = STATUS_CATEGORY[t.status];
    return c === 'not_started' || c === 'in_progress';
  }
  const n = findGoal(board, ref.id);
  return !!n && (n.status === 'planned' || n.status === 'in_progress');
}

/** Withdrawn items never satisfy a dependency (a successor does not either). */
export function isWithdrawn(board: Board, ref: ItemRef): boolean {
  if (ref.kind === 'task') {
    const t = findTask(board, ref.id);
    return !!t && STATUS_CATEGORY[t.status] === 'canceled';
  }
  const n = findGoal(board, ref.id);
  return !!n && (n.status === 'canceled' || n.status === 'superseded');
}

/**
 * A task is finished when done; a goal when it has tasks and all are done.
 * A superseded or canceled prerequisite is not finished.
 */
export function isFinished(board: Board, ref: ItemRef): boolean {
  if (ref.kind === 'task') return findTask(board, ref.id)?.status === 'done';
  const tasks = tasksOf(board, ref.id);
  return tasks.length > 0 && tasks.every(t => t.status === 'done');
}

/** The prerequisites of a task: its own and those of its goal. */
export function prerequisitesOf(board: Board, task: Task): ItemRef[] {
  return board.dependencies
    .filter(
      d =>
        sameRef(d.dependent, { kind: 'task', id: task.id }) ||
        sameRef(d.dependent, { kind: 'goal', id: task.goalId }),
    )
    .map(d => d.prerequisite);
}

export function dependenciesSatisfied(board: Board, task: Task): boolean {
  return prerequisitesOf(board, task).every(p => isFinished(board, p));
}

/**
 * Active items that would wait forever if `ref` were withdrawn: those that
 * depend on it or, for a goal, on one of its tasks. A goal's own tasks do
 * not count when the goal is withdrawn as a whole.
 */
export function activeDependents(board: Board, ref: ItemRef): ItemRef[] {
  const targets: ItemRef[] =
    ref.kind === 'goal'
      ? [
          ref,
          ...tasksOf(board, ref.id).map(t => ({
            kind: 'task' as const,
            id: t.id,
          })),
        ]
      : [ref];
  const inside = (r: ItemRef) =>
    ref.kind === 'goal' &&
    (sameRef(r, ref) ||
      (r.kind === 'task' && findTask(board, r.id)?.goalId === ref.id));
  const found = new Map<string, ItemRef>();
  for (const d of board.dependencies) {
    if (!targets.some(t => sameRef(t, d.prerequisite))) continue;
    if (inside(d.dependent) || !isActive(board, d.dependent)) continue;
    found.set(key(d.dependent), d.dependent);
  }
  return [...found.values()];
}

/**
 * A cycle in the dependency graph, or null. A goal is two nodes: its start
 * (which its tasks wait for, and which waits for the goal's prerequisites)
 * and its end (which waits for all its tasks). So "X depends on goal N"
 * points to N's end, and "goal M depends on Y" leaves from M's start.
 */
export function findCycle(
  goals: Pick<Goal, 'id'>[],
  tasks: Pick<Task, 'id' | 'goalId'>[],
  dependencies: Dependency[],
): string[] | null {
  const edges = new Map<string, string[]>();
  const add = (from: string, to: string) =>
    edges.set(from, [...(edges.get(from) ?? []), to]);
  const startOf = (r: ItemRef) =>
    r.kind === 'goal' ? `goal:${r.id}:start` : `task:${r.id}`;
  const endOf = (r: ItemRef) =>
    r.kind === 'goal' ? `goal:${r.id}:end` : `task:${r.id}`;
  for (const t of tasks) {
    add(`task:${t.id}`, `goal:${t.goalId}:start`);
    add(`goal:${t.goalId}:end`, `task:${t.id}`);
  }
  for (const n of goals) add(`goal:${n.id}:end`, `goal:${n.id}:start`);
  for (const d of dependencies)
    add(startOf(d.dependent), endOf(d.prerequisite));

  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];
  const visit = (node: string): string[] | null => {
    if (state.get(node) === 'done') return null;
    if (state.get(node) === 'visiting') {
      return [...path.slice(path.indexOf(node)), node];
    }
    state.set(node, 'visiting');
    path.push(node);
    for (const next of edges.get(node) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(node, 'done');
    return null;
  };
  for (const node of edges.keys()) {
    const cycle = visit(node);
    if (cycle) return cycle;
  }
  return null;
}

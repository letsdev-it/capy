import type { Board, Task } from '../board/types';
import { currentWorkflow, currentWorkflows, isDeleted } from './workflows';

/**
 * How many runs of one workflow go on at once. A run takes its place
 * from its start to its end, also while it waits for a person. How many Capies
 * work is a separate limit of the herds.
 */

export const DEFAULT_PARALLEL = 5;

const limitOf = (board: Pick<Board, 'limits'>, workflowId: string) =>
  board.limits?.[workflowId] ?? board.limits?.default ?? DEFAULT_PARALLEL;

const runningOf = (board: Pick<Board, 'runs'>, workflowId: string) =>
  (board.runs ?? []).filter(
    r => r.state === 'running' && r.workflow.id === workflowId,
  ).length;

/** A lowered limit stops nothing; new runs wait until there is a place. */
export function hasFreePlace(board: Board, task: Task): boolean {
  const { id } = currentWorkflow(board, task.workflowId);
  return runningOf(board, id) < limitOf(board, id);
}

export type ParallelRuns = {
  workflow: string;
  title: string;
  running: number;
  limit: number;
};

export const parallelRuns = (
  board: Pick<Board, 'runs' | 'limits' | 'workflows' | 'deletedWorkflows'>,
): ParallelRuns[] =>
  currentWorkflows(board)
    .map(({ id, title }) => ({
      workflow: id,
      title,
      running: runningOf(board, id),
      limit: limitOf(board, id),
    }))
    .filter(p => p.running > 0 || !isDeleted(board, p.workflow));

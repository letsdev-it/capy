import { Draft } from '../board/draft';
import { dependenciesSatisfied, findTask } from '../board/graph';
import { isTerminal } from '../board/statuses';
import type { Board, CommandResult } from '../board/types';
import {
  boardBranches,
  definitionOf,
  lacksSource,
  refreshStatus,
  runOfStep,
} from './engine';
import { isOpenStep } from './state';
import type { RunSource } from './types';

/**
 * Runs that only read a repository and wait for the commit to read.
 * Finding it is up to the Git provider, so it is asked before a Capy is.
 */
export function missingSources(board: Board) {
  return (board.steps ?? []).filter(isOpenStep).flatMap(step => {
    const task = findTask(board, step.taskId);
    if (
      !task?.repo ||
      isTerminal(task.status) ||
      !dependenciesSatisfied(board, task) ||
      !definitionOf(board, step).requires.source ||
      !lacksSource(board, step)
    )
      return [];
    const { id: runId, source } = runOfStep(board, step);
    return [
      {
        runId,
        taskId: task.id,
        repo: task.repo,
        branch: boardBranches(board, task).baseBranch,
        problem: source?.problem,
      },
    ];
  });
}

/** Written once: a later commit is for a later run. */
export function setSource(
  board: Board,
  { runId, source }: { runId: string; source: RunSource },
  now: Date = new Date(),
): CommandResult {
  const run = board.runs?.find(r => r.id === runId);
  if (
    run?.state !== 'running' ||
    run.source?.revision ||
    (source.problem && run.source?.problem === source.problem)
  )
    return { ok: false, rejections: [] };
  const draft = new Draft(board, now);
  draft.setRun({ ...run, source });
  refreshStatus(draft, run.taskId);
  return { ok: true, changes: draft.changes() };
}

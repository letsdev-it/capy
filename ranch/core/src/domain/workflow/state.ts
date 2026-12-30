import type { Board, BoardExecution, Task } from '../board/types';
import { OPEN_STEP_STATES, StepCause, TaskState, WorkflowStep } from './types';
import { dependenciesSatisfied } from '../board/graph';

/** Reading the steps of a board. */

export const isOpenStep = (step: WorkflowStep) =>
  (OPEN_STEP_STATES as readonly string[]).includes(step.state);

export const stepsOf = (board: Pick<Board, 'steps'>, taskId: string) =>
  (board.steps ?? [])
    .filter(s => s.taskId === taskId)
    .sort((a, b) => a.sequence - b.sequence);

/** The runs of a task, oldest first. */
export const runsOf = (board: Pick<Board, 'runs'>, taskId: string) =>
  (board.runs ?? [])
    .filter(r => r.taskId === taskId)
    .sort((a, b) => a.number - b.number);

export const runningRunOf = (board: Pick<Board, 'runs'>, taskId: string) =>
  runsOf(board, taskId).find(r => r.state === 'running');

/** The run the task is in, or the one it would start now. */
export function currentRunId(board: Pick<Board, 'runs'>, taskId: string) {
  const last = runsOf(board, taskId).at(-1);
  return last?.state === 'running'
    ? last.id
    : `${taskId}:run:${(last?.number ?? 0) + 1}`;
}

/** The steps of the current run; those of earlier runs are only history. */
export function currentStepsOf(
  board: Pick<Board, 'runs' | 'steps'>,
  taskId: string,
) {
  const runId = currentRunId(board, taskId);
  return stepsOf(board, taskId).filter(s => s.runId === runId);
}

/** The first policy keeps at most one step of a run open. */
export const openStepOf = (
  board: Pick<Board, 'runs' | 'steps'>,
  taskId: string,
) => currentStepsOf(board, taskId).find(isOpenStep);

const byStart = (a: BoardExecution, b: BoardExecution) =>
  a.startedAt.getTime() - b.startedAt.getTime();

/** The attempts of a step, oldest first. */
export const attemptsOf = (board: Pick<Board, 'executions'>, stepId: string) =>
  (board.executions ?? []).filter(e => e.stepId === stepId).sort(byStart);

export const lastAttempt = (board: Pick<Board, 'executions'>, stepId: string) =>
  attemptsOf(board, stepId).at(-1);

export const causeKey = (
  c: Pick<StepCause, 'taskId' | 'source' | 'scope' | 'externalId'>,
) => JSON.stringify([c.taskId, c.source, c.scope, c.externalId]);

export function taskState(board: Board, task: Task): TaskState {
  const runId = currentRunId(board, task.id);
  const steps = currentStepsOf(board, task.id);
  const ids = new Set(steps.map(s => s.id));
  return {
    task,
    runId,
    run: runningRunOf(board, task.id),
    steps,
    causes: (board.causes ?? [])
      .filter(c => c.runId === runId)
      .sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime()),
    executions: (board.executions ?? [])
      .filter(e => e.stepId && ids.has(e.stepId))
      .sort(byStart),
    dependenciesMet: dependenciesSatisfied(board, task),
  };
}

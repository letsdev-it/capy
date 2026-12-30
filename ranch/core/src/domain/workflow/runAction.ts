import { Draft } from '../board/draft';
import { findTask } from '../board/graph';
import { isTerminal } from '../board/statuses';
import type { Board, CommandResult, Task } from '../board/types';
import { type ActionState, RETRY_AFTER_MS } from './actStep';
import type { ActionResult } from './blocks/actions';
import {
  advanceTask,
  definitionOf,
  moveStep,
  refreshStatus,
  runOfStep,
  variablesAfter,
} from './engine';
import { isOpenStep, openStepOf } from './state';
import type { WorkflowStep } from './types';

/**
 * The attempts of an action. Each one is stored before it starts, so
 * after a crash it is known that something may have happened.
 */

const openActions = (board: Board) =>
  (board.steps ?? []).filter(
    s => isOpenStep(s) && !!definitionOf(board, s).action,
  );

/** Actions that may start now. */
export const actionsToStart = (board: Board, now: Date): WorkflowStep[] =>
  openActions(board).filter(
    s =>
      s.state === 'ready' &&
      !!s.action &&
      (!s.action.nextAt || Date.parse(s.action.nextAt) <= now.getTime()),
  );

/** Actions somebody has to be at. */
export const actionsGoingOn = (board: Board): WorkflowStep[] =>
  openActions(board).filter(s => s.state === 'active');

const nothing: CommandResult = { ok: false, rejections: [] };

export function startAction(
  board: Board,
  stepId: string,
  now: Date = new Date(),
): CommandResult {
  const step = actionsToStart(board, now).find(s => s.id === stepId);
  if (!step) return nothing;
  const draft = new Draft(board, now);
  moveStep(draft, step, {
    state: 'active',
    sealedAt: step.sealedAt ?? now,
    startedAt: step.startedAt ?? now,
    action: {
      ...step.action!,
      nextAt: null,
      tries: [...step.action!.tries, { startedAt: now.toISOString() }],
    },
  });
  refreshStatus(draft, step.taskId);
  return { ok: true, changes: draft.changes() };
}

/** Writes how the attempt ended; too late when the step is over. */
export function finishAction(
  board: Board,
  { stepId, attempt }: { stepId: string; attempt: number },
  result: ActionResult,
  now: Date = new Date(),
): CommandResult {
  const step = actionsGoingOn(board).find(s => s.id === stepId);
  if (!step || step.action!.tries.length !== attempt) return nothing;
  const { workflow } = runOfStep(board, step);
  const block = workflow.blocks[step.definition];
  const type = definitionOf(board, step).action!;
  const reason = result.kind === 'done' ? undefined : result.reason;
  const action: ActionState = {
    ...step.action!,
    tries: step.action!.tries.map((t, i) =>
      i === attempt - 1
        ? {
            ...t,
            endedAt: now.toISOString(),
            result: result.kind,
            ...(reason ? { reason } : {}),
          }
        : t,
    ),
  };
  const draft = new Draft(board, now);
  if (result.kind === 'done') {
    const exit = result.exit ?? type.outputs[0].id;
    complete(draft, { ...step, action }, { ...result.output, exit });
    return { ok: true, changes: draft.changes() };
  }
  const again =
    result.kind === 'failed' ? !!result.retry : type.repeatable(block.config);
  if (again && action.left > 0) {
    const pause = RETRY_AFTER_MS[RETRY_AFTER_MS.length - action.left];
    moveStep(draft, step, {
      state: 'ready',
      action: {
        ...action,
        left: action.left - 1,
        nextAt: new Date(now.getTime() + pause).toISOString(),
      },
    });
  } else if (
    block.next.failed &&
    (result.kind === 'failed' || type.repeatable(block.config))
  ) {
    complete(
      draft,
      { ...step, action },
      {
        ...(result.kind === 'failed' ? result.output : {}),
        exit: 'failed',
        reason,
      },
    );
    return { ok: true, changes: draft.changes() };
  } else {
    moveStep(draft, step, {
      state: 'waiting_for_human',
      problem: result.kind,
      problemDetail: result.reason,
      action,
    });
  }
  refreshStatus(draft, step.taskId);
  return { ok: true, changes: draft.changes() };
}

/** Ends the step with what came of it and goes on. */
export function complete(
  draft: Draft,
  step: WorkflowStep,
  output: Record<string, unknown>,
) {
  moveStep(
    draft,
    step,
    {
      state: 'completed',
      output,
      variables: variablesAfter(draft.board, step, output),
      problem: null,
      problemDetail: null,
      action: step.action,
    },
    undefined,
    { output },
  );
  advanceTask(draft, step.taskId);
  awaitReading(draft, findTask(draft.board, step.taskId)!);
}

/** What is next may depend on the pull request, which is read again shortly. */
export function awaitReading(draft: Draft, task: Task) {
  if (isTerminal(task.status) || openStepOf(draft.board, task.id)) return;
  draft.setTask(
    task,
    { status: 'waiting', statusReason: 'result', waitingOn: 'provider:git' },
    { kind: 'foreman' },
  );
}

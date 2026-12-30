import { checkVersion, Draft, reject } from '../board/draft';
import { findTask } from '../board/graph';
import { isTerminal } from '../board/statuses';
import type {
  Actor,
  Board,
  CommandResult,
  ItemRef,
  Task,
} from '../board/types';
import { doneBefore, RETRY_AFTER_MS } from './actStep';
import {
  advanceTask,
  capyOf,
  definitionOf,
  opening,
  runOfStep,
  variablesAfter,
  moveStep,
  refreshStatus,
  wakeCapy,
  startReadyTasks,
} from './engine';
import { awaitReading, complete } from './runAction';
import { openStepOf, stepsOf } from './state';
import { endsOf } from './stepDefinitions';
import { workerOf } from './variables';
import type {
  HumanAnswer,
  PullRequestObservation,
  StepAction,
  WorkflowStep,
} from './types';

/**
 * What a person may decide about a step: try again, or accept that a
 * task needs no change. Cancelling is a command of the board (`withdraw`).
 */

/** A reading older than this no longer says what is there now. */
export const FRESH_MS = 60_000;

const lostCapy = (board: Board, step: WorkflowStep) =>
  step.state === 'ready' &&
  capyOf(board, step.assignmentId)?.status === 'error';

/** The decisions a person can take about this task now. */
export function stepActions(board: Board, task: Task): StepAction[] {
  const step = openStepOf(board, task.id);
  if (!step || isTerminal(task.status)) return [];
  if (lostCapy(board, step)) return ['retry'];
  if (step.state !== 'waiting_for_human') return [];
  if (step.problem === 'loop') return ['continue'];
  if (step.problem === 'budget') return ['raise'];
  const own = definitionOf(board, step).actions?.(step);
  if (own && !(own[0] === 'answer' && step.problem)) return own;
  return step.problem === 'no_evidence' &&
    definitionOf(board, step).order === 'implement' &&
    !task.pr
    ? ['retry', 'no_change']
    : ['retry'];
}

/**
 * Whether the decision rests on the absence of a result. Then the provider
 * has to be asked again right before it, as the result may have come late.
 */
export const needsReading = (step: WorkflowStep) =>
  step.problem === 'no_evidence';

export type StepDecision = {
  taskId: string;
  /** The version of the task the person was looking at. */
  version: number;
  stepId: string;
  /** Read for this decision, when `needsReading`. */
  observation?: PullRequestObservation;
};

type Checked =
  | { ok: true; task: Task; step: WorkflowStep }
  | Extract<CommandResult, { ok: false }>;

const hasResult = (
  board: Board,
  step: WorkflowStep,
  o: Extract<PullRequestObservation, { kind: 'confirmed' }>,
) => {
  if (o.pr.state === 'merged' || o.pr.state === 'closed') return true;
  if (definitionOf(board, step).order === 'review') {
    return !!o.verdict || o.pr.sha !== step.input.revision;
  }
  return o.pr.state === 'open';
};

export function check(
  board: Board,
  cmd: StepDecision,
  action: StepAction,
  now: Date,
): Checked {
  const item: ItemRef = { kind: 'task', id: cmd.taskId };
  const task = findTask(board, cmd.taskId);
  if (!task) {
    return reject({ code: 'unknown_task', message: 'no such task', item });
  }
  const stale = checkVersion(task, cmd.version, item);
  if (stale.length) return reject(...stale);
  const step = openStepOf(board, task.id);
  if (!step || step.id !== cmd.stepId) {
    return reject({
      code: 'step_changed',
      message: 'the task is at another step now',
      item,
    });
  }
  if (!stepActions(board, task).includes(action)) {
    return reject({
      code: 'decision_not_allowed',
      message: `${action} is not possible: the step ${step.definition} is ${step.state}`,
      item,
    });
  }
  if (!needsReading(step)) return { ok: true, task, step };

  const o = cmd.observation;
  if (!o || now.getTime() - o.at.getTime() > FRESH_MS) {
    return reject({
      code: 'reading_required',
      message: 'the Git provider has to be asked again first',
      item,
    });
  }
  if (o.kind === 'unavailable' || o.kind === 'undetermined') {
    return reject({
      code: 'provider_unavailable',
      message: `the Git provider gave no clear answer (${o.reason}); try again later`,
      item,
    });
  }
  // A result that is there after all goes its usual way.
  if (o.kind === 'confirmed' && hasResult(board, step, o)) {
    return reject({
      code: 'result_found',
      message: `the result has arrived in pull request #${o.pr.number}`,
      item,
    });
  }
  if (action === 'no_change' && o.kind !== 'missing') {
    return reject({
      code: 'decision_not_allowed',
      message: 'there is a pull request',
      item,
    });
  }
  return { ok: true, task, step };
}

export const decided = (
  draft: Draft,
  step: WorkflowStep,
  decision: StepAction,
  actor: Actor,
) =>
  draft.events.push({
    kind: 'human.decided',
    actor,
    item: { kind: 'task', id: step.taskId },
    data: {
      decision,
      stepId: step.id,
      step: step.definition,
      iteration: step.iteration,
      ...(step.problem ? { problem: step.problem } : {}),
    },
  });

/**
 * Another attempt of the same step, with the same causes. The step waits for
 * resources like any other, and its Capy leaves `error` in the same write.
 */
export function retryStep(
  board: Board,
  cmd: StepDecision,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const checked = check(board, cmd, 'retry', now);
  if (!checked.ok) return checked;
  const { task, step } = checked;
  const draft = new Draft(board, now);
  decided(draft, step, 'retry', requestedBy);
  const role = definitionOf(board, step).requires.capy?.role;
  const assignment = board.assignments.find(
    a => a.id === step.assignmentId && a.role === role && !a.endedAt,
  );
  wakeCapy(draft, step, requestedBy);
  moveStep(
    draft,
    step,
    {
      state: 'ready',
      problem: null,
      problemDetail: null,
      evidence: null,
      assignmentId: assignment?.id ?? null,
      ...(step.action
        ? {
            action: {
              ...step.action,
              left: RETRY_AFTER_MS.length,
              nextAt: null,
            },
          }
        : {}),
    },
    requestedBy,
  );
  refreshStatus(draft, task.id);
  return { ok: true, changes: draft.changes() };
}

/** Another budget for the Capy, as big as that of its block. */
export function raiseBudget(
  board: Board,
  cmd: StepDecision,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const checked = check(board, cmd, 'raise', now);
  if (!checked.ok) return checked;
  const { task, step } = checked;
  const draft = new Draft(board, now);
  decided(draft, step, 'raise', requestedBy);
  wakeCapy(draft, step, requestedBy);
  moveStep(
    draft,
    step,
    {
      state: 'ready',
      problem: null,
      problemDetail: null,
      raised: (step.raised ?? 0) + 1,
    },
    requestedBy,
  );
  refreshStatus(draft, task.id);
  return { ok: true, changes: draft.changes() };
}

/** Lets the run go on; its blocks are counted from this step again. */
export function continueRun(
  board: Board,
  cmd: StepDecision,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const checked = check(board, cmd, 'continue', now);
  if (!checked.ok) return checked;
  const { task, step } = checked;
  const draft = new Draft(board, now);
  decided(draft, step, 'continue', requestedBy);
  moveStep(
    draft,
    step,
    {
      state: 'ready',
      problem: null,
      problemDetail: null,
      ...opening(draft, task, { ...step, problem: null }),
      allowedAt: now,
    },
    requestedBy,
  );
  refreshStatus(draft, task.id);
  return { ok: true, changes: draft.changes() };
}

/**
 * Takes an action as done without doing it: it gives what an earlier run
 * got, or nothing when nobody knows what came of it.
 */
export function acceptAction(
  board: Board,
  cmd: StepDecision,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const checked = check(board, cmd, 'accept', now);
  if (!checked.ok) return checked;
  const { step } = checked;
  const before =
    step.problem === 'repeated'
      ? doneBefore(step, stepsOf(board, step.taskId))?.output
      : undefined;
  const draft = new Draft(board, now);
  decided(draft, step, 'accept', requestedBy);
  complete(draft, step, {
    exit: definitionOf(board, step).action!.outputs[0].id,
    ...before,
    accepted: true,
  });
  return { ok: true, changes: draft.changes() };
}

/** The answer of a person to a question of the workflow; it is final. */
export function answerQuestion(
  board: Board,
  cmd: StepDecision & HumanAnswer,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const checked = check(board, cmd, 'answer', now);
  if (!checked.ok) return checked;
  const { task, step } = checked;
  const read = definitionOf(board, step).readAnswer!(
    cmd,
    requestedBy.id ?? null,
  );
  if (!read.ok) {
    return reject({
      code: read.code,
      message: read.message,
      item: { kind: 'task', id: task.id },
    });
  }
  const { output } = read;
  const draft = new Draft(board, now);
  decided(draft, step, 'answer', requestedBy);
  moveStep(
    draft,
    step,
    {
      state: 'completed',
      output,
      variables: variablesAfter(board, step, output),
    },
    requestedBy,
    { output },
  );
  advanceTask(draft, task.id);
  awaitReading(draft, findTask(draft.board, task.id)!);
  return { ok: true, changes: draft.changes() };
}

/** The task needs no change; only a person may say so. */
export function confirmNoChange(
  board: Board,
  cmd: StepDecision,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const checked = check(board, cmd, 'no_change', now);
  if (!checked.ok) return checked;
  const { task, step } = checked;
  const draft = new Draft(board, now);
  decided(draft, step, 'no_change', requestedBy);
  const output = definitionOf(board, step).outputSchema.parse({
    result: 'no_change',
  });
  moveStep(
    draft,
    step,
    {
      state: 'completed',
      output,
      variables: variablesAfter(board, step, output),
      problem: null,
      problemDetail: null,
    },
    requestedBy,
    { output },
  );
  const { workflow } = runOfStep(board, step);
  const { next } = workflow.blocks[workerOf(workflow, step)];
  if (!endsOf(workflow)[next.no_change]) {
    advanceTask(draft, task.id);
    return { ok: true, changes: draft.changes() };
  }
  draft.setTask(
    task,
    { status: 'done', outcome: 'no_change', statusReason: null },
    requestedBy,
  );
  draft.syncGoal(task.goalId, { kind: 'foreman' });
  startReadyTasks(draft);
  return { ok: true, changes: draft.changes() };
}

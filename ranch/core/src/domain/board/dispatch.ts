import {
  advanceTask,
  capyOf,
  definitionOf,
  issueStep,
  lacksSource,
  policyOf,
} from '../workflow/engine';
import { openStepOf, taskState } from '../workflow/state';
import type { PullRequestObservation, WorkflowStep } from '../workflow/types';
import { Draft, reject } from './draft';
import {
  applyCapyStatus,
  assignCapy,
  AssignCapy,
  reportCapyStatus,
  ReportedStatus,
} from './execution';
import { dependenciesSatisfied, findTask } from './graph';
import { isTerminal } from './statuses';
import {
  Board,
  BoardExecution,
  Capy,
  CommandResult,
  ExecutionUsage,
  Role,
  StopReason,
} from './types';

/**
 * The scheduler: gives ready steps to Capies. It looks at what a step
 * requires and at the resources; why the step is there is not its business.
 */

/** The reason an assignment ended to make room for work that waits. */
export const RELEASED = 'review_capacity';

const roleOf = (board: Board, step: WorkflowStep) =>
  definitionOf(board, step).requires.capy?.role;

/** Ready steps in the order they became ready. */
function readySteps(board: Board): WorkflowStep[] {
  return (board.steps ?? [])
    .filter(step => {
      if (step.state !== 'ready' || step.action || lacksSource(board, step))
        return false;
      const task = findTask(board, step.taskId);
      return (
        !!task && !isTerminal(task.status) && dependenciesSatisfied(board, task)
      );
    })
    .sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime());
}

/** The next step a new Capy of this role could take. */
export function nextStepFor(
  board: Board,
  role: Role | null,
  excluded: ReadonlySet<string> = new Set(),
): WorkflowStep | undefined {
  if (!role) return undefined;
  return readySteps(board).find(
    step =>
      !step.assignmentId &&
      !excluded.has(step.taskId) &&
      roleOf(board, step) === role,
  );
}

/** Assignment, Capy, and its first order are committed together. */
export function dispatchCapy(
  board: Board,
  cmd: Omit<AssignCapy, 'taskId' | 'role'> & {
    stepId: string;
    executionId: string;
  },
  now: Date = new Date(),
): CommandResult {
  const step = readySteps(board).find(s => s.id === cmd.stepId);
  if (!step || step.assignmentId) {
    return reject({
      code: 'step_not_ready',
      message: `step ${cmd.stepId} does not wait for a new Capy`,
    });
  }
  const draft = new Draft(board, now);
  const assigned = assignCapy(draft, {
    ...cmd,
    taskId: step.taskId,
    role: roleOf(board, step)!,
  });
  if (Array.isArray(assigned)) return reject(...assigned);
  issueStep(draft, step, { ...assigned, executionId: cmd.executionId });
  return { ok: true, changes: draft.changes() };
}

const hasPendingOrder = (board: Board, capy: Capy) =>
  !!board.executions?.some(
    e => e.assignmentId === capy.assignmentId && e.state === 'pending',
  );

/** Capies that take a place in `maxConcurrency` of their herd. */
export const workingIn = (board: Board, herd: string) =>
  board.capies.filter(
    c =>
      c.herd === herd &&
      (c.status === 'provisioning' ||
        c.status === 'busy' ||
        (c.status === 'idle' && hasPendingOrder(board, c))),
  ).length;

/**
 * Gives the longest waiting step of this herd back to the Capy it belongs to,
 * if the herd has a free place. A switched off herd goes on with the
 * assignments it has, so that is not checked here.
 */
export function continueStep(
  board: Board,
  cmd: { herd: string; maxConcurrency: number; executionId: string },
  now: Date = new Date(),
): CommandResult {
  const nothing: CommandResult = { ok: false, rejections: [] };
  if (workingIn(board, cmd.herd) >= cmd.maxConcurrency) return nothing;
  for (const step of readySteps(board)) {
    const assignment = board.assignments.find(a => a.id === step.assignmentId);
    const capy = assignment && capyOf(board, assignment.id);
    if (
      !capy ||
      assignment.endedAt ||
      capy.herd !== cmd.herd ||
      capy.status !== 'idle'
    )
      continue;
    const draft = new Draft(board, now);
    issueStep(draft, step, {
      assignment,
      capy,
      executionId: cmd.executionId,
    });
    return { ok: true, changes: draft.changes() };
  }
  return nothing;
}

/** Applies a reading of the Git provider to the version it was made for. */
export function observeTask(
  board: Board,
  cmd: {
    taskId: string;
    version: number;
    observation: PullRequestObservation;
  },
  now: Date = new Date(),
): CommandResult {
  const task = findTask(board, cmd.taskId);
  if (!task || task.version !== cmd.version || isTerminal(task.status)) {
    return reject({
      code: 'stale_version',
      message: 'Task changed during observation',
    });
  }
  const draft = new Draft(board, now);
  advanceTask(draft, task.id, cmd.observation);
  return { ok: true, changes: draft.changes() };
}

export type ExecutionReport = {
  capyId: string;
  executionId: string;
  state: 'running' | 'succeeded' | 'failed' | 'interrupted';
  waitingFor?: 'permission' | 'question';
  status: ReportedStatus;
  error?: string;
  refusalReason?: string;
  /** The last message of the Capy. */
  answer?: string;
  usage?: ExecutionUsage;
  /** The runner ended it by itself. */
  stopped?: StopReason;
};

/** Apply only a live execution's report, never a delayed terminal report. */
export function reportBoardExecution(
  board: Board,
  report: ExecutionReport,
  now: Date = new Date(),
): CommandResult {
  const capy = board.capies.find(c => c.capyId === report.capyId);
  const assignment = board.assignments.find(a => a.id === capy?.assignmentId);
  const execution = board.executions?.find(e => e.id === report.executionId);
  if (
    !capy ||
    !assignment ||
    assignment.endedAt ||
    execution?.assignmentId !== assignment.id
  ) {
    return reject({ code: 'unknown_execution', message: report.executionId });
  }
  const refusalReason = report.refusalReason?.trim();
  if (execution.state !== 'running' && execution.state !== 'pending') {
    // A successful execution may first be observed before its refusal reason.
    // Accept that missing detail without changing the execution outcome.
    if (
      execution.state === 'succeeded' &&
      report.state === 'succeeded' &&
      refusalReason &&
      !execution.refusalReason
    ) {
      const draft = new Draft(board, now);
      draft.executions.set(execution.id, { ...execution, refusalReason });
      draft.touchTask(assignment.taskId);
      return { ok: true, changes: draft.changes() };
    }
    if (capy.status === 'offline') {
      // The host is back. Its last attempt may have failed, but a person may
      // have ordered another one since.
      const step = openStepOf(board, assignment.taskId);
      const failed =
        step?.assignmentId === assignment.id &&
        step.state === 'waiting_for_human' &&
        step.problem !== 'no_evidence';
      return reportCapyStatus(
        board,
        { capyId: capy.capyId, status: failed ? 'error' : 'idle' },
        now,
      );
    }
    return { ok: true, changes: new Draft(board, now).changes() };
  }
  let { status } = report;
  if (report.state !== 'running')
    status = report.state === 'succeeded' ? 'idle' : 'error';
  const draft = new Draft(board, now);
  if (execution.state !== report.state) {
    const next: BoardExecution = {
      ...execution,
      state: report.state,
      error: report.error ?? null,
      endedAt: report.state === 'running' ? null : now,
      ...(report.state === 'succeeded' && refusalReason
        ? { refusalReason }
        : {}),
      ...(report.state === 'succeeded' && report.answer
        ? { answer: report.answer }
        : {}),
      ...(report.usage ? { usage: report.usage } : {}),
      ...(report.state === 'failed' && report.stopped
        ? { stopped: report.stopped }
        : {}),
    };
    draft.executions.set(next.id, next);
    // The task version protects the state from concurrent decisions.
    draft.touchTask(assignment.taskId);
  }
  const problem = applyCapyStatus(draft, capy, assignment.taskId, {
    status,
    ...(status === 'waiting_for_human'
      ? { waitingFor: report.waitingFor ?? 'question' }
      : {}),
  });
  if (problem) return reject(problem);
  advanceTask(draft, assignment.taskId);
  return { ok: true, changes: draft.changes() };
}

/**
 * Ends the assignment of an idle Capy whose part is done for now, if other
 * work waits for its place in a full herd. The runner must offer the freed
 * slot on a later heartbeat.
 */
export function releaseSlot(
  board: Board,
  cmd: {
    host: string;
    herd: string;
    role: Role;
    maxCapies: number;
    /** Capies the runner itself reports as idle. */
    idleIds: ReadonlySet<string>;
    excluded: ReadonlySet<string>;
  },
  now = new Date(),
): CommandResult {
  const full = board.capies.filter(
    c => c.host === cmd.host && c.herd === cmd.herd && !c.retiredAt,
  );
  const draft = new Draft(board, now);
  if (
    full.length >= cmd.maxCapies &&
    nextStepFor(board, cmd.role, cmd.excluded)
  ) {
    const longestIdle = full
      .filter(c => c.status === 'idle' && cmd.idleIds.has(c.capyId))
      .sort(
        (a, b) => a.statusChangedAt.getTime() - b.statusChangedAt.getTime(),
      );
    for (const { assignmentId } of longestIdle) {
      const assignment = board.assignments.find(a => a.id === assignmentId);
      const task = assignment && findTask(board, assignment.taskId);
      if (
        task &&
        !assignment.endedAt &&
        !openStepOf(board, task.id) &&
        policyOf(board, task.id).mayRelease(
          taskState(board, task),
          assignment.role,
        )
      ) {
        draft.endAssignment(assignment, RELEASED, { kind: 'foreman' });
        break;
      }
    }
  }
  return { ok: true, changes: draft.changes() };
}

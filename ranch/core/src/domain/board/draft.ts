import { findGoal, tasksOf } from './graph';
import { deriveGoalStatus, isTerminal } from './statuses';
import { causeKey, isOpenStep, runningRunOf, stepsOf } from '../workflow/state';
import type {
  Signal,
  StepCause,
  WorkflowRun,
  WorkflowStep,
} from '../workflow/types';
import {
  Actor,
  Assignment,
  Board,
  BoardChanges,
  BoardEffect,
  BoardEvent,
  BoardExecution,
  Capy,
  Dependency,
  ItemRef,
  Goal,
  Rejection,
  Task,
} from './types';

export const reject = (
  ...rejections: Rejection[]
): { ok: false; rejections: Rejection[] } => ({ ok: false, rejections });

export function checkVersion(
  item: { version: number },
  version: number,
  ref: ItemRef,
): Rejection[] {
  return item.version === version
    ? []
    : [
        {
          code: 'stale_version',
          message: `${ref.kind} ${ref.id} is at version ${item.version}, not ${version}`,
          item: ref,
        },
      ];
}

const RUN_ENDS: Partial<
  Record<Task['status'], Exclude<WorkflowRun['state'], 'running'>>
> = { done: 'completed', failed: 'failed', canceled: 'canceled' };

const merge = <T>(base: T[], changed: Map<string, T>, id: (x: T) => string) => [
  ...base.map(x => changed.get(id(x)) ?? x),
  ...[...changed.values()].filter(c => !base.some(b => id(b) === id(c))),
];

/**
 * Collects the changes of one command, so later steps see earlier ones. Its
 * rules hold for every command: a task changing status logs it and moves its
 * goal along; a task reaching a final status ends its assignments and
 * retires their Capies.
 */
export class Draft {
  readonly goals = new Map<string, Goal>();
  readonly tasks = new Map<string, Task>();
  readonly assignments = new Map<string, Assignment>();
  readonly capies = new Map<string, Capy>();
  readonly dependencies: Dependency[] = [];
  readonly events: BoardEvent[] = [];
  readonly executions = new Map<string, BoardExecution>();
  readonly runs = new Map<string, WorkflowRun>();
  readonly steps = new Map<string, WorkflowStep>();
  readonly causes = new Map<string, StepCause>();
  readonly effects: BoardEffect[] = [];
  readonly signals: Signal[] = [];
  constructor(private readonly base: Board, readonly now: Date = new Date()) {}

  get board(): Board {
    return {
      goals: merge(this.base.goals, this.goals, n => n.id),
      tasks: merge(this.base.tasks, this.tasks, t => t.id),
      dependencies: [...this.base.dependencies, ...this.dependencies],
      assignments: merge(this.base.assignments, this.assignments, a => a.id),
      capies: merge(this.base.capies, this.capies, c => c.capyId),
      executions: merge(this.base.executions ?? [], this.executions, e => e.id),
      runs: merge(this.base.runs ?? [], this.runs, r => r.id),
      steps: merge(this.base.steps ?? [], this.steps, s => s.id),
      causes: merge(this.base.causes ?? [], this.causes, causeKey),
      limits: this.base.limits,
      signalAddress: this.base.signalAddress,
      signals: [...(this.base.signals ?? []), ...this.signals],
      workflows: this.base.workflows,
      deletedWorkflows: this.base.deletedWorkflows,
    };
  }

  setTask(
    task: Task,
    patch: Partial<Task>,
    actor: Actor,
    data?: Record<string, unknown>,
  ) {
    const current = this.tasks.get(task.id) ?? task;
    const original = this.base.tasks.find(t => t.id === task.id);
    const next: Task = {
      ...current,
      // Whom it waited for ends with the status, unless the patch says more.
      ...(patch.status ? { waitingOn: null } : {}),
      ...patch,
      version: original ? original.version + 1 : current.version,
    };
    this.tasks.set(task.id, next);
    if (
      next.status !== current.status ||
      next.statusReason !== current.statusReason
    ) {
      this.events.push({
        kind: 'task.status_changed',
        actor,
        item: { kind: 'task', id: task.id },
        from: current.status,
        to: next.status,
        data: {
          ...(next.statusReason ? { reason: next.statusReason } : {}),
          ...(next.outcome ? { outcome: next.outcome } : {}),
          ...data,
        },
      });
    }
    if (next.status !== current.status && isTerminal(next.status)) {
      const reason = `task ${next.status}`;
      this.endAssignmentsOf(task.id, reason, actor);
      this.endRunOf(task.id, RUN_ENDS[next.status]!, reason, actor);
    }
  }

  setGoal(goal: Goal, patch: Partial<Goal>, actor: Actor) {
    const current = this.goals.get(goal.id) ?? goal;
    const original = this.base.goals.find(n => n.id === goal.id);
    this.goals.set(goal.id, {
      ...current,
      ...patch,
      version: original ? original.version + 1 : current.version,
    });
    if (patch.status && patch.status !== current.status) {
      this.events.push({
        kind: 'goal.status_changed',
        actor,
        item: { kind: 'goal', id: goal.id },
        from: current.status,
        to: patch.status,
      });
    }
  }

  /**
   * Writes a step and moves the version of its task with it, so two decisions
   * about the steps of one task cannot both be written.
   */
  setStep(step: WorkflowStep, event?: BoardEvent) {
    this.steps.set(step.id, step);
    if (event) this.events.push(event);
    this.touchTask(step.taskId);
  }

  setRun(run: WorkflowRun) {
    this.runs.set(run.id, run);
    this.touchTask(run.taskId);
  }

  /** Ends the current run of a task with everything still open in it. */
  endRunOf(
    taskId: string,
    state: Exclude<WorkflowRun['state'], 'running'>,
    reason: string,
    actor: Actor,
  ) {
    this.cancelStepsOf(taskId, reason, actor);
    const run = runningRunOf(this.board, taskId);
    if (run) {
      this.setRun({ ...run, state, endedAt: this.now, endReason: reason });
    }
  }

  private cancelStepsOf(taskId: string, reason: string, actor: Actor) {
    for (const step of stepsOf(this.board, taskId).filter(isOpenStep)) {
      this.setStep(
        {
          ...step,
          state: 'canceled',
          endedAt: this.now,
          endReason: reason,
        },
        {
          kind: 'step.ended',
          actor,
          item: { kind: 'task', id: taskId },
          from: step.state,
          to: 'canceled',
          data: {
            stepId: step.id,
            step: step.definition,
            iteration: step.iteration,
            reason,
          },
        },
      );
    }
  }

  setCause(cause: StepCause) {
    this.causes.set(causeKey(cause), cause);
    this.touchTask(cause.taskId);
  }

  /** Signals are only added, and the version of the task moves with them. */
  setSignal(signal: Signal) {
    this.signals.push(signal);
    const run = this.board.runs!.find(r => r.id === signal.runId)!;
    this.touchTask(run.taskId);
  }

  touchTask(taskId: string) {
    const task = this.base.tasks.find(t => t.id === taskId);
    if (task && !this.tasks.has(taskId)) {
      this.setTask(task, {}, { kind: 'foreman' });
    }
  }

  /** Brings a goal in line with its tasks. */
  syncGoal(goalId: string, actor: Actor) {
    const board = this.board;
    const goal = findGoal(board, goalId);
    if (!goal) return;
    const started = new Set(
      (board.steps ?? []).filter(s => s.startedAt).map(s => s.taskId),
    );
    const status = deriveGoalStatus(goal, tasksOf(board, goalId), started);
    if (status !== goal.status) this.setGoal(goal, { status }, actor);
  }

  addAssignment(assignment: Assignment, actor: Actor) {
    this.assignments.set(assignment.id, assignment);
    this.events.push({
      kind: 'assignment.created',
      actor,
      item: { kind: 'task', id: assignment.taskId },
      data: {
        assignmentId: assignment.id,
        role: assignment.role,
        herd: assignment.herd,
      },
    });
  }

  setCapy(
    capy: Capy,
    patch: Partial<Capy>,
    actor: Actor,
    taskId: string,
    data?: Record<string, unknown>,
  ) {
    const current = this.capies.get(capy.capyId) ?? capy;
    const next: Capy = { ...current, ...patch };
    if (patch.status && patch.status !== current.status) {
      next.statusChangedAt = this.now;
      if (patch.status === 'retired') next.retiredAt = this.now;
      this.events.push({
        kind: 'capy.status_changed',
        actor,
        item: { kind: 'task', id: taskId },
        from: current.status,
        to: patch.status,
        data: { capyId: capy.capyId, name: capy.name, ...data },
      });
    }
    // A concurrent withdrawal must not be overwritten by a late status report.
    const task = this.base.tasks.find(t => t.id === taskId);
    if (task && !this.tasks.has(taskId)) this.setTask(task, {}, actor);
    this.capies.set(capy.capyId, next);
  }

  /** Ends an assignment and retires its Capy. */
  endAssignment(assignment: Assignment, reason: string, actor: Actor) {
    const current = this.assignments.get(assignment.id) ?? assignment;
    if (current.endedAt) return;
    this.assignments.set(assignment.id, {
      ...current,
      endedAt: this.now,
      endReason: reason,
    });
    this.events.push({
      kind: 'assignment.ended',
      actor,
      item: { kind: 'task', id: assignment.taskId },
      data: { assignmentId: assignment.id, reason },
    });
    for (const execution of this.board.executions ?? []) {
      if (
        execution.assignmentId === assignment.id &&
        (execution.state === 'running' || execution.state === 'pending')
      ) {
        this.executions.set(execution.id, {
          ...execution,
          state: 'interrupted',
          endedAt: this.now,
          error: reason,
        });
      }
    }
    const capy = this.board.capies.find(c => c.assignmentId === assignment.id);
    if (capy && capy.status !== 'retired') {
      this.setCapy(capy, { status: 'retired' }, actor, assignment.taskId);
    }
  }

  endAssignmentsOf(taskId: string, reason: string, actor: Actor) {
    for (const a of this.board.assignments) {
      if (a.taskId === taskId && !a.endedAt)
        this.endAssignment(a, reason, actor);
    }
  }

  changes(): BoardChanges {
    return {
      goals: [...this.goals.values()],
      tasks: [...this.tasks.values()],
      dependencies: this.dependencies,
      assignments: [...this.assignments.values()],
      capies: [...this.capies.values()],
      events: this.events,
      ...(this.executions.size
        ? { executions: [...this.executions.values()] }
        : {}),
      ...(this.runs.size ? { runs: [...this.runs.values()] } : {}),
      ...(this.steps.size ? { steps: [...this.steps.values()] } : {}),
      ...(this.causes.size ? { causes: [...this.causes.values()] } : {}),
      ...(this.signals.length ? { signals: this.signals } : {}),
      ...(this.effects.length ? { effects: this.effects } : {}),
    };
  }
}

import { checkVersion, Draft, reject } from './draft';
import { dependenciesSatisfied, findTask } from './graph';
import { advanceTask, refreshStatus, returnStep } from '../workflow/engine';
import { lastAttempt, openStepOf } from '../workflow/state';
import {
  Actor,
  Assignment,
  Board,
  Capy,
  CapyStatus,
  CommandResult,
  ItemRef,
  Rejection,
  Role,
  STATUS_CATEGORY,
  WaitingReason,
} from './types';

/**
 * Capies on the board: the Ranch Foreman creates one in provisioning for a role
 * of a task; the runner accepts, confirms or refuses it and reports its
 * status. These are facts about the performer. What they mean for the task
 * follows from its workflow step (`workflow/engine.ts`).
 */

const foreman: Actor = { kind: 'foreman' };

/** The most active assignments a task may have per role (Ranch Foreman rule). */
export const MAX_ACTIVE_PER_ROLE: Record<string, number> = {
  developer: 1,
  reviewer: 1,
  arbiter: 1,
};

export const activeAssignmentsOf = (board: Board, taskId: string) =>
  board.assignments.filter(a => a.taskId === taskId && !a.endedAt);

// ─── Assigning work ────────────────────────────────────────────────────────

/** A retired Capy's name returns to the pool after this long. */
export const NAME_REUSE_AFTER_MS = 10 * 60 * 1000;

/**
 * Whether a name is in use: by an active Capy, or by one retired less than
 * `NAME_REUSE_AFTER_MS` ago, so late reports and logs stay unambiguous.
 * The backend asks the same about all herds when picking a name.
 */
export function isNameTaken(board: Board, name: string, now: Date): boolean {
  return board.capies.some(
    c =>
      c.name === name &&
      (c.status !== 'retired' ||
        !c.retiredAt ||
        now.getTime() - c.retiredAt.getTime() < NAME_REUSE_AFTER_MS),
  );
}

export type AssignCapy = {
  taskId: string;
  version: number;
  role: Role;
  herd: string;
  host: string;
  /** Ids and name given by the Ranch Foreman; see `capyName`. */
  assignmentId: string;
  capyId: string;
  name: string;
};

/**
 * Gives a role of a task to a herd: the assignment and its Capy in
 * provisioning, written to the draft. Returns the reasons if it cannot.
 */
export function assignCapy(
  draft: Draft,
  cmd: AssignCapy,
): { assignment: Assignment; capy: Capy } | Rejection[] {
  const { board, now } = draft;
  const ref: ItemRef = { kind: 'task', id: cmd.taskId };
  const task = findTask(board, cmd.taskId);
  if (!task)
    return [{ code: 'unknown_task', message: 'no such task', item: ref }];
  const problems: Rejection[] = checkVersion(task, cmd.version, ref);
  const category = STATUS_CATEGORY[task.status];
  if (category === 'completed' || category === 'canceled') {
    problems.push({
      code: 'not_assignable',
      message: `task is ${task.status}`,
      item: ref,
    });
  }
  if (!dependenciesSatisfied(board, task)) {
    problems.push({
      code: 'dependencies_not_met',
      message: 'dependencies are not finished',
      item: ref,
    });
  }
  const limit = MAX_ACTIVE_PER_ROLE[cmd.role];
  const sameRole = activeAssignmentsOf(board, task.id).filter(
    a => a.role === cmd.role,
  );
  if (limit !== undefined && sameRole.length >= limit) {
    problems.push({
      code: 'role_taken',
      message: `task already has ${cmd.role}`,
      item: ref,
    });
  }
  if (board.assignments.some(a => a.id === cmd.assignmentId)) {
    problems.push({
      code: 'duplicate_id',
      message: 'assignment id is taken',
      item: ref,
    });
  }
  if (board.capies.some(c => c.capyId === cmd.capyId)) {
    problems.push({
      code: 'duplicate_id',
      message: 'Capy id is taken',
      item: ref,
    });
  }
  if (isNameTaken(board, cmd.name, now)) {
    problems.push({
      code: 'name_taken',
      message: `${cmd.name} is active or retired too recently`,
      item: ref,
    });
  }
  if (problems.length) return problems;

  const assignment: Assignment = {
    id: cmd.assignmentId,
    taskId: task.id,
    role: cmd.role,
    herd: cmd.herd,
    startedAt: now,
    endedAt: null,
    endReason: null,
  };
  draft.addAssignment(assignment, foreman);
  const capy: Capy = {
    capyId: cmd.capyId,
    assignmentId: assignment.id,
    name: cmd.name,
    herd: cmd.herd,
    host: cmd.host,
    status: 'provisioning',
    waitingFor: null,
    statusChangedAt: now,
    acceptedAt: null,
    retiredAt: null,
  };
  draft.capies.set(capy.capyId, capy);
  // The task's version moves with every assignment, so two concurrent
  // assignments cannot both pass the role limit.
  draft.touchTask(task.id);
  return { assignment, capy };
}

// ─── Provisioning ──────────────────────────────────────────────────────────

const findCapy = (board: Board, capyId: string) =>
  board.capies.find(c => c.capyId === capyId);

function capyContext(board: Board, capyId: string) {
  const capy = findCapy(board, capyId);
  const assignment =
    capy && board.assignments.find(a => a.id === capy.assignmentId);
  return capy && assignment ? { capy, assignment } : null;
}

const capyActor = (capy: Capy): Actor => ({ kind: 'capy', id: capy.capyId });

/** The runner took a Capy in provisioning. */
export function acceptCapy(
  board: Board,
  cmd: { capyId: string },
  now: Date = new Date(),
): CommandResult {
  const ctx = capyContext(board, cmd.capyId);
  if (!ctx)
    return reject({ code: 'unknown_capy', message: `no Capy ${cmd.capyId}` });
  if (ctx.capy.status !== 'provisioning') {
    return reject({
      code: 'not_provisioning',
      message: `Capy is ${ctx.capy.status}`,
    });
  }
  if (ctx.capy.acceptedAt)
    return { ok: true, changes: new Draft(board, now).changes() };
  const draft = new Draft(board, now);
  draft.setCapy(
    ctx.capy,
    { acceptedAt: now },
    capyActor(ctx.capy),
    ctx.assignment.taskId,
  );
  return { ok: true, changes: draft.changes() };
}

/**
 * Provisioning failed: the runner refused the Capy, a limit passed or its
 * host went offline. The assignment ends with `provisioning_failed`
 * and its step waits for another Capy; the work has never started.
 */
function failProvisioning(
  draft: Draft,
  assignment: Assignment,
  why: string,
  actor: Actor,
) {
  draft.endAssignment(assignment, `provisioning_failed: ${why}`, actor);
  returnStep(draft, assignment.id);
  refreshStatus(draft, assignment.taskId);
}

export function refuseCapy(
  board: Board,
  cmd: { capyId: string; reason: string },
  now: Date = new Date(),
): CommandResult {
  const ctx = capyContext(board, cmd.capyId);
  if (!ctx)
    return reject({ code: 'unknown_capy', message: `no Capy ${cmd.capyId}` });
  if (ctx.capy.status !== 'provisioning') {
    return reject({
      code: 'not_provisioning',
      message: `Capy is ${ctx.capy.status}`,
    });
  }
  const draft = new Draft(board, now);
  failProvisioning(draft, ctx.assignment, cmd.reason, capyActor(ctx.capy));
  return { ok: true, changes: draft.changes() };
}

export type ProvisioningLimits = { acceptMs: number; readyMs: number };

/** Fails every Capy whose acceptance or readiness took too long. */
export function expireProvisioning(
  board: Board,
  limits: ProvisioningLimits,
  now: Date = new Date(),
): CommandResult {
  const draft = new Draft(board, now);
  for (const capy of board.capies) {
    if (capy.status !== 'provisioning') continue;
    const assignment = board.assignments.find(a => a.id === capy.assignmentId);
    if (!assignment) continue;
    const since = now.getTime() - capy.statusChangedAt.getTime();
    if (!capy.acceptedAt && since > limits.acceptMs) {
      failProvisioning(draft, assignment, 'not accepted in time', foreman);
    } else if (since > limits.readyMs) {
      failProvisioning(draft, assignment, 'not ready in time', foreman);
    }
  }
  return { ok: true, changes: draft.changes() };
}

// ─── Capy status ───────────────────────────────────────────────────────────

/** Statuses the runner reports for a Capy it runs. */
export type ReportedStatus = Extract<
  CapyStatus,
  | 'busy'
  | 'idle'
  | 'waiting_for_human'
  | 'waiting_for_quota'
  | 'waiting_for_retry'
  | 'error'
>;

type StatusReport = { status: ReportedStatus; waitingFor?: WaitingReason };

/** Writes a reported status, or says why it cannot be true. */
export function applyCapyStatus(
  draft: Draft,
  capy: Capy,
  taskId: string,
  report: StatusReport,
): Rejection | undefined {
  if (capy.status === 'retired') {
    return { code: 'retired', message: 'Capy is retired' };
  }
  if (capy.status === 'provisioning' && report.status !== 'busy') {
    return {
      code: 'not_confirmed',
      message: 'a Capy in provisioning is confirmed with busy or refused',
    };
  }
  if (report.status === 'waiting_for_human' && !report.waitingFor) {
    return {
      code: 'invalid_reason',
      message: 'waiting_for_human needs what it waits for',
    };
  }
  const waitingFor =
    report.status === 'waiting_for_human' ? report.waitingFor! : null;
  if (capy.status !== report.status || capy.waitingFor !== waitingFor) {
    draft.setCapy(
      capy,
      { status: report.status, waitingFor },
      capyActor(capy),
      taskId,
    );
  }
  return undefined;
}

/**
 * The runner reports a Capy's status; `busy` confirms a Capy in
 * provisioning. `error` means its last execution failed. The
 * status of the task follows from its step and this status.
 */
export function reportCapyStatus(
  board: Board,
  { capyId, ...report }: { capyId: string } & StatusReport,
  now: Date = new Date(),
): CommandResult {
  const ctx = capyContext(board, capyId);
  if (!ctx)
    return reject({ code: 'unknown_capy', message: `no Capy ${capyId}` });
  const { taskId } = ctx.assignment;
  const draft = new Draft(board, now);
  const problem = applyCapyStatus(draft, ctx.capy, taskId, report);
  if (problem) return reject(problem);
  if (draft.capies.size) refreshStatus(draft, taskId);
  return { ok: true, changes: draft.changes() };
}

/**
 * A host lost its heartbeat: its Capies are offline and their tasks blocked
 *. Capies still in provisioning fail at once instead. When the
 * host is back, the runner reports its Capies again.
 */
export function markHostOffline(
  board: Board,
  cmd: { host: string },
  now: Date = new Date(),
): CommandResult {
  const draft = new Draft(board, now);
  for (const capy of board.capies) {
    if (capy.host !== cmd.host) continue;
    const assignment = board.assignments.find(a => a.id === capy.assignmentId);
    if (!assignment || assignment.endedAt) continue;
    if (capy.status === 'provisioning') {
      failProvisioning(draft, assignment, 'host offline', { kind: 'system' });
    } else if (capy.status !== 'offline' && capy.status !== 'retired') {
      draft.setCapy(
        capy,
        { status: 'offline', waitingFor: null },
        { kind: 'system' },
        assignment.taskId,
      );
      refreshStatus(draft, assignment.taskId);
    }
  }
  return { ok: true, changes: draft.changes() };
}

// ─── Reconciling a host's report ───────────────────────────────────────────

const LOST = 'missing from host report';

export type HostReport = {
  host: string;
  /** Every Capy the runner runs on this host: a full report, not a delta. */
  capyIds: string[];
};

/**
 * Compares a host's full report with the board. A reported Capy that
 * is not active on the board (unknown, retired, its assignment ended, e.g.
 * after a short disconnection during which its work went to another herd)
 * gets a stop command and changes nothing. An active Capy of this host that
 * the report lacks is an error: the runner does not know it any more, and
 * the attempt it was working on has failed. A Capy in provisioning may still
 * be missing until its limits pass, and one that has an order waiting is
 * created again with it. A host that does not report at all is offline
 * (`markHostOffline`).
 */
export function reconcileHostReport(
  board: Board,
  report: HostReport,
  now: Date = new Date(),
): CommandResult<{ stop: string[] }> {
  const reported = new Set(report.capyIds);
  const active = (c: Capy) => {
    const a = board.assignments.find(x => x.id === c.assignmentId);
    return c.status !== 'retired' && !!a && !a.endedAt;
  };
  const stop = report.capyIds.filter(id => {
    const c = findCapy(board, id);
    return !c || !active(c) || c.host !== report.host;
  });
  const draft = new Draft(board, now);
  for (const capy of board.capies) {
    if (capy.host !== report.host || !active(capy)) continue;
    if (reported.has(capy.capyId) || capy.status === 'provisioning') continue;
    if (capy.status === 'error') continue;
    const assignment = board.assignments.find(a => a.id === capy.assignmentId)!;
    const step = openStepOf(board, assignment.taskId);
    const own = step?.assignmentId === assignment.id ? step : undefined;
    const attempt = own && lastAttempt(board, own.id);
    if (
      own?.state === 'ready' ||
      (own?.state === 'active' && attempt?.state === 'pending')
    )
      continue;
    draft.setCapy(
      capy,
      { status: 'error', waitingFor: null },
      { kind: 'system' },
      assignment.taskId,
      { reason: LOST },
    );
    if (attempt?.state === 'running') {
      draft.executions.set(attempt.id, {
        ...attempt,
        state: 'failed',
        endedAt: now,
        error: LOST,
      });
      advanceTask(draft, assignment.taskId);
    }
    refreshStatus(draft, assignment.taskId);
  }
  return { ok: true, changes: draft.changes(), stop };
}

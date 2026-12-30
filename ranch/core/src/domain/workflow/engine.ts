import { randomBytes } from 'node:crypto';
import { isMissing, missingIn } from './blocks/registry';
import { Draft } from '../board/draft';
import {
  activeDependents,
  dependenciesSatisfied,
  findTask,
  isFinished,
  prerequisitesOf,
} from '../board/graph';
import { isTerminal } from '../board/statuses';
import {
  Actor,
  Assignment,
  Board,
  BoardEvent,
  BoardExecution,
  Capy,
  HumanReason,
  PauseReason,
  Role,
  Task,
  WaitingOn,
} from '../board/types';
import { planningPlace, proposalMisfits } from '../board/proposal';
import { budgetGone } from './budget';
import { overPassed } from './guard';
import { hasFreePlace } from './limits';
import { signalFor } from './signals';
import { workflowPolicy } from './policy';
import { currentWorkflow } from './workflows';
import {
  attemptsOf,
  currentRunId,
  currentStepsOf,
  isOpenStep,
  lastAttempt,
  openStepOf,
  runningRunOf,
  runsOf,
  stepsOf,
  taskState,
} from './state';
import { saveVariables } from './variables';
import type {
  Decision,
  Evidence,
  PullRequestObservation,
  Settlement,
  StepCause,
  StepDefinition,
  StepNeed,
  StepProblem,
  WorkflowFacts,
  WorkflowPolicy,
  WorkflowRun,
  WorkflowStep,
} from './types';

/**
 * How the Ranch Foreman applies a policy. It records facts, settles the attempt
 * that ended, lets the policy decide and writes the decision to a draft, so
 * all of it is stored in one transaction. It knows steps, attempts and
 * resources, but not what the steps are about.
 */

const foreman: Actor = { kind: 'foreman' };

/** The run of a step says which version of a workflow it follows. */
export function runOfStep(
  board: Pick<Board, 'runs'>,
  step: Pick<WorkflowStep, 'id' | 'runId'>,
): WorkflowRun {
  const run = board.runs?.find(r => r.id === step.runId);
  if (!run) throw new Error(`Step ${step.id} belongs to no run`);
  return run;
}

export const definitionOf = (
  board: Pick<Board, 'runs'>,
  step: WorkflowStep,
): StepDefinition =>
  workflowPolicy(runOfStep(board, step).workflow).definitions[step.definition];

/** Whether a step has to wait for the commit its run reads. */
export const lacksSource = (
  board: Pick<Board, 'runs'>,
  step: WorkflowStep,
): boolean =>
  !!definitionOf(board, step).requires.source &&
  !runOfStep(board, step).source?.revision;

/** What the current run follows, or the one that would start now. */
export const workflowOf = (board: Board, taskId: string) =>
  runningRunOf(board, taskId)?.workflow ??
  currentWorkflow(board, findTask(board, taskId)?.workflowId);

/** The rules of the current run, or of the one that would start now. */
export const policyOf = (board: Board, taskId: string): WorkflowPolicy =>
  workflowPolicy(workflowOf(board, taskId));

/** Every run has its own branch; the first one has the plain name. */
export function boardBranches(
  board: Pick<Board, 'runs'>,
  task: Pick<Task, 'id' | 'baseBranch'>,
) {
  const runs = runsOf(board, task.id);
  const number = runningRunOf(board, task.id)?.number ?? runs.length + 1;
  return {
    baseBranch: task.baseBranch || 'main',
    branch: `capy/board-${task.id}${number > 1 ? `-r${number}` : ''}`,
  };
}

const stepEvent = (
  kind: Extract<BoardEvent['kind'], `step.${string}`>,
  step: WorkflowStep,
  actor: Actor = foreman,
  more: { from?: string; data?: Record<string, unknown> } = {},
): BoardEvent => ({
  kind,
  actor,
  item: { kind: 'task', id: step.taskId },
  ...(more.from ? { from: more.from } : {}),
  to: step.state,
  data: {
    stepId: step.id,
    step: step.definition,
    iteration: step.iteration,
    ...(step.problem ? { problem: step.problem } : {}),
    ...(step.problemDetail ? { detail: step.problemDetail } : {}),
    ...more.data,
  },
});

/** Moves a step to another state and logs it. */
export function moveStep(
  draft: Draft,
  step: WorkflowStep,
  patch: Partial<WorkflowStep>,
  actor: Actor = foreman,
  data?: Record<string, unknown>,
): WorkflowStep {
  const next = { ...step, ...patch };
  if (next.state === step.state) {
    draft.setStep(next);
    return next;
  }
  if (!isOpenStep(next)) next.endedAt = draft.now;
  draft.setStep(
    next,
    stepEvent(isOpenStep(next) ? 'step.changed' : 'step.ended', next, actor, {
      from: step.state,
      data,
    }),
  );
  return next;
}

export const activeAssignment = (board: Board, taskId: string, role: Role) =>
  board.assignments.find(
    a => a.taskId === taskId && a.role === role && !a.endedAt,
  );

export const capyOf = (board: Board, assignmentId: string | null) =>
  board.capies.find(c => c.assignmentId === assignmentId);

// ─── Status of the task ────────────────────────────────────────────────────

const waiting = (reason: PauseReason, on: WaitingOn): StepNeed => ({
  status: 'waiting',
  reason,
  on,
});
const needsOperator = (reason: HumanReason): StepNeed => ({
  status: 'needs_human',
  reason,
  on: 'human:operator',
});

/** What keeps a Capy from its work, if anything does. */
function pauseOf(capy: Capy | undefined): StepNeed | undefined {
  switch (capy?.status) {
    case 'error':
      return needsOperator('error');
    case 'offline':
      return waiting('host_offline', `host:${capy.host}`);
    case 'waiting_for_quota':
      return waiting('quota', `herd:${capy.herd}`);
    case 'waiting_for_retry':
      return waiting('retry', `herd:${capy.herd}`);
    default:
      return undefined;
  }
}

/**
 * What a task with an open step needs. `in_progress` is a step somebody
 * works on; an order the runner has not confirmed yet is still waiting.
 */
export function stepStatus(board: Board, step: WorkflowStep): StepNeed {
  const capy = capyOf(board, step.assignmentId);
  const pause = pauseOf(capy);
  const forCapy = () =>
    waiting('capy', `role:${definitionOf(board, step).requires.capy?.role}`);
  if (step.problem === 'loop') return needsOperator('loop');
  const own = definitionOf(board, step).status?.(step);
  if (own) return own;
  switch (step.state) {
    case 'ready': {
      if (capy?.status === 'error' || capy?.status === 'offline') return pause!;
      const task = findTask(board, step.taskId);
      const missing =
        task && prerequisitesOf(board, task).find(p => !isFinished(board, p));
      if (missing)
        return waiting('dependency', `${missing.kind}:${missing.id}`);
      return lacksSource(board, step)
        ? waiting('repository', 'provider:git')
        : forCapy();
    }
    case 'active':
      if (pause) return pause;
      if (lastAttempt(board, step.id)?.state !== 'running') return forCapy();
      return capy?.status === 'waiting_for_human'
        ? needsOperator(capy.waitingFor ?? 'question')
        : { status: 'in_progress', reason: null, on: null };
    case 'settling':
      return waiting('result', 'provider:git');
    case 'waiting_for_human':
      return needsOperator(
        ['no_evidence', 'budget', 'late'].includes(step.problem ?? '')
          ? 'decision'
          : 'error',
      );
    default:
      return { status: 'in_progress', reason: null, on: null };
  }
}

/** Brings the status of a task and its goal in line with its open step. */
export function refreshStatus(draft: Draft, taskId: string) {
  const { board } = draft;
  const task = findTask(board, taskId);
  const step = task && openStepOf(board, taskId);
  if (!step || isTerminal(task.status)) return;
  const { status, reason, on } = stepStatus(board, step);
  if (
    task.status !== status ||
    task.statusReason !== reason ||
    (task.waitingOn ?? null) !== on
  ) {
    draft.setTask(
      task,
      { status, statusReason: reason, waitingOn: on },
      foreman,
      {
        stepId: step.id,
        step: step.definition,
        iteration: step.iteration,
      },
    );
  }
  draft.syncGoal(task.goalId, foreman);
}

// ─── Applying decisions ────────────────────────────────────────────────────

function takeCauses(draft: Draft, step: WorkflowStep, causes: StepCause[]) {
  for (const cause of causes) {
    draft.setCause({ ...cause, stepId: step.id, withdrawnAt: null });
  }
}

const causeData = (causes: StepCause[]) =>
  causes.length
    ? {
        causes: causes.map(c => ({
          source: c.source,
          scope: c.scope,
          id: c.externalId,
        })),
      }
    : {};

/** A run starts with the version that is current now and keeps it. */
function startRun(draft: Draft, task: Task): WorkflowRun {
  const run: WorkflowRun = {
    id: currentRunId(draft.board, task.id),
    taskId: task.id,
    number: (runsOf(draft.board, task.id).at(-1)?.number ?? 0) + 1,
    workflow: currentWorkflow(draft.board, task.workflowId),
    state: 'running',
    startedAt: draft.now,
    endedAt: null,
    endReason: null,
    ...(draft.board.signalAddress
      ? {
          signals: {
            address: draft.board.signalAddress,
            secret: randomBytes(32).toString('base64url'),
          },
        }
      : {}),
  };
  draft.setRun(run);
  return run;
}

/** How a step begins that needs no Capy; nothing for the others. */
export function opening(
  { board, now }: Draft,
  task: Task,
  step: WorkflowStep,
): Partial<WorkflowStep> {
  return (
    definitionOf(board, step).opens?.(step, {
      task,
      run: runOfStep(board, step),
      steps: currentStepsOf(board, task.id),
      all: stepsOf(board, task.id),
      now,
    }) ?? {}
  );
}

function openStep(
  draft: Draft,
  task: Task,
  decision: Extract<Decision, { kind: 'open' }>,
) {
  const { board } = draft;
  const run = runningRunOf(board, task.id) ?? startRun(draft, task);
  const definition = workflowPolicy(run.workflow).definitions[
    decision.definition
  ];
  const role = definition.requires.capy?.role;
  // A step nobody was ordered to do is not a round.
  const rounds = currentStepsOf(board, task.id).filter(
    s => s.definition === definition.id && s.sealedAt,
  ).length;
  const over = overPassed(
    run.workflow,
    currentStepsOf(board, task.id),
    definition.id,
    { task, run },
  );
  const sequence = (stepsOf(board, task.id).at(-1)?.sequence ?? 0) + 1;
  const opened: WorkflowStep = {
    // The same decision made again gives the same step.
    id: `${task.id}:${sequence}`,
    taskId: task.id,
    runId: run.id,
    definition: definition.id,
    sequence,
    iteration: rounds + 1,
    // Nobody gets it until a person lets the run go on.
    state: over ? 'waiting_for_human' : 'ready',
    problem: over ? 'loop' : null,
    problemDetail: over
      ? `The run has passed ${run.workflow.blocks[over.block].title} ${
          over.passes
        } times`
      : null,
    input: definition.inputSchema.parse(decision.input),
    output: null,
    // Whoever has the role in this task keeps it.
    assignmentId: (role && activeAssignment(board, task.id, role)?.id) ?? null,
    evidence: null,
    readyAt: draft.now,
    sealedAt: null,
    startedAt: null,
    endedAt: null,
    endReason: null,
  };
  const gone = role && !over ? budgetGone(draft.board, opened) : undefined;
  if (gone) {
    // Nobody gets it until a person raises the budget.
    opened.state = 'waiting_for_human';
    opened.problem = 'budget';
    opened.problemDetail = gone;
  }
  const step =
    over || gone ? opened : { ...opened, ...opening(draft, task, opened) };
  draft.setStep(
    step,
    stepEvent('step.opened', step, foreman, {
      data: causeData(decision.causes),
    }),
  );
  takeCauses(draft, step, decision.causes);
  if (task.refusalReason) {
    draft.setTask(
      findTask(draft.board, task.id)!,
      { refusalReason: undefined },
      foreman,
    );
  }
}

function finish(
  draft: Draft,
  task: Task,
  decision: Extract<Decision, { kind: 'finish' }>,
) {
  draft.setTask(
    task,
    {
      status: decision.status,
      outcome: decision.outcome,
      statusReason: null,
    },
    foreman,
    task.pr ? { pr: task.pr } : undefined,
  );
  draft.syncGoal(task.goalId, foreman);
  if (decision.status !== 'done') {
    draft.effects.push({
      type: 'notify_planner',
      goalId: task.goalId,
      taskId: task.id,
      dependents: activeDependents(draft.board, { kind: 'task', id: task.id }),
    });
  }
}

/** Nothing is left for the Capies; the next move is made by people. */
function awaitHuman(
  draft: Draft,
  task: Task,
  { reason, refusalReason }: Extract<Decision, { kind: 'await_human' }>,
) {
  if (
    task.status !== 'needs_human' ||
    task.statusReason !== reason ||
    task.refusalReason !== refusalReason
  ) {
    draft.setTask(
      task,
      {
        status: 'needs_human',
        statusReason: reason,
        waitingOn: reason === 'block' ? 'human:operator' : 'human:maintainer',
        refusalReason,
      },
      foreman,
      refusalReason ? { refusalReason } : undefined,
    );
  }
  draft.syncGoal(task.goalId, foreman);
}

/** Counts only the time between readings that both showed no result. */
export function countMissing(evidence: Evidence | null, at: Date): Evidence {
  const last = evidence?.lastMissingAt && Date.parse(evidence.lastMissingAt);
  return {
    missingMs:
      (evidence?.missingMs ?? 0) +
      (last ? Math.max(0, at.getTime() - last) : 0),
    lastMissingAt: at.toISOString(),
  };
}

function problem(
  draft: Draft,
  step: WorkflowStep,
  kind: StepProblem,
  detail: string | null,
) {
  moveStep(draft, step, {
    state: 'waiting_for_human',
    problem: kind,
    problemDetail: detail,
  });
}

/** Its Capy may work again after an attempt that failed. */
export function wakeCapy(draft: Draft, step: WorkflowStep, actor: Actor) {
  const assignment = draft.board.assignments.find(
    a => a.id === step.assignmentId && !a.endedAt,
  );
  const capy = assignment && capyOf(draft.board, assignment.id);
  if (capy?.status === 'error') {
    draft.setCapy(
      capy,
      { status: 'idle', waitingFor: null },
      actor,
      step.taskId,
      { reason: 'retry' },
    );
  }
}

/** What the block of a step gives to later ones once it has this output. */
export const variablesAfter = (
  board: Board,
  step: WorkflowStep,
  output: Record<string, unknown>,
) =>
  saveVariables(
    runOfStep(board, step).workflow,
    stepsOf(board, step.taskId).filter(
      s => s.runId === step.runId && s.sequence < step.sequence,
    ),
    step,
    output,
  );

/** Writes what became of the last attempt; true when the step is done. */
function applySettlement(
  draft: Draft,
  step: WorkflowStep,
  definition: StepDefinition,
  settlement: Settlement,
  at: Date | undefined,
): boolean {
  switch (settlement.kind) {
    case 'completed': {
      const output = definition.outputSchema.safeParse(settlement.output);
      if (!output.success) {
        const issues = output.error.issues
          .map(i => `${i.path.join('.') || 'result'}: ${i.message}`)
          .join('; ');
        problem(draft, step, 'contract', issues);
        return false;
      }
      moveStep(
        draft,
        step,
        {
          state: 'completed',
          output: output.data,
          variables: variablesAfter(draft.board, step, output.data),
          problem: null,
          problemDetail: null,
        },
        foreman,
        { output: output.data },
      );
      return true;
    }
    case 'problem': {
      if (step.state === 'waiting_for_human') return false;
      const attempts = attemptsOf(draft.board, step.id).length;
      if (
        settlement.problem === 'contract' &&
        attempts <= (definition.corrections ?? 0)
      ) {
        // The same Capy gets it back in its session, with the reason.
        moveStep(draft, step, {
          state: 'ready',
          problem: 'contract',
          problemDetail: settlement.detail,
        });
        return false;
      }
      if (
        settlement.problem === 'stuck' &&
        attemptsOf(draft.board, step.id).filter(e => e.stopped === 'stuck')
          .length === 1
      ) {
        // It happens; the second time a person has a look.
        wakeCapy(draft, step, foreman);
        moveStep(draft, step, {
          state: 'ready',
          problem: null,
          problemDetail: null,
        });
        return false;
      }
      problem(draft, step, settlement.problem, settlement.detail);
      return false;
    }
    case 'unconfirmed': {
      if (step.state === 'waiting_for_human') return false;
      let next = step;
      if (step.state !== 'settling') {
        next = moveStep(draft, step, { state: 'settling', evidence: null });
      }
      if (settlement.evidence === 'missing' && at) {
        const evidence = countMissing(next.evidence, at);
        next = { ...next, evidence };
        if (evidence.missingMs >= definition.evidenceLimitMs) {
          problem(draft, next, 'no_evidence', null);
        } else draft.setStep(next);
      } else if (
        settlement.evidence === 'unknown' &&
        next.evidence?.lastMissingAt
      ) {
        draft.setStep({
          ...next,
          evidence: { ...next.evidence, lastMissingAt: null },
        });
      }
      return false;
    }
    default:
      return false;
  }
}

/** Another pull request than the one of the task says nothing about it. */
function relevant(
  task: Task,
  o: PullRequestObservation | undefined,
): PullRequestObservation | undefined {
  return o?.kind === 'confirmed' && task.pr && task.pr.number !== o.pr.number
    ? {
        kind: 'undetermined',
        at: o.at,
        reason: `Unexpected pull request #${o.pr.number}`,
      }
    : o;
}

/** More than any chain of decisions one event can cause. */
const MAX_DECISIONS = 10;

/**
 * Brings a task as far as the facts allow: records them, settles the open
 * step and applies the policy until it has nothing to add. Calling it again
 * with the same facts changes nothing.
 */
export function advanceTask(
  draft: Draft,
  taskId: string,
  observation?: PullRequestObservation,
) {
  const start = findTask(draft.board, taskId);
  if (!start || isTerminal(start.status)) return;
  if (!mayStart(draft, start)) return;
  const policy = policyOf(draft.board, taskId);
  const pullRequest = relevant(start, observation);
  const facts: WorkflowFacts = {
    now: draft.now,
    ...(pullRequest ? { pullRequest } : {}),
    misfits: proposal => proposalMisfits(draft.board, proposal, taskId),
  };
  const recorded = policy.record(taskState(draft.board, start), facts);
  if (Object.keys(recorded.task).length) {
    draft.setTask(start, recorded.task, foreman);
  }
  for (const cause of recorded.causes) draft.setCause(cause);

  for (let i = 0; ; i++) {
    if (i === MAX_DECISIONS) {
      throw new Error(`The workflow of task ${taskId} does not settle`);
    }
    const { board } = draft;
    const task = findTask(board, taskId)!;
    const decision = policy.reconcile(taskState(board, task), facts);
    let step = openStepOf(board, taskId);
    const attempt =
      step && step.state !== 'ready' ? lastAttempt(board, step.id) : undefined;
    if (step && attempt) {
      if (!step.startedAt && attempt.state === 'running') {
        step = { ...step, startedAt: draft.now };
        draft.setStep(step);
      }
      const definition = definitionOf(board, step);
      const settled = applySettlement(
        draft,
        step,
        definition,
        definition.settle(step, attempt, facts),
        pullRequest?.at,
      );
      if (settled && decision.kind !== 'finish') continue;
    }
    if (decision.kind === 'finish') {
      finish(draft, findTask(draft.board, taskId)!, decision);
      startReadyTasks(draft);
      return;
    }
    if (decision.kind === 'none') {
      // Nothing else happened, so what the step waits for may count.
      const definition =
        step?.state === 'settling' || step?.problem === 'late'
          ? definitionOf(board, step)
          : undefined;
      const found = definition?.watch?.(step!, {
        ...facts,
        signal: signalFor(board, step!),
      });
      if (found && applySettlement(draft, step!, definition!, found, undefined))
        continue;
      break;
    }
    if (decision.kind === 'await_human') {
      awaitHuman(draft, task, decision);
      return;
    }
    apply(draft, task, decision);
  }
  refreshStatus(draft, taskId);
}

function apply(
  draft: Draft,
  task: Task,
  decision: Exclude<Decision, { kind: 'none' | 'finish' | 'await_human' }>,
) {
  const step = openStepOf(draft.board, task.id);
  switch (decision.kind) {
    case 'open':
      openStep(draft, task, decision);
      break;
    case 'update':
      draft.setStep(
        { ...step!, input: decision.input },
        decision.causes.length
          ? stepEvent('step.changed', step!, foreman, {
              data: causeData(decision.causes),
            })
          : undefined,
      );
      takeCauses(draft, step!, decision.causes);
      break;
    case 'cancel_step':
      // Nobody got the order, so what it was about is still open.
      for (const cause of draft.board.causes ?? []) {
        if (cause.stepId === step!.id && !cause.withdrawnAt && !step!.sealedAt)
          draft.setCause({ ...cause, stepId: null });
      }
      moveStep(draft, step!, {
        state: 'canceled',
        endReason: decision.reason,
      });
      if (step!.state === 'active') {
        // Somebody works on it, and what follows needs no result of it.
        const assignment = draft.board.assignments.find(
          a => a.id === step!.assignmentId,
        );
        if (assignment)
          draft.endAssignment(assignment, decision.reason, foreman);
      }
      break;
    default:
  }
}

/**
 * Whether the task has started or may start now. One that may not says why:
 * `planned` waits for other tasks, `ready` only for a place in the limit of
 * its workflow.
 */
function mayStart(draft: Draft, task: Task): boolean {
  const { board } = draft;
  if (task.status !== 'planned' && task.status !== 'ready') return true;
  if (runningRunOf(board, task.id)) return true;
  const satisfied = dependenciesSatisfied(board, task);
  if (satisfied && missingIn(workflowOf(board, task.id)).length) {
    // It would only stop halfway.
    awaitHuman(draft, task, { kind: 'await_human', reason: 'block' });
    return false;
  }
  if (satisfied && hasFreePlace(board, task)) return true;
  const status = satisfied ? 'ready' : 'planned';
  if (task.status !== status) {
    draft.setTask(task, { status, statusReason: null }, foreman);
    draft.syncGoal(task.goalId, foreman);
  }
  return false;
}

/**
 * Goes on with the tasks that waited for a missing block, once it is installed
 * again or the current version has another one.
 */
export function resumeBlocked(draft: Draft) {
  for (const { id } of [...draft.board.tasks]) {
    const { board } = draft;
    const task = findTask(board, id)!;
    const open = openStepOf(board, id);
    const stuck =
      !!open &&
      isMissing(runOfStep(board, open).workflow.blocks[open.definition]);
    if (isTerminal(task.status) || (task.statusReason !== 'block' && !stuck))
      continue;
    if (stuck) refreshStatus(draft, id);
    else if (runningRunOf(board, id)) advanceTask(draft, id);
    else if (!missingIn(workflowOf(board, id)).length) {
      draft.setTask(
        task,
        { status: 'ready', statusReason: null, waitingOn: null },
        foreman,
      );
      advanceTask(draft, id);
    }
  }
}

/**
 * Starts every task whose dependencies are met, as far as the limits allow.
 * Those that already wait for a place go first, after `first` if given.
 */
export function startReadyTasks(draft: Draft, first?: string) {
  const turn = (t: Task) => {
    if (t.id === first) return 0;
    return t.status === 'ready' ? 1 : 2;
  };
  const queue = [...draft.board.tasks].sort((a, b) => turn(a) - turn(b));
  for (const { id, status, goalId } of queue) {
    if (status !== 'planned' && status !== 'ready') continue;
    const { board } = draft;
    if (board.goals.find(n => n.id === goalId)?.status === 'superseded')
      continue;
    if (!currentStepsOf(board, id).length) advanceTask(draft, id);
  }
}

// ─── Attempts ──────────────────────────────────────────────────────────────

/** Whether a step waits for a Capy and nothing else. */
export const isIssuable = (step: WorkflowStep) => step.state === 'ready';

const STOPPED = {
  stuck: 'it showed no sign of life for too long',
  time: 'it took too long',
  budget: 'it had used up its budget',
};

/** The Capy goes on in its session, so it should know what became of it. */
function afterStop(last: BoardExecution | undefined): string {
  return last?.stopped
    ? `Your last attempt at this order was stopped, because ${
        STOPPED[last.stopped]
      }. Look at what is done already and go on from there instead of beginning again. Do not wait for commands that do not end by themselves.\n\n`
    : '';
}

/**
 * Hands a ready step to a Capy: closes its input and causes and stores the
 * complete order, so that repeating it always says the same.
 */
export function issueStep(
  draft: Draft,
  step: WorkflowStep,
  to: { assignment: Assignment; capy: Pick<Capy, 'name'>; executionId: string },
): BoardExecution {
  const { board } = draft;
  const task = findTask(board, step.taskId)!;
  const definition = definitionOf(board, step);
  const required = definition.requires.capy?.role;
  if (to.assignment.role !== required) {
    throw new Error(`Step ${definition.id} requires ${required ?? 'a person'}`);
  }
  const { causes, steps, run } = taskState(board, task);
  const live = causes.filter(c => !c.withdrawnAt && c.stepId);
  const order = definition.prepare(definition.inputSchema.parse(step.input), {
    task,
    run,
    capy: to.capy,
    branches: boardBranches(board, task),
    causes: live.filter(c => c.stepId === step.id),
    humanRequests: live.filter(c => c.source === 'human'),
    reviewerRequests: live.filter(c => c.source === 'reviewer'),
    steps,
    correction: step.problem === 'contract' ? step.problemDetail : null,
    planning: () => planningPlace(board, task),
  });
  const execution: BoardExecution = {
    id: to.executionId,
    assignmentId: to.assignment.id,
    stepId: step.id,
    prompt: afterStop(lastAttempt(board, step.id)) + order.prompt,
    revision: order.revision,
    state: 'pending',
    error: null,
    startedAt: draft.now,
    endedAt: null,
  };
  draft.executions.set(execution.id, execution);
  moveStep(
    draft,
    step,
    {
      state: 'active',
      assignmentId: to.assignment.id,
      sealedAt: step.sealedAt ?? draft.now,
      problem: null,
      problemDetail: null,
      evidence: null,
    },
    foreman,
    {
      executionId: execution.id,
      attempt: attemptsOf(board, step.id).length + 1,
    },
  );
  return execution;
}

/** The order never reached the work, so its step may change again. */
export function returnStep(draft: Draft, assignmentId: string) {
  const step = (draft.board.steps ?? []).find(
    s => s.assignmentId === assignmentId && isOpenStep(s),
  );
  if (!step) return;
  moveStep(draft, step, {
    state: 'ready',
    assignmentId: null,
    sealedAt: null,
  });
}

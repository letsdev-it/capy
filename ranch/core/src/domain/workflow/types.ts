import type { z } from 'zod/v3';
import type { ActionState } from './actStep';
import type { Action } from './blocks/actions';
import type { Proposal } from './proposalForm';
import type { ResultConfig } from './results';
import type { WorkflowDefinition } from './definition';
import type {
  BoardExecution,
  HumanReason,
  Outcome,
  ReviewSnapshot,
  Role,
  StatusReason,
  Task,
  TaskStatus,
  WaitingOn,
} from '../board/types';

/**
 * The workflow of a task. A policy says which step comes next and
 * what its result means. The Ranch Foreman applies the policy (`engine.ts`) and gives ready
 * steps to Capies. Everything here is data and pure functions: a decision
 * depends only on what is stored and on the facts passed in, so it can be made
 * again after a restart or a lost event.
 */

/**
 * - `ready`: waits for resources; its input may still change.
 * - `active`: an attempt was handed to a Capy and has not ended.
 * - `settling`: the attempt succeeded, its result is not confirmed yet.
 * - `waiting_for_human`: only a person can decide what is next.
 */
export const OPEN_STEP_STATES = [
  'ready',
  'active',
  'settling',
  'waiting_for_human',
] as const;
export type StepState =
  | (typeof OPEN_STEP_STATES)[number]
  | 'completed'
  | 'canceled';

/** Why a step waits for a person. */
export type StepProblem =
  | 'failed'
  | 'interrupted'
  /** The attempt succeeded, but the provider kept showing no result of it. */
  | 'no_evidence'
  /** The input or the result does not match the contract of the step. */
  | 'contract'
  /** The run came to a block more often than it may. */
  | 'loop'
  /** An action may have happened; nobody knows. */
  | 'unknown'
  /** An earlier run did this already, and it is not to be done twice. */
  | 'repeated'
  /** The runner ended the attempt: no sign of life, or too much work. */
  | 'stuck'
  | 'time'
  /** The Capy block has used what it may in a run. */
  | 'budget'
  /** Nothing came from outside for as long as the step may wait. */
  | 'late';

/** How long the provider has been confirming that there is no result. */
export type Evidence = { missingMs: number; lastMissingAt: string | null };

/**
 * One pass of a task through a version of a workflow. Steps, their
 * attempts and causes belong to a run, so what comes late to an old run cannot
 * change a newer one. A task has at most one that is `running`.
 */
export type WorkflowRun = {
  id: string;
  taskId: string;
  /** From 1; a restart gives the next one. */
  number: number;
  /** The version it started with and keeps to the end. */
  workflow: WorkflowDefinition;
  state: 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted';
  startedAt: Date;
  endedAt: Date | null;
  endReason: string | null;
  /** The pull request of a run that a newer one replaced. */
  pullRequest?: { number: number; url: string; state?: string } | null;
  /**
   * What is still to be done about it at the provider: close it, then name
   * the pull request that replaced it. It is repeated until it works.
   */
  cleanup?: 'close' | 'link' | null;
  /** What a run that only reads the repository looks at. */
  source?: RunSource | null;
  /** Where its signals are sent, and what makes their addresses. */
  signals?: { address: string; secret: string } | null;
};

/** What another system sent to a block of a run. */
export type Signal = {
  runId: string;
  block: string;
  /** Which time the run waits at the block, from 1. */
  round: number;
  value: unknown;
  receivedAt: Date;
};

/**
 * The head of the base branch when the run first needed it, so that all its
 * Capies read the same commit. Until it is known, `problem` says why.
 */
export type RunSource =
  | { revision: string; problem?: undefined }
  | { revision?: undefined; problem: string };

/**
 * One occurrence of a step in a run, e.g. its second review. Its input is
 * closed when the order is handed over and its output is written once, so a
 * result always says which occurrence and which input it is about.
 */
export type WorkflowStep = {
  id: string;
  taskId: string;
  runId: string;
  definition: string;
  /** The order of the steps of a task, through all its runs. */
  sequence: number;
  /** The round of this definition in the run; a repeated attempt keeps it. */
  iteration: number;
  state: StepState;
  problem: StepProblem | null;
  problemDetail: string | null;
  input: Record<string, unknown>;
  /** What a person was asked, with the values of that moment. */
  question?: string | null;
  /** The request and the attempts of an action. */
  action?: ActionState | null;
  output: Record<string, unknown> | null;
  /** What its Capy block gives to later blocks since it ended. */
  variables?: Record<string, unknown> | null;
  /** The assignment that has to do it; null while anyone of the role may. */
  assignmentId: string | null;
  evidence: Evidence | null;
  readyAt: Date;
  /** When a person let the run go on although it seemed to go round. */
  allowedAt?: Date | null;
  /** How often a person gave its Capy the budget once more. */
  raised?: number | null;
  /** When the input and the causes were closed by handing the order over. */
  sealedAt: Date | null;
  /** When a Capy actually started to work. */
  startedAt: Date | null;
  endedAt: Date | null;
  endReason: string | null;
};

/**
 * Something a step has to respond to. It is identified by the task, `source`,
 * `scope` and `externalId`, and belongs to one step at most, so repeated reads
 * do not order the same work twice.
 */
export type StepCause = {
  taskId: string;
  /** The run that saw it first; no other responds to it. */
  runId: string;
  /** `block` is what came of another block of the workflow. */
  source: 'human' | 'reviewer' | 'conflict' | 'checks' | 'arbiter' | 'block';
  /** What `externalId` is unique in, e.g. `pr:12`. */
  scope: string;
  /** The id of the review or, for a conflict and for checks, the commit. */
  externalId: string;
  /** Null until a step takes it. */
  stepId: string | null;
  author: string | null;
  content: string;
  /** The commit it is about. */
  revision: string | null;
  observedAt: Date;
  /** It stopped applying before any order contained it. */
  withdrawnAt: Date | null;
};

// ─── Facts ─────────────────────────────────────────────────────────────────

export type ObservedPullRequest = {
  number: number;
  sha: string;
  url: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
};

/** What REV formally said about the commit its execution was given. */
export type Verdict = {
  executionId: string;
  revision: string;
  decision: 'approved' | 'changes_requested';
  reviewId: string;
  feedback?: string;
};

/**
 * One reading of the Git provider, started at `at`. Absence, a provider that
 * does not answer and an answer that settles nothing are three different
 * things: only the first one says that there is no pull request.
 */
export type PullRequestObservation =
  | { kind: 'missing'; at: Date }
  | { kind: 'unavailable'; at: Date; reason: string }
  | { kind: 'undetermined'; at: Date; reason: string }
  | {
      kind: 'confirmed';
      at: Date;
      pr: ObservedPullRequest;
      /** Belongs to `pr.sha`. */
      review?: ReviewSnapshot;
      /** Null: looked for and not there. Undefined: nobody looked. */
      verdict?: Verdict | null;
      /** Why DEV left the commit unchanged in this execution. */
      refusal?: { executionId: string; reason: string };
    };

export type WorkflowFacts = {
  now: Date;
  pullRequest?: PullRequestObservation;
  /** What was sent to the open step, if it waits for a signal. */
  signal?: Signal;
  /** Why a proposal does not fit the board as it is now. */
  misfits?(proposal: Proposal): string[];
};

// ─── Contracts ─────────────────────────────────────────────────────────────

/** What a step needs to know to write its order. */
export type OrderFacts = {
  task: Task;
  run?: Pick<WorkflowRun, 'number' | 'startedAt' | 'source'> &
    Partial<Pick<WorkflowRun, 'id' | 'signals'>>;
  capy: { name: string };
  branches: { baseBranch: string; branch: string };
  /** The causes of this step. */
  causes: StepCause[];
  /** Everything people have asked for in this task, oldest first. */
  humanRequests: StepCause[];
  /** What REV asked for in this run, oldest first. */
  reviewerRequests?: StepCause[];
  /** The steps of the run so far. */
  steps?: WorkflowStep[];
  /** The board and the workflows, for whoever divides a goal. */
  planning?(): string;
  /** Why the last attempt gave nothing usable, when it is asked again. */
  correction?: string | null;
};

export type Order = { prompt: string; revision: string | null };

export type Settlement =
  | { kind: 'running' }
  /** `missing` uses up the limit, `unknown` pauses it, `not_read` does neither. */
  | { kind: 'unconfirmed'; evidence: 'missing' | 'unknown' | 'not_read' }
  | { kind: 'completed'; output: Record<string, unknown> }
  | { kind: 'problem'; problem: StepProblem; detail: string | null };

export type HumanAnswer = { value: unknown; comment?: string };

export type Question = {
  text: string;
  answer: ResultConfig;
  comment: boolean;
  /** The answers that need a comment, by the way they lead out. */
  commentRequired: string[];
};

/** What the task of an open step needs. */
export type StepNeed = {
  status: Extract<TaskStatus, 'in_progress' | 'waiting' | 'needs_human'>;
  reason: StatusReason | null;
  on: WaitingOn | null;
};

/**
 * `continue` lets a run go on that has passed a block too often.
 * `accept` takes an action as done that may have happened.
 */
export type StepAction =
  | 'retry'
  | 'no_change'
  | 'continue'
  | 'answer'
  | 'accept'
  /** Gives the Capy the budget of its block once more. */
  | 'raise'
  /** Accepts proposed tasks or sends them back. */
  | 'decide_tasks';

/** What a step may look at when it begins. */
export type OpeningFacts = Pick<OrderFacts, 'task' | 'run' | 'steps'> & {
  now: Date;
  /** The steps of all runs of the task. */
  all: readonly WorkflowStep[];
};

/** What a step is about, whatever the workflow calls it. */
export type StepOrder = 'implement' | 'fix' | 'review' | (string & {});

/**
 * What the Capy of a step may do with the repository; its token allows
 * no more. `change`: push a branch and open a pull request. `review`: publish
 * reviews. `read`: nothing but reading.
 */
export type RepositoryAccess = 'change' | 'review' | 'read';

/** What a Capy block sets; the engine knows what is usual. */
export type CapyLimits = {
  silenceMs?: number;
  workMs?: number;
  /** For all uses of the block in a run. */
  budgetUsd?: number;
  budgetTokens?: number;
};

export type StepDefinition = {
  /** The prompt block that orders the step, or the block that asks a person. */
  id: string;
  order: StepOrder;
  title: string;
  inputSchema: z.ZodTypeAny;
  outputSchema: z.ZodTypeAny;
  /** No Capy when a person does it. */
  requires: {
    capy: {
      role: Role;
      /** Without it the Capy gets neither a checkout nor a token. */
      repository?: RepositoryAccess;
      limits?: CapyLimits;
    } | null;
    /** The commit the run reads has to be known first. */
    source?: boolean;
  };
  /** How long to wait for the result of a successful attempt. */
  evidenceLimitMs: number;
  /** How often an unusable result goes back before a person is asked. */
  corrections?: number;
  /**
   * How a step begins when nobody has to be found for it. It is asked again
   * when a person lets a run go on.
   */
  opens?(step: WorkflowStep, at: OpeningFacts): Partial<WorkflowStep>;
  /** What the task needs while the step is open, if not a Capy. */
  status?(step: WorkflowStep): StepNeed | undefined;
  /** What a person may decide now, besides what is common to all steps. */
  actions?(step: WorkflowStep): StepAction[] | undefined;
  /** It may be taken back also while it waits for a person. */
  retractable?: boolean;
  /** What came of it goes before a verdict of REV. */
  overrules?: boolean;
  /** What came of it, for the one who has to act on it. */
  said?(output: Record<string, unknown>):
    | (Pick<StepCause, 'author' | 'content'> & {
        source: 'arbiter' | 'block' | 'checks';
      })
    | undefined;
  /** What a person is asked, and how the answer is read. */
  question?(step: WorkflowStep): Question;
  /** The tasks a person has to decide about. */
  proposal?(
    facts: Pick<OrderFacts, 'task' | 'run' | 'steps'>,
  ): Proposal | undefined;
  readAnswer?(
    answer: HumanAnswer,
    by: string | null,
  ):
    | { ok: true; output: Record<string, unknown> }
    | { ok: false; code: string; message: string };
  /**
   * Finds the result in the facts, for a step that only waits for something to
   * happen elsewhere. Undefined while there is none.
   */
  watch?(
    step: WorkflowStep,
    facts: WorkflowFacts,
  ): Extract<Settlement, { kind: 'completed' | 'problem' }> | undefined;
  /** How the system does it. */
  action?: Action;
  prepare(input: any, facts: OrderFacts): Order;
  settle(
    step: WorkflowStep,
    execution: BoardExecution,
    facts: WorkflowFacts,
  ): Settlement;
};

/** What the policy may look at: one run. Steps and executions are oldest first. */
export type TaskState = {
  task: Task;
  runId: string;
  /** Undefined before the first step. */
  run?: WorkflowRun;
  steps: WorkflowStep[];
  causes: StepCause[];
  executions: BoardExecution[];
  dependenciesMet: boolean;
};

export type Decision =
  | { kind: 'none' }
  | {
      kind: 'open';
      definition: string;
      input: Record<string, unknown>;
      causes: StepCause[];
    }
  /** Changes a step nobody has started yet. */
  | {
      kind: 'update';
      stepId: string;
      input: Record<string, unknown>;
      causes: StepCause[];
    }
  | { kind: 'cancel_step'; stepId: string; reason: string }
  /** No step is needed: the next move belongs to a person. */
  | {
      kind: 'await_human';
      reason: Extract<HumanReason, 'pr_review' | 'merge' | 'block'>;
      refusalReason?: string;
    }
  | {
      kind: 'finish';
      status: Extract<TaskStatus, 'done' | 'failed' | 'canceled'>;
      outcome: Outcome | null;
    };

export type Recorded = {
  task: Partial<Task>;
  causes: StepCause[];
};

export type WorkflowPolicy = {
  definitions: Record<string, StepDefinition>;
  /** Turns new facts into what is stored; decides nothing. */
  record(state: TaskState, facts: WorkflowFacts): Recorded;
  reconcile(state: TaskState, facts: WorkflowFacts): Decision;
  /**
   * Whether the task can do without the Capy of this role for now. Its place
   * is given away only when other work needs it.
   */
  mayRelease(state: TaskState, role: Role): boolean;
};

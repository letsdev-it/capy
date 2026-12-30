import type {
  Signal,
  StepCause,
  WorkflowRun,
  WorkflowStep,
} from '../workflow/types';
import type { WorkflowDefinition } from '../workflow/definition';

/**
 * The Capy board model. Pure data: no storage, no Backstage.
 * Names and values are the ones stored in the database (snake_case).
 */

/**
 * What a task needs now. Nobody sets it by hand: it follows from the
 * dependencies, the limit of parallel runs and the run of its workflow.
 */
export const TASK_STATUSES = [
  'planned',
  'ready',
  'in_progress',
  'waiting',
  'needs_human',
  'done',
  'failed',
  'canceled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export type TaskCategory =
  | 'not_started'
  | 'in_progress'
  | 'completed'
  | 'canceled';

export const STATUS_CATEGORY: Record<TaskStatus, TaskCategory> = {
  planned: 'not_started',
  ready: 'not_started',
  in_progress: 'in_progress',
  waiting: 'in_progress',
  needs_human: 'in_progress',
  done: 'completed',
  // Ended without its result, like a canceled one: it unlocks nothing.
  failed: 'canceled',
  canceled: 'canceled',
};

export type WaitingReason = 'question' | 'permission';
/** What `needs_human` waits for. */
export type HumanReason =
  | WaitingReason
  /** The workflow cannot tell what is next. */
  | 'decision'
  /** Something failed and a person can still react to it. */
  | 'error'
  /** The run seems to go round. */
  | 'loop'
  /** A block of the workflow is not installed. */
  | 'block'
  /** Both happen at the Git provider. */
  | 'pr_review'
  | 'merge';
/** What `waiting` waits for; it ends without a person. */
export type PauseReason =
  | 'capy'
  | 'result'
  | 'quota'
  | 'retry'
  | 'host_offline'
  | 'dependency'
  /** The provider has not said yet which commit there is to read. */
  | 'repository'
  /** Another system has to send something. */
  | 'signal';
/** The type of waiting or, for `canceled`, that another task replaced it. */
export type StatusReason = HumanReason | PauseReason | 'superseded';

/**
 * Who or what a task waits for, as `kind:name`. `human:operator` answers in
 * the panel, `human:maintainer` acts on the pull request. A workflow may name others.
 */
export type WaitingOn =
  | `human:${string}`
  | `provider:${string}`
  | `role:${string}`
  | `herd:${string}`
  | `host:${string}`
  | `task:${string}`
  | `goal:${string}`
  /** A block that waits for a signal, by its title. */
  | `signal:${string}`;

/** How a done task ended: a merged change, or a confirmed `no_change`. */
export type Outcome = 'changed' | 'no_change';

export type GoalStatus =
  | 'planned'
  | 'in_progress'
  | 'done'
  | 'canceled'
  | 'superseded';

export type ItemKind = 'goal' | 'task';
export type ItemRef = { kind: ItemKind; id: string };

/** `dependent` may not start before `prerequisite` is finished. */
export type Dependency = { dependent: ItemRef; prerequisite: ItemRef };

export type Goal = {
  id: string;
  title: string;
  description: string;
  status: GoalStatus;
  supersededBy: string | null;
  version: number;
};

export type ReviewSnapshot = {
  decision: 'approved' | 'pending' | 'changes_requested' | 'unknown';
  reviewers: { name: string; state: string }[];
  checks: { name: string; state: string; url?: string }[];
  /** CI has more to do, though every check known so far may have ended. */
  checksRunning?: boolean;
  requests: { id: string; author: string; feedback: string }[];
  /** Whether the PR merges cleanly into its base; providers may not know yet. */
  mergeable?: 'mergeable' | 'conflicting' | 'unknown';
};

export type BoardEffect = {
  type: 'notify_planner';
  goalId: string;
  taskId: string;
  dependents: ItemRef[];
};

export type Task = {
  id: string;
  goalId: string;
  title: string;
  description: string;
  repo: string | null;
  baseBranch: string | null;
  /** The workflow it was given; development when there is none. */
  workflowId?: string | null;
  pr?: {
    number: number;
    sha: string;
    url: string;
    state?: 'open' | 'merged' | 'closed' | 'draft';
    /** When this state was first read. */
    observedAt?: string;
  } | null;
  /** The answers about `revision`, never mixed with those about another commit. */
  review?: ReviewSnapshot & { revision?: string; observedAt?: string };
  /** Why DEV left the current commit unchanged. */
  refusalReason?: string;
  status: TaskStatus;
  statusReason: StatusReason | null;
  /** Set for `waiting` and `needs_human` only. */
  waitingOn?: WaitingOn | null;
  outcome: Outcome | null;
  supersededBy: string | null;
  version: number;
};

/** Each herd serves a single role. */
export type Role = 'developer' | 'reviewer' | 'arbiter' | (string & {});

export const CAPY_STATUSES = [
  'provisioning',
  'busy',
  'idle',
  'waiting_for_human',
  'waiting_for_quota',
  'waiting_for_retry',
  'error',
  'offline',
  'retired',
] as const;
export type CapyStatus = (typeof CAPY_STATUSES)[number];

/**
 * A Capy's role on a task, given by the Ranch Foreman to a herd. A record of
 * history: it has no status of its own, only whether and why it ended.
 */
export type Assignment = {
  id: string;
  taskId: string;
  role: Role;
  herd: string;
  startedAt: Date;
  endedAt: Date | null;
  endReason: string | null;
};

/**
 * The Capy of an assignment (1:1). The Ranch Foreman creates it with its id and name in
 * `provisioning`; the runner confirms or refuses it.
 */
export type Capy = {
  capyId: string;
  assignmentId: string;
  name: string;
  herd: string;
  host: string;
  status: CapyStatus;
  /** What a Capy waiting for a human waits for. */
  waitingFor: WaitingReason | null;
  statusChangedAt: Date;
  /** When the runner accepted a Capy in provisioning. */
  acceptedAt: Date | null;
  retiredAt: Date | null;
};

/** The part of the board a command needs to be decided. */
export type Board = {
  goals: Goal[];
  tasks: Task[];
  dependencies: Dependency[];
  assignments: Assignment[];
  capies: Capy[];
  executions?: BoardExecution[];
  runs?: WorkflowRun[];
  steps?: WorkflowStep[];
  causes?: StepCause[];
  /** The current versions of workflows that people published. */
  workflows?: readonly WorkflowDefinition[];
  /** Workflows people deleted: nothing new begins with them. */
  deletedWorkflows?: readonly string[];
  /** Settings of the installation, not stored with the board. */
  limits?: WorkflowLimits;
  /** Where other systems send signals; new runs keep it. */
  signalAddress?: string;
  /** Signals for the runs that go on. */
  signals?: Signal[];
};

/**
 * How many runs of a workflow may go on at once, by its id; `default` is for
 * the others.
 */
export type WorkflowLimits = Readonly<Record<string, number>>;

export type ActorKind = 'planner' | 'foreman' | 'human' | 'capy' | 'system';
export type Actor = { kind: ActorKind; id?: string };

/** An entry for the activity log; the backend adds the time and versions. */
export type BoardEvent = {
  kind:
    | 'goal.accepted'
    | 'goal.tasks_added'
    | 'task.status_changed'
    | 'goal.status_changed'
    | 'human.decided'
    | 'assignment.created'
    | 'assignment.ended'
    | 'capy.status_changed'
    | 'step.opened'
    | 'step.changed'
    | 'step.ended';
  actor: Actor;
  item: ItemRef;
  from?: string;
  to?: string;
  data?: Record<string, unknown>;
};

export type Rejection = { code: string; message: string; item?: ItemRef };

/** What a command changes, for the backend to write in one transaction. */
export type BoardChanges = {
  goals: Goal[];
  tasks: Task[];
  dependencies: Dependency[];
  assignments: Assignment[];
  capies: Capy[];
  executions?: BoardExecution[];
  runs?: WorkflowRun[];
  steps?: WorkflowStep[];
  causes?: StepCause[];
  signals?: Signal[];
  effects?: BoardEffect[];
  events: BoardEvent[];
};

export type CommandResult<T = {}> =
  | ({ ok: true; changes: BoardChanges } & T)
  | { ok: false; rejections: Rejection[] };

/** What an attempt has used, as its runner measured it. */
export type ExecutionUsage = {
  tokens: {
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
  };
  /** Left out when no price is known: missing is not zero. */
  costUsd?: number;
  /** Without waiting for people, quota and the provider. */
  workedMs: number;
};

/** Why the runner itself ended an attempt. */
export type StopReason = 'stuck' | 'time' | 'budget';

export type BoardExecution = {
  id: string;
  assignmentId: string;
  /** The step it is an attempt of; older executions have none. */
  stepId?: string | null;
  /** The complete order, as it was given to the Capy. */
  prompt?: string | null;
  state: 'pending' | 'running' | 'succeeded' | 'failed' | 'interrupted';
  revision: string | null;
  error: string | null;
  startedAt: Date;
  endedAt: Date | null;
  /** Why DEV did not do what was asked. */
  refusalReason?: string;
  /** The last message of the Capy, which holds its answer. */
  answer?: string;
  usage?: ExecutionUsage;
  stopped?: StopReason;
};

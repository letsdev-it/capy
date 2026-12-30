/** The shapes `GET /board` returns, as JSON (dates are ISO strings). */

export type GoalStatus =
  | 'planned'
  | 'in_progress'
  | 'done'
  | 'canceled'
  | 'superseded';

export type TaskStatus =
  | 'planned'
  | 'ready'
  | 'in_progress'
  | 'waiting'
  | 'needs_human'
  | 'done'
  | 'failed'
  | 'canceled';

/** The type of waiting; `superseded` says why a task was canceled. */
export type StatusReason =
  | 'question'
  | 'permission'
  | 'decision'
  | 'error'
  | 'loop'
  | 'block'
  | 'pr_review'
  | 'merge'
  | 'capy'
  | 'result'
  | 'quota'
  | 'retry'
  | 'host_offline'
  | 'dependency'
  | 'repository'
  | 'signal'
  | 'superseded';

export type BoardGoal = {
  id: string;
  title: string;
  description?: string | null;
  status: GoalStatus;
  supersededBy?: string | null;
  version: number;
  /** The item of another board it came from. */
  source?: { provider: string; key: string; url: string };
};

export type BoardTask = {
  id: string;
  goalId: string;
  title: string;
  description?: string | null;
  repo?: string | null;
  baseBranch?: string | null;
  pr?: {
    number: number;
    sha: string;
    url: string;
    state?: 'open' | 'draft' | 'merged' | 'closed';
  } | null;
  refusalReason?: string;
  review?: {
    decision: 'approved' | 'pending' | 'changes_requested' | 'unknown';
    reviewers: { name: string; state: string }[];
    checks: { name: string; state: string; url?: string }[];
    requests: { id: string; author: string; feedback: string }[];
  };
  status: TaskStatus;
  statusReason: StatusReason | null;
  /** Who or what it waits for, as `kind:name`, e.g. `role:developer`. */
  waitingOn?: string | null;
  /** The step where people have the pull request. */
  waitsAt?: string | null;
  /** Development when there is none. */
  workflowId?: string | null;
  outcome: 'changed' | 'no_change' | null;
  supersededBy?: string | null;
  version: number;
};

export type BoardRef = { kind: 'task' | 'goal'; id: string };

export type BoardDependency = { dependent: BoardRef; prerequisite: BoardRef };

export type BoardAssignment = {
  id: string;
  taskId: string;
  role: string;
  herd: string | null;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
};

export type BoardCapy = {
  capyId: string;
  assignmentId: string;
  name: string;
  herd: string | null;
  host: string | null;
  status: string;
  waitingFor: string | null;
  statusChangedAt: string | null;
  acceptedAt: string | null;
  retiredAt: string | null;
};

/** Why nobody works on the open step of a task right now. */
export type Waiting =
  | { kind: 'no_herd' }
  | { kind: 'herds_disabled' }
  | { kind: 'hosts_offline' }
  | { kind: 'free_place' }
  | { kind: 'herd_place'; herd: string }
  | { kind: 'host_offline'; host: string }
  | { kind: 'lost_capy' }
  | { kind: 'starting' }
  | { kind: 'answer' }
  | { kind: 'quota' }
  | { kind: 'retry' }
  | { kind: 'result' }
  | { kind: 'dependency' }
  | { kind: 'repository'; problem: string | null }
  | { kind: 'decision' };

export type StepProblem =
  | 'failed'
  | 'interrupted'
  | 'no_evidence'
  | 'contract'
  | 'loop'
  | 'unknown'
  | 'repeated'
  | 'stuck'
  | 'late'
  | 'time'
  | 'budget';

export type StepAction =
  | 'retry'
  | 'no_change'
  | 'continue'
  | 'answer'
  | 'accept'
  | 'raise'
  | 'decide_tasks';

/** How a goal is to be divided, as a Capy proposes it. */
export type ProposedTask = {
  key: string;
  title: string;
  description: string;
  workflow: string;
  repo?: string | null;
  base_branch?: string | null;
  /** Other proposed tasks, by their keys. */
  depends_on?: string[];
  /** Tasks on the board, by their ids. */
  waits_for?: string[];
  note?: string;
};
export type Proposal = { summary: string; tasks: ProposedTask[] };

/** What a workflow asks a person, and what may be answered. */
export type Question = {
  text: string;
  answer:
    | { type: 'boolean' }
    | { type: 'choice'; options: { id: string; label: string }[] }
    | { type: 'text' }
    | { type: 'number' };
  comment: boolean;
  /** The answers that need a comment: `yes`, `no`, an option or `done`. */
  commentRequired: string[];
};

/** The open workflow step of a task. */
export type TaskWork = {
  taskId: string;
  stepId: string;
  /** The name of the step in the workflow of the task. */
  step: string;
  /** What the step is about, whatever it is called. */
  order: string;
  title: string;
  /** The round of this step. */
  iteration: number;
  /** 0 before the first attempt. */
  attempt: number;
  /** Null when a person does it. */
  role: string | null;
  question?: Question | null;
  capy: string | null;
  readyAt: string;
  startedAt: string | null;
  /** Null while somebody works. */
  waiting: Waiting | null;
  problem: StepProblem | null;
  problemDetail: string | null;
  causes: {
    source: 'human' | 'reviewer' | 'conflict' | 'checks' | 'arbiter' | 'block';
    author: string | null;
    content: string;
  }[];
  actions: StepAction[];
  /** Tasks to decide about, and what does not fit the board now. */
  proposal?: { value: Proposal; problems: string[] };
};

export type BoardData = {
  goals: BoardGoal[];
  tasks: BoardTask[];
  dependencies: BoardDependency[];
  assignments: BoardAssignment[];
  capies: BoardCapy[];
  work: TaskWork[];
  /** How many runs of each workflow go on, and how many may. */
  parallel?: {
    workflow: string;
    title: string;
    running: number;
    limit: number;
  }[];
};

export type BoardEvent = {
  id: string;
  kind: string;
  actor: { kind: string; id?: string };
  from: string | null;
  to: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
  version: number;
};

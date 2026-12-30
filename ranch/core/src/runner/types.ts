/**
 * Runner messages as Core sees them. Structural copies of the
 * board-relevant part of the protocol of the host (which parses with zod).
 */

export type ReportedCapyStatus =
  | 'idle'
  | 'busy'
  | 'waiting-for-human'
  | 'waiting-for-quota'
  | 'waiting-for-retry';

export type ReportedExecutionState =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'interrupted';

export type ReportedCapy = {
  name: string;
  board?: true;
  accepted?: true;
  refusal?: string;
  capyId?: string;
  taskId: string;
  assignmentId: string;
  waitingFor?: 'question' | 'permission';
  pending?: import('../domain').PendingRequest[];
  status: ReportedCapyStatus;
  execution: null | {
    id: string;
    state: ReportedExecutionState;
    error?: string;
    refusalReason?: string;
    /** The final answer of the agent, for its step and telemetry. */
    summary?: string;
    /** Comes with the end of the execution. */
    usage?: import('../domain').ExecutionUsage;
    stopped?: import('../domain').StopReason;
  };
};

export type RunnerReport = {
  herds: Array<{
    name: string;
    boardSlots?: number;
    capies: ReportedCapy[];
  }>;
};

export type DesiredTaskPayload = {
  title: string;
  prompt: string;
  repo?: string;
  revision?: string;
  model?: string;
  dev?: { baseBranch: string; branch: string };
  /** The Capy only looks at `revision`; its token can do no more. */
  access?: 'read';
  /** When the runner ends the execution by itself. */
  limits?: {
    silenceMs: number;
    workMs: number;
    costUsd?: number;
    tokens?: number;
  };
  role: string;
};

export type DesiredCapy = {
  board?: true;
  name: string;
  capyId: string;
  taskId: string;
  assignmentId: string;
  /** null: the Capy keeps its assignment but has no active execution. */
  executionId: string | null;
  task?: DesiredTaskPayload;
  /** The assignment ended: stop, retire and keep the data. */
  status?: 'retired';
};

export type DesiredState = {
  type: 'desired';
  herds: Array<{ name: string; capies: DesiredCapy[] }>;
};

export type TokenRequest = {
  assignmentId: string;
  capyId?: string;
  executionId: string;
};

export type TokenDecision =
  | {
      ok: true;
      role: 'developer' | 'reviewer';
      repo: string;
      /** The token must not be able to change anything. */
      readOnly?: true;
    }
  | { ok: false; reason: string };

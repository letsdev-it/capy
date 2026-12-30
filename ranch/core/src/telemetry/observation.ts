import { createHash } from 'node:crypto';

/**
 * Telemetry of the work on tasks, independent of the tool that
 * stores it: a session is a Task, a trace is an Execution or a single Ranch Foreman
 * operation, and an observation is one step. Steps need no model, so agents,
 * scripts and workflows are measured the same way.
 */

/** Exclusive counters: a token is counted in exactly one of them. */
export type Usage = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
};

export type AttributeValue = string | number | boolean;

/** One finished step. Times are Unix milliseconds. */
export type Observation = {
  /** Unique and stable within its trace. */
  id: string;
  parentId?: string;
  /** An event has no duration, e.g. a change of a status. */
  kind: 'span' | 'generation' | 'event';
  /** The stable name of the operation, for filters and charts. */
  name: string;
  /** What people read in the tree. */
  label?: string;
  /** Detail that the views may hide. */
  debug?: true;
  start: number;
  end: number;
  status?: 'error' | 'interrupted';
  /** Text or JSON. Model calls use chat messages. */
  input?: unknown;
  output?: unknown;
  /** Why the step failed. */
  error?: string;
  attributes?: Record<string, AttributeValue>;
  model?: { provider: string; id: string; variant?: string };
  usage?: Usage;
  costUsd?: number;
  firstTokenAt?: number;
};

/** An observation as a runner reports it. */
export type RunnerObservation = Observation & {
  executionId: string;
  capyId: string;
};

/** What the work can be analysed by; repeated on every span of a trace. */
export type WorkContext = {
  goal_id?: string;
  goal_title?: string;
  task_id: string;
  task_title?: string;
  /** The workflow step: its id, name, round and the number of the attempt. */
  step_id?: string;
  step?: string;
  step_iteration?: number;
  step_attempt?: number;
  assignment_id?: string;
  execution_id?: string;
  capy_id?: string;
  capy_name?: string;
  herd?: string;
  host?: string;
  role?: string;
  repo?: string;
};

/** A complete span, ready to be exported exactly once. */
export type TelemetrySpan = Omit<Observation, 'id' | 'parentId'> & {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  traceName: string;
  /** Who measured it. */
  source: 'capy-core' | 'capy-runner';
  context: WorkContext;
};

const hex = (value: string, length: number) =>
  createHash('sha256').update(value).digest('hex').slice(0, length);

/** The same execution is always the same trace, also after it is resumed. */
export const executionTraceId = (executionId: string) =>
  hex(`capy:execution:${executionId}`, 32);

export const spanIdOf = (traceId: string, observationId: string) =>
  hex(`${traceId}:${observationId}`, 16);

/** The observation every execution trace starts from. */
export const ROOT = 'root';

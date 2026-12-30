import type { Accent } from './theme';

export type Point = { x: number; y: number };
/** Where people put the blocks, by their ids. */
export type Layout = Record<string, Point>;

/** The shapes of `GET /workflows` and `GET /board/tasks/:id/workflow`. */

/** How a block says it looks. */
export type Look = {
  icon: string;
  color: Accent;
  /** Drawn as a Capy in the pose of its state where there is one. */
  capy?: true;
};

export type WorkflowView = {
  id: string;
  version: number;
  title: string;
  start: string;
  /** It divides goals; without a kind it does a task. */
  kind?: 'planning';
  /** Whether a task with it needs a repository. */
  usesRepository: boolean;
  blocks: {
    id: string;
    type: string;
    typeTitle: string;
    look?: Look;
    /** How the task ends here; null for blocks where it goes on. */
    ends: 'done' | 'failed' | 'canceled' | null;
    title: string;
    settings: { label: string; value: string }[];
    /** Its type is not installed, so little is known about it. */
    missing?: true;
  }[];
  /** Rules that apply at any step, the most important first. */
  triggers: { id: string; title: string; to: string }[];
  ways: {
    from: string;
    output: string;
    label: string;
    to: string;
  }[];
  /** Null when the drawing arranges itself. */
  layout?: Layout | null;
  // Only in the list of workflows:
  folder?: string | null;
  /** Tasks that go on with it also when it is deleted. */
  openTasks?: number;
  canDelete?: boolean;
};

export type WorkflowFolder = {
  id: string;
  name: string;
  /** The folder it is in; null at the top. */
  parent: string | null;
};

/** `GET /workflows`. */
export type WorkflowList = {
  workflows: WorkflowView[];
  drafts?: {
    id: string;
    title: string;
    /** The version it changes; null for a new workflow. */
    base: number | null;
    revision?: number;
    folder?: string | null;
    updatedBy: string;
    updatedAt: string;
  }[];
  folders?: WorkflowFolder[];
  /** Taken off the list; they can be restored. */
  deleted?: { id: string; title: string; version: number }[];
};

/** `GET /workflows/:id/versions`, the newest first. */
export type WorkflowVersion = {
  version: number;
  /** New runs start with it. */
  current: boolean;
  /** Null when it came with Capy. */
  publishedBy: string | null;
  /** Null when nobody has used it yet. */
  createdAt: string | null;
  openRuns: number;
  canClone: boolean;
  /** Why it cannot be the current one. */
  problems: { block?: string; at?: string; message: string }[];
  /** Null when it cannot be drawn any more. */
  view: WorkflowView | null;
};

export type TaskWorkflow = {
  workflow: WorkflowView;
  /** All runs, oldest first. */
  runs: {
    number: number;
    state: string;
    version: number;
    pullRequest: { number: number; url: string } | null;
  }[];
  /** What a restart would do; null when there is nothing to restart. */
  restart: {
    workflow: { title: string; version: number };
    interrupts: boolean;
    closes: number | null;
  } | null;
  /** Null before the first step. */
  run: { id: string; number: number; state: string } | null;
  /** The block the task is at; null before the start. */
  current: string | null;
  /** That block has its order but no Capy at work yet. */
  waiting: boolean;
  /** How many times the run has used each block and trigger, if at all. */
  visits: Record<string, number>;
  /** The way of the run, to be played again; `at` is an ISO time. */
  moves: {
    block: string;
    at: string;
    stepId: string | null;
    /** Only on Capy blocks: when the work began, null while it waits. */
    workedFrom?: string | null;
    /** Why a condition led where it did. */
    choice?: {
      way: string;
      checks: {
        text: string;
        holds: boolean;
        values: { name: string; value: unknown }[];
      }[];
    };
  }[];
  steps: {
    id: string;
    block: string;
    worker: string;
    iteration: number;
    state: string;
    /** What the Capy answered, for people to read. */
    answer: string | null;
    /** What the block gave to later ones, by name. */
    variables?: Record<string, unknown> | null;
    /** What its attempts used; the cost is null when no price is known. */
    usage?: { costUsd: number | null; tokens: number } | null;
    capy: { name: string; status: string } | null;
  }[];
};

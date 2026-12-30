import { randomUUID } from 'node:crypto';
import type { Journal } from './journal.ts';
import { Redactor } from './redact.ts';

/**
 * Telemetry of executions. The runner measures, the centrala adds
 * the identity of the work and exports. Observations carry the whole content of
 * a step: prompts, answers, tool input and output, errors. Secrets are
 * hidden here, before anything reaches the journal.
 *
 * Nothing here may affect the work: every public method swallows its errors.
 */

export type Usage = { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number };

/** One finished step. Times are Unix milliseconds. Not tied to LLMs or to a tool. */
export type Observation = {
  /** Unique within the execution and stable, so that a repeated delivery is recognised. */
  id: string;
  parentId?: string;
  kind: 'span' | 'generation';
  /** The stable name of the operation, for filters and charts. */
  name: string;
  /** What people read in the tree, e.g. the command a tool ran. */
  label?: string;
  start: number;
  end: number;
  status?: 'error' | 'interrupted';
  /** Text or JSON. Model calls use chat messages. */
  input?: unknown;
  output?: unknown;
  /** Why the step failed. */
  error?: string;
  attributes?: Record<string, string | number | boolean>;
  model?: { provider: string; id: string; variant?: string };
  /** Exclusive buckets. Left out when the provider reported nothing. */
  usage?: Usage;
  /** Left out when the tool does not know the price: missing is not zero. */
  costUsd?: number;
  firstTokenAt?: number;
};

export type RunnerObservation = Observation & { executionId: string; capyId: string };

type OpenObservation = Omit<RunnerObservation, 'end'>;
type Attributes = Observation['attributes'];
/** What a step was given and, from its result, what is worth showing. */
type Details<T> = { input?: unknown; output?: (result: T) => unknown; attributes?: Attributes };

export type TelemetryMessage = { type: 'telemetry'; batchId: string; observations: RunnerObservation[] };

const BATCH = 200;
const SUSPENDED = 'suspended';
/** As much as the centrala takes; Capies are told to stay well below it. */
const MAX_SUMMARY = 40_000;
const MAX_LABEL = 80;

export class ExecutionTelemetry {
  private readonly journal: Journal;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;
  private readonly runs = new Map<string, string>();
  /** The last answer of the agent, shown as the output of its run. */
  private readonly answers = new Map<string, { capyId: string; text: string }>();
  /** How the last finished execution of a Capy ended, in the words of the agent. */
  private readonly summaries = new Map<string, { executionId: string; text: string }>();
  private readonly redactor: Redactor;
  private enabled = true;
  private failing = false;
  /** Called after something was recorded. */
  onRecord: () => void = () => {};

  constructor(options: { journal: Journal; log: (msg: string) => void; now?: () => number; redactor?: Redactor }) {
    this.redactor = options.redactor ?? new Redactor();
    this.journal = options.journal;
    this.log = options.log;
    this.now = options.now ?? Date.now;
  }

  /** The centrala says whether it exports; without that nothing is kept. */
  setEnabled(enabled: boolean) {
    if (!enabled) this.safely(() => this.journal.clearTelemetry());
    this.enabled = enabled;
  }

  record(executionId: string, capyId: string, observation: Observation) {
    // The workflow goes on with the answer, also when nothing is measured.
    const answer = (observation.output as { content?: unknown } | undefined)?.content;
    if (observation.kind === 'generation' && !observation.attributes?.subagent && typeof answer === 'string' && answer) {
      this.answers.set(executionId, { capyId, text: answer });
    }
    this.safely(() => {
      const parentId = observation.parentId ?? this.runOf(executionId);
      this.add({
        ...observation,
        ...(parentId && parentId !== observation.id ? { parentId } : {}),
        executionId,
        capyId,
      });
      this.onRecord();
    });
  }

  /** Measures one step around the agent, e.g. preparing the sandbox. */
  async step<T>(executionId: string, capyId: string, name: string, work: () => Promise<T>, details: Details<T> = {}): Promise<T> {
    const start = this.now();
    const done = (error?: unknown, output?: unknown) =>
      this.record(executionId, capyId, {
        id: `${name}:${randomUUID()}`,
        kind: 'span',
        name,
        start,
        end: this.now(),
        ...(error === undefined ? {} : { status: 'error' as const, error: messageOf(error) }),
        input: details.input,
        output,
        attributes: { ...details.attributes, ...(error === undefined ? {} : { error_type: errorType(error) }) },
      });
    try {
      const result = await work();
      done(undefined, details.output?.(result));
      return result;
    } catch (error) {
      done(error ?? 'unknown');
      throw error;
    }
  }

  /** The agent starts or resumes work; one execution may have several runs. */
  startRun(executionId: string, capyId: string, attributes: Attributes, input?: unknown) {
    this.safely(() => {
      this.close(executionId, SUSPENDED, this.now());
      const id = `run:${randomUUID()}`;
      this.journal.openTelemetry({ id, executionId, capyId, kind: 'span', name: 'agent.run', start: this.now(), attributes, input: this.redactor.content(input) });
      this.runs.set(executionId, id);
    });
  }

  endRun(executionId: string, outcome: 'succeeded' | 'failed' | 'interrupted', error?: string) {
    const answer = this.answers.get(executionId);
    this.answers.delete(executionId);
    if (answer) {
      this.summaries.set(answer.capyId, { executionId, text: this.redactor.text(answer.text).slice(0, MAX_SUMMARY) });
    }
    this.safely(() => {
      const status = outcome === 'failed' ? 'error' : outcome === 'interrupted' ? 'interrupted' : undefined;
      const now = this.now();
      this.close(executionId, SUSPENDED, now);
      const run = this.runOf(executionId);
      if (run) this.close(executionId, run, now, status, { outcome }, { output: answer?.text, error });
    });
  }

  /** The final answer of the agent, reported with the result of the execution. */
  summary(capyId: string, executionId: string): string | undefined {
    const summary = this.summaries.get(capyId);
    return summary?.executionId === executionId ? summary.text : undefined;
  }

  /** Remembers that the runner is alive; a crash is later dated by it. */
  touch() {
    this.safely(() => this.journal.touchTelemetry(this.now()));
  }

  /**
   * After a restart: runs cut short end when the runner was last seen, and the
   * execution counts as suspended until it resumes in the same trace.
   */
  recover() {
    this.safely(() => {
      const seen = this.journal.telemetrySeen();
      for (const open of this.journal.openTelemetries()) {
        if (open.id === SUSPENDED) continue;
        const end = Math.max(open.start, seen ?? open.start);
        this.close(open.executionId, open.id, end, 'interrupted', { outcome: 'runner_stopped' });
        this.journal.openTelemetry({
          id: SUSPENDED, executionId: open.executionId, capyId: open.capyId,
          kind: 'span', name: 'wait.runner', start: end,
        });
      }
    });
  }

  private close(executionId: string, id: string, end: number, status?: Observation['status'], attributes?: Attributes, result?: Pick<Observation, 'output' | 'error'>) {
    const open = this.journal.closeTelemetry(executionId, id);
    if (!open) return;
    // An execution can be suspended more than once.
    const label = open.name === 'agent.run'
      ? ['Agent run', open.attributes?.resumed && 'resumed', status && (status === 'error' ? 'failed' : status)].filter(Boolean).join(' · ')
      : open.label;
    const finalId = id === SUSPENDED ? `${SUSPENDED}:${open.start}` : id;
    this.add({
      ...open,
      ...result,
      ...(label ? { label } : {}),
      id: finalId,
      end: Math.max(open.start, end),
      ...(status ? { status } : {}),
      attributes: { ...open.attributes, ...attributes },
    });
    this.onRecord();
    return open;
  }

  /** The only way into the outbox. */
  private add(observation: RunnerObservation) {
    const { input, output, error, name, label, ...rest } = observation;
    this.journal.addTelemetry({
      ...rest,
      name: this.redactor.text(name).slice(0, 200),
      // Redacted before it is cut: half of a secret would not be recognised.
      ...(label ? { label: shorten(this.redactor.text(label)) } : {}),
      ...(input === undefined ? {} : { input: this.redactor.content(input) }),
      ...(output === undefined ? {} : { output: this.redactor.content(output) }),
      ...(error === undefined ? {} : { error: this.redactor.text(error).slice(0, 5000) }),
    });
  }

  private runOf(executionId: string) {
    const known = this.runs.get(executionId);
    if (known) return known;
    return this.journal.openTelemetries().find(o => o.executionId === executionId && o.id.startsWith('run:'))?.id;
  }

  private safely(action: () => void) {
    if (!this.enabled) return;
    try {
      action();
      this.failing = false;
    } catch (error) {
      // One line per outage, not one per observation.
      if (!this.failing) this.log(`telemetry not recorded: ${errorType(error)}`);
      this.failing = true;
    }
  }
}

/**
 * Hands recorded observations to the centrala, one batch at a time. They leave
 * the journal only after the centrala confirmed that it stored them.
 */
export class TelemetryShipper {
  private readonly journal: Journal;
  private readonly send: (message: TelemetryMessage) => void;
  private readonly ackTimeoutMs: number;
  private ready = false;
  private inFlight?: { batchId: string; last: number; timer: NodeJS.Timeout };

  constructor(options: { journal: Journal; send: (message: TelemetryMessage) => void; ackTimeoutMs?: number }) {
    this.journal = options.journal;
    this.send = options.send;
    this.ackTimeoutMs = options.ackTimeoutMs ?? 30_000;
  }

  /** The centrala accepts telemetry on this connection. */
  connected() {
    this.disconnected();
    this.ready = true;
    this.ship();
  }

  disconnected() {
    this.ready = false;
    clearTimeout(this.inFlight?.timer);
    this.inFlight = undefined;
  }

  ship() {
    if (!this.ready || this.inFlight) return;
    try {
      const { last, observations } = this.journal.telemetryBatch(BATCH);
      if (!observations.length) return;
      const batchId = randomUUID();
      const timer = setTimeout(() => {
        this.inFlight = undefined;
        this.ship();
      }, this.ackTimeoutMs);
      timer.unref();
      this.inFlight = { batchId, last, timer };
      this.send({ type: 'telemetry', batchId, observations });
    } catch {
      // The journal still holds the batch; the next record tries again.
    }
  }

  acknowledged(batchId: string) {
    if (this.inFlight?.batchId !== batchId) return;
    clearTimeout(this.inFlight.timer);
    const { last } = this.inFlight;
    this.inFlight = undefined;
    try {
      this.journal.removeTelemetry(last);
    } catch {
      return; // sent again later; the centrala recognises repeated observations
    }
    this.ship();
  }
}

const shorten = (text: string) => (text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The class of an error, for grouping. */
export const errorType = (error: unknown) => (error instanceof Error ? error.name : 'Error').slice(0, 100);

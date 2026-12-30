import type { Knex } from 'knex';
import type { Logger } from '@letsdev-it/capy-core';
import { listEscalations, readBoard } from '../store/read';
import {
  markExported,
  pruneSpans,
  type QueuedSpan,
  queuedSpans,
  queueSpans,
} from '../store/telemetryOutbox';
import {
  Commit,
  commitSpans,
  contextOf,
  executionSpan,
  operationSpans,
} from './boardSpans';
import {
  Observation,
  ROOT,
  RunnerObservation,
  TelemetrySpan,
} from './observation';
import { redact, redactContent } from './redact';

/** Sends spans to where they are analysed. Resolves once they were accepted. */
export type SpanSink = {
  /** Throws `SpansRejectedError` when repeating the same spans is pointless. */
  export(spans: TelemetrySpan[]): Promise<void>;
};

export class SpansRejectedError extends Error {
  name = 'SpansRejectedError';
}

const BATCH = 50;
const MAX_BATCHES = 100;
/** Characters of one request to the sink. */
const MAX_REQUEST = 2_000_000;
const MAX_WAITING = 20_000;
const KEEP_IDS_MS = 30 * 24 * 3600_000;
const PRUNE_EVERY_MS = 3600_000;
const MAX_BACKOFF_MS = 60_000;

const shortText = (value: string) => redact(value).slice(0, 500);
const shortValues = <T extends object>(values: T): T =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      typeof value === 'string' ? shortText(value) : value,
    ]),
  ) as T;

/** Every span passes here on its way to the queue. */
function clean(span: TelemetrySpan): TelemetrySpan {
  const { input, output, error, label, ...rest } = span;
  return {
    ...rest,
    name: shortText(span.name),
    ...(label ? { label: shortText(label) } : {}),
    traceName: shortText(span.traceName),
    attributes: shortValues(span.attributes ?? {}),
    context: shortValues(span.context),
    ...(input === undefined ? {} : { input: redactContent(input) }),
    ...(output === undefined ? {} : { output: redactContent(output) }),
    ...(error === undefined ? {} : { error: redact(error).slice(0, 5000) }),
  };
}

/** As many spans as fit in one request, at least one. */
function firstOf(batch: QueuedSpan[]): QueuedSpan[] {
  let size = 0;
  return batch.filter(({ span }, i) => {
    size += JSON.stringify(span).length;
    return size <= MAX_REQUEST || i === 0;
  });
}

/** Database errors quote the statement with its values; their code is enough. */
const describe = (error: unknown) => {
  const { name, code } = (error ?? {}) as { name?: string; code?: unknown };
  return [name ?? 'Error', code].filter(Boolean).join(' ');
};

/**
 * Collects the telemetry of the board and of the runners and exports it.
 * Core stays the source of truth: nothing reads the state of the work from
 * here. Failures are logged and never reach the caller, and the export runs
 * apart from the work.
 */
export class Telemetry {
  private pending: Promise<void> = Promise.resolve();
  private draining?: Promise<void>;
  private failures = 0;
  private retryAt = 0;
  private prunedAt = 0;
  private stopped = false;
  private readonly failedChecks = new Set<string>();

  constructor(
    private readonly options: {
      knex: Knex;
      logger: Logger;
      sink?: SpanSink;
      now?: () => number;
    },
  ) {}

  get enabled() {
    return this.options.sink !== undefined;
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  /** Records a written command. Returns at once; the queue is written later. */
  committed(commit: Commit): void {
    this.background(async () => {
      const spans = commitSpans(commit);
      const questions = await Promise.all(
        spans.map(s => (s.name === 'execution' ? this.questions(s) : [])),
      );
      return [...spans, ...questions.flat()];
    });
  }

  /**
   * Records an integration that failed for a task. Polling repeats the call,
   * so only the first failure in a row makes a trace.
   */
  integration(taskId: string, name: string, steps: Observation[]): void {
    const key = `${taskId}:${name}`;
    const failed = steps.some(s => s.status === 'error');
    if (!failed) {
      this.failedChecks.delete(key);
      return;
    }
    if (this.failedChecks.has(key)) return;
    this.failedChecks.add(key);
    this.background(async () => {
      const context = contextOf(await readBoard(this.options.knex), { taskId });
      if (!context) return [];
      return operationSpans(
        {
          name,
          label: '⚠️ Git provider unavailable',
          start: Math.min(...steps.map(s => s.start)),
          end: Math.max(...steps.map(s => s.end)),
          status: 'error',
          input: steps[0].input,
          error: steps.find(s => s.error)?.error,
          attributes: { actor: 'foreman' },
        },
        steps,
        context,
      );
    });
  }

  /**
   * Marks a finished execution with how often it needed a human. A question
   * that got no answer, e.g. because the runner died, is known only to Core.
   * If the runner did measure the wait, its span came first and is kept.
   */
  private async questions(root: TelemetrySpan): Promise<TelemetrySpan[]> {
    const executionId = root.context.execution_id!;
    const asked = await listEscalations(this.options.knex, { executionId });
    if (!asked.length) return [];
    root.label = `${root.label} · 🙋 ${asked.length}`;
    root.attributes = { ...root.attributes, human_requests: asked.length };
    return asked
      .filter(e => !e.answer)
      .map(e => {
        const waitingFor =
          e.request.kind === 'permission' ? 'permission' : 'question';
        const start = Date.parse(e.createdAt);
        const closedAt = Date.parse(e.events.at(-1)?.at ?? '') || root.end;
        return executionSpan(
          {
            id: `wait:${e.request.id}`,
            kind: 'span',
            name: 'wait.human',
            label: `Wait for human · ${waitingFor} · unanswered`,
            start,
            end: Math.max(start, closedAt),
            status: 'interrupted',
            input: e.request,
            attributes: { waiting_for: waitingFor, resolution: 'unanswered' },
          },
          executionId,
          root.context,
          'capy-core',
        );
      });
  }

  /** Records what Core did for a running execution, in its trace. */
  duringExecution(executionId: string, observation: Observation): void {
    this.background(async () => {
      const context = contextOf(await readBoard(this.options.knex), {
        executionId,
      });
      return context
        ? [executionSpan(observation, executionId, context, 'capy-core')]
        : [];
    });
  }

  /**
   * Queues what a runner measured. Resolves when it is stored, so the runner
   * may forget it; rejects when it should send it again. Only executions of
   * that host are accepted, and everything that identifies the work comes from
   * the board.
   */
  async ingest(
    host: string,
    observations: RunnerObservation[],
  ): Promise<{ accepted: number; refused: number }> {
    if (!this.enabled) return { accepted: 0, refused: observations.length };
    const board = await readBoard(this.options.knex);
    const spans: TelemetrySpan[] = [];
    for (const { executionId, capyId, ...observation } of observations) {
      const context = contextOf(board, { executionId });
      if (
        !context?.execution_id ||
        context.host !== host ||
        context.capy_id !== capyId ||
        // The execution itself is measured by Core.
        observation.id === ROOT
      ) {
        continue;
      }
      spans.push(
        clean(executionSpan(observation, executionId, context, 'capy-runner')),
      );
    }
    if (spans.length) await queueSpans(this.options.knex, spans);
    return {
      accepted: spans.length,
      refused: observations.length - spans.length,
    };
  }

  /** Exports what waits; after a failure it backs off up to a minute. */
  drain(): Promise<void> {
    if (!this.enabled || this.stopped || this.now() < this.retryAt) {
      return Promise.resolve();
    }
    return (this.draining ??= this.exportQueue().finally(() => {
      this.draining = undefined;
    }));
  }

  /** Resolves when everything recorded so far is in the queue. */
  settled(): Promise<void> {
    return this.pending;
  }

  /**
   * Lets a running export finish: one cut off in the middle might have been
   * accepted already and would be sent again after the restart.
   */
  async stop(graceMs = 5000): Promise<void> {
    this.stopped = true;
    let timer: NodeJS.Timeout | undefined;
    const grace = new Promise<void>(resolve => {
      timer = setTimeout(resolve, graceMs);
    });
    await Promise.race([Promise.all([this.pending, this.draining]), grace]);
    clearTimeout(timer);
  }

  private async exportQueue() {
    const { knex, logger, sink } = this.options;
    try {
      for (let i = 0; i < MAX_BATCHES && !this.stopped; i++) {
        const batch = firstOf(await queuedSpans(knex, BATCH));
        if (!batch.length) break;
        try {
          await sink!.export(batch.map(q => q.span));
        } catch (error) {
          if (!(error instanceof SpansRejectedError)) throw error;
          await this.exportOneByOne(batch);
          continue;
        }
        await markExported(
          knex,
          batch.map(q => q.id),
        );
      }
      if (this.failures) logger.info('Telemetry export works again');
      this.failures = 0;
    } catch (error) {
      this.failures++;
      const delay = Math.min(5000 * 2 ** (this.failures - 1), MAX_BACKOFF_MS);
      this.retryAt = this.now() + delay;
      if (this.failures === 1) {
        logger.warn(
          `Telemetry export failed, spans wait in the queue: ${describe(
            error,
          )}`,
        );
      }
    }
    await this.prune();
  }

  /** A batch was refused: a single bad span must not block the others. */
  private async exportOneByOne(batch: { id: number; span: TelemetrySpan }[]) {
    const { knex, logger, sink } = this.options;
    for (const { id, span } of batch) {
      try {
        await sink!.export([span]);
      } catch (error) {
        if (!(error instanceof SpansRejectedError)) throw error;
        logger.warn(
          `Telemetry span ${span.traceId}:${span.spanId} was refused and is dropped`,
        );
      }
      await markExported(knex, [id]);
    }
  }

  private async prune() {
    if (this.now() - this.prunedAt < PRUNE_EVERY_MS) return;
    this.prunedAt = this.now();
    try {
      const dropped = await pruneSpans(this.options.knex, {
        exportedBefore: new Date(this.now() - KEEP_IDS_MS),
        maxWaiting: MAX_WAITING,
      });
      if (dropped) {
        this.options.logger.warn(
          `Telemetry queue is full: ${dropped} oldest spans dropped`,
        );
      }
    } catch (error) {
      this.options.logger.warn(
        `Telemetry queue not pruned: ${describe(error)}`,
      );
    }
  }

  private background(spans: () => TelemetrySpan[] | Promise<TelemetrySpan[]>) {
    if (!this.enabled) return;
    this.pending = this.pending
      .then(async () => {
        const found = await spans();
        if (found.length) await queueSpans(this.options.knex, found.map(clean));
      })
      .catch(error => {
        this.options.logger.warn(`Telemetry not recorded: ${describe(error)}`);
      });
  }
}

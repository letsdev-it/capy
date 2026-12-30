import type { LoggerService } from '@backstage/backend-plugin-api';
import type { Config } from '@backstage/config';
import {
  SpansRejectedError,
  type SpanSink,
  type TelemetrySpan,
} from '@letsdev-it/capy-ranch-core';
import {
  type Attributes,
  type HrTime,
  SpanKind,
  SpanStatusCode,
  TraceFlags,
} from '@opentelemetry/api';
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';

const hrTime = (ms: number): HrTime => {
  const seconds = Math.floor(ms / 1000);
  return [seconds, Math.round((ms - seconds * 1000) * 1e6)];
};

const prefixed = (prefix: string, values: object): Attributes =>
  Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [`${prefix}.${key}`, value]),
  );

/** What the tree shows for steps that are always the same. */
const LABELS: Record<string, string> = {
  'sandbox.prepare': 'Prepare sandbox',
  'session.create': 'Create session',
  'github.token': 'Get GitHub token',
  'agent.run': 'Agent run',
  'wait.runner': 'Wait for runner',
  'wait.retry': 'Wait for retry',
  'llm.step': 'Generation',
  'llm.title': 'Session title',
  'llm.compaction': 'Compact conversation',
  'llm.auxiliary': 'Other model usage',
  'git.check_pull_request': 'Check pull request',
  'git.read_reviews': 'Read reviews',
  'git.read_approval': 'Read approval',
  'git.read_review_request': 'Read requested changes',
  'git.read_developer_response': 'Read developer response',
};

/**
 * A session of Langfuse has no name, only an id of up to 200 ASCII characters,
 * so the title of the task is part of it. The title of a task never changes.
 */
export function sessionId({
  task_id: id,
  task_title: title = '',
}: TelemetrySpan['context']): string {
  const ascii = title
    .normalize('NFD')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim();
  return ascii ? `${ascii} (${id})` : id;
}

const content = (key: string, value: unknown): Attributes =>
  value === undefined || value === null
    ? {}
    : { [key]: typeof value === 'string' ? value : JSON.stringify(value) };

/**
 * The attributes Langfuse 4 reads. It analyses single observations, so the
 * session, the trace name and the context are repeated on every span.
 */
export function langfuseAttributes(
  span: TelemetrySpan,
  environment: string,
): Attributes {
  const { context, model, usage } = span;
  const tags = [
    ...(context.role ? [`role:${context.role}`] : []),
    ...(context.herd ? [`herd:${context.herd}`] : []),
    ...(context.repo ? [`repo:${context.repo}`] : []),
  ];
  const level = { error: 'ERROR', interrupted: 'WARNING' } as const;
  return {
    'langfuse.session.id': sessionId(context),
    'langfuse.trace.name': span.traceName,
    'langfuse.environment': environment,
    ...(tags.length ? { 'langfuse.trace.tags': tags } : {}),
    ...prefixed('langfuse.trace.metadata', context),
    'langfuse.observation.type': span.kind,
    ...(span.status
      ? {
          'langfuse.observation.level': level[span.status],
          'langfuse.observation.status_message': span.error ?? span.status,
        }
      : {}),
    ...(span.debug && !span.status
      ? { 'langfuse.observation.level': 'DEBUG' }
      : {}),
    ...content('langfuse.observation.input', span.input),
    ...content('langfuse.observation.output', span.output),
    ...prefixed('langfuse.observation.metadata', {
      operation: span.name,
      source: span.source,
      ...span.attributes,
      ...(model
        ? { provider: model.provider, model_variant: model.variant }
        : {}),
    }),
    ...(model
      ? {
          'langfuse.observation.model.name': model.id,
          'gen_ai.provider.name': model.provider,
        }
      : {}),
    // Exclusive buckets, as Langfuse requires; it adds them up itself.
    ...(usage
      ? {
          'langfuse.observation.usage_details': JSON.stringify({
            input: usage.input,
            cache_read_input_tokens: usage.cacheRead,
            cache_creation_input_tokens: usage.cacheWrite,
            output: usage.output,
            output_reasoning_tokens: usage.reasoning,
          }),
        }
      : {}),
    ...(span.costUsd === undefined
      ? {}
      : {
          'langfuse.observation.cost_details': JSON.stringify({
            total: span.costUsd,
          }),
        }),
    ...(span.firstTokenAt === undefined
      ? {}
      : {
          'langfuse.observation.completion_start_time': JSON.stringify(
            new Date(span.firstTokenAt).toISOString(),
          ),
        }),
  };
}

const resource = resourceFromAttributes({ 'service.name': 'capy' });

/**
 * The SDK measures spans while they run in this process. These were measured
 * elsewhere and carry their own ids and times, so they are put together here.
 */
function readableSpan(span: TelemetrySpan, environment: string): ReadableSpan {
  const contextOf = (spanId: string) => ({
    traceId: span.traceId,
    spanId,
    traceFlags: TraceFlags.SAMPLED,
  });
  return {
    name: span.label ?? LABELS[span.name] ?? span.name,
    kind: SpanKind.INTERNAL,
    spanContext: () => contextOf(span.spanId),
    ...(span.parentSpanId
      ? { parentSpanContext: contextOf(span.parentSpanId) }
      : {}),
    startTime: hrTime(span.start),
    endTime: hrTime(span.end),
    duration: hrTime(span.end - span.start),
    status: {
      code:
        span.status === 'error' ? SpanStatusCode.ERROR : SpanStatusCode.UNSET,
    },
    attributes: langfuseAttributes(span, environment),
    links: [],
    events: [],
    ended: true,
    resource,
    instrumentationScope: { name: span.source },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** Refusals that repeating the same request cannot change. */
const REJECTED = new Set([400, 413, 422]);

class LangfuseError extends Error {
  name = 'LangfuseError';
  constructor(readonly code: number) {
    super(`Langfuse answered ${code}`);
  }
}

/**
 * Exports spans to Langfuse over OTLP/HTTP. One call is one request: the
 * exporter of the SDK would repeat it by itself, and Langfuse 4 shows a span
 * received twice as two. The queue in Core decides when to try again.
 */
export class LangfuseSink implements SpanSink {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly stopping = new AbortController();

  constructor(
    private readonly options: {
      baseUrl: string;
      publicKey: string;
      secretKey: string;
      environment: string;
      timeoutMs?: number;
    },
  ) {
    const credentials = `${options.publicKey}:${options.secretKey}`;
    this.url = `${options.baseUrl.replace(
      /\/+$/,
      '',
    )}/api/public/otel/v1/traces`;
    this.headers = {
      Authorization: `Basic ${Buffer.from(credentials).toString('base64')}`,
      'Content-Type': 'application/json',
      'x-langfuse-ingestion-version': '4',
    };
  }

  async export(spans: TelemetrySpan[]): Promise<void> {
    const { environment, timeoutMs = 30_000 } = this.options;
    const response = await fetch(this.url, {
      method: 'POST',
      headers: this.headers,
      body: JsonTraceSerializer.serializeRequest(
        spans.map(s => readableSpan(s, environment)),
      ) as BodyInit,
      // Never pass the credentials on to another address.
      redirect: 'error',
      // Long on purpose: a request that timed out may have been accepted.
      signal: AbortSignal.any([
        AbortSignal.timeout(timeoutMs),
        this.stopping.signal,
      ]),
    });
    await response.arrayBuffer();
    if (REJECTED.has(response.status)) {
      throw new SpansRejectedError('Langfuse refused the spans');
    }
    if (!response.ok) throw new LangfuseError(response.status);
  }

  /** Spans that were not accepted stay in the queue for the next start. */
  shutdown(): void {
    this.stopping.abort();
  }
}

/** Telemetry is optional: a wrong setting is reported and switches it off. */
export function readLangfuseSink(
  config: Config,
  logger: Pick<LoggerService, 'info' | 'warn'>,
): LangfuseSink | undefined {
  try {
    const langfuse = config.getOptionalConfig('capy.telemetry.langfuse');
    if (!langfuse || langfuse.getOptionalBoolean('enabled') === false) {
      return undefined;
    }
    const baseUrl = new URL(langfuse.getString('baseUrl')).toString();
    const environment = langfuse.getOptionalString('environment') ?? 'default';
    const sink = new LangfuseSink({
      baseUrl,
      publicKey: langfuse.getString('publicKey'),
      secretKey: langfuse.getString('secretKey'),
      environment,
    });
    logger.info(
      `Telemetry is exported to Langfuse, environment ${environment}`,
    );
    return sink;
  } catch (error) {
    logger.warn(
      `Telemetry is off, capy.telemetry.langfuse is not valid: ${error}`,
    );
    return undefined;
  }
}

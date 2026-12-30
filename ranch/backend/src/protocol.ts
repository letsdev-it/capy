import { z } from 'zod/v3';

/**
 * Runner ⇄ centrala protocol over one WebSocket per host.
 * The runner reports the actual state, the centrala answers with the full
 * desired state. Both are complete snapshots, so a lost message is harmless.
 */

export const CAPY_STATUSES = [
  'idle',
  'busy',
  'waiting-for-human',
  'waiting-for-quota',
  'waiting-for-retry',
] as const;

export const EXECUTION_STATES = [
  'running',
  'succeeded',
  'failed',
  'interrupted',
] as const;

const id = z.string().min(1).max(200);

// Session preview and replies. The centrala asks, the runner answers
// over the same WebSocket. Pending requests also accompany waiting heartbeats.

const text = (max: number) => z.string().max(max);

/** A form field as the agent defined it (OpenCode 2.5.1 shape, a subset of JSON Schema). */
const formOption = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().optional(),
});
const fieldBase = {
  key: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  required: z.boolean().optional(),
};
export const formFieldSchema = z.discriminatedUnion('type', [
  z.object({
    ...fieldBase,
    type: z.literal('string'),
    options: z.array(formOption).optional(),
    /** Own text allowed besides the options. */
    custom: z.boolean().optional(),
    placeholder: z.string().optional(),
    default: z.string().optional(),
  }),
  z.object({
    ...fieldBase,
    type: z.literal('multiselect'),
    options: z.array(formOption),
    custom: z.boolean().optional(),
    minItems: z.number().optional(),
    maxItems: z.number().optional(),
    default: z.array(z.string()).optional(),
  }),
  z.object({
    ...fieldBase,
    type: z.literal('boolean'),
    default: z.boolean().optional(),
  }),
  z.object({
    ...fieldBase,
    type: z.enum(['number', 'integer']),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    default: z.number().optional(),
  }),
  z.object({ ...fieldBase, type: z.literal('external'), url: z.string() }),
]);
export type FormField = z.infer<typeof formFieldSchema>;

export const pendingRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('permission'),
    id: z.string(),
    action: z.string(),
    resources: z.array(z.string()),
    /** The tool call in the history that waits for this permission. */
    toolCallId: z.string().optional(),
    message: z.string().optional(),
  }),
  z.object({
    kind: z.literal('form'),
    id: z.string(),
    title: z.string(),
    fields: z.array(formFieldSchema),
  }),
]);
export type PendingRequest = z.infer<typeof pendingRequestSchema>;

const amount = z.number().finite().nonnegative();

export const heartbeatSchema = z.object({
  type: z.literal('heartbeat'),
  herds: z.array(
    z.object({
      name: id,
      boardSlots: z.number().int().nonnegative().max(1000).optional(),
      capies: z.array(
        z.object({
          name: id,
          board: z.literal(true),
          accepted: z.literal(true).optional(),
          refusal: z.string().trim().min(1).max(2000).optional(),
          capyId: id,
          taskId: id,
          assignmentId: id,
          status: z.enum(CAPY_STATUSES),
          waitingFor: z.enum(['question', 'permission']).optional(),
          pending: z.array(pendingRequestSchema).optional(),
          execution: z
            .object({
              id,
              state: z.enum(EXECUTION_STATES),
              error: z.string().max(2000).optional(),
              refusalReason: z.string().trim().min(1).max(2000).optional(),
              summary: text(40_000).optional(),
              usage: z
                .object({
                  tokens: z.object({
                    input: amount,
                    output: amount,
                    reasoning: amount,
                    cacheRead: amount,
                    cacheWrite: amount,
                  }),
                  costUsd: amount.optional(),
                  workedMs: amount,
                })
                .optional(),
              stopped: z.enum(['stuck', 'time', 'budget']).optional(),
            })
            .nullable(),
        }),
      ),
    }),
  ),
});
export type Heartbeat = z.infer<typeof heartbeatSchema>;

// Telemetry. The runner sends finished observations in batches and keeps
// them until the batch is acknowledged. It starts after `telemetry.config`.

const milliseconds = z.number().finite().nonnegative().max(8.64e15);
const count = z.number().finite().nonnegative();
export const observationSchema = z.object({
  id,
  parentId: id.optional(),
  executionId: id,
  capyId: id,
  kind: z.enum(['span', 'generation']),
  name: z.string().min(1).max(200),
  label: text(200).optional(),
  start: milliseconds,
  end: milliseconds,
  status: z.enum(['error', 'interrupted']).optional(),
  input: z.unknown(),
  output: z.unknown(),
  error: text(6000).optional(),
  attributes: z
    .record(
      z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
      z.union([text(1000), z.number().finite(), z.boolean()]),
    )
    .refine(a => Object.keys(a).length <= 50, 'too many attributes')
    .optional(),
  model: z.object({ provider: id, id, variant: id.optional() }).optional(),
  usage: z
    .object({
      input: count,
      output: count,
      reasoning: count,
      cacheRead: count,
      cacheWrite: count,
    })
    .optional(),
  costUsd: count.optional(),
  firstTokenAt: milliseconds.optional(),
});

/** Observations are checked one by one: a bad one must not block the others. */
export const telemetrySchema = z.object({
  type: z.literal('telemetry'),
  batchId: id,
  observations: z.array(z.unknown()).max(1000),
});

const at = z.string(); // ISO timestamp
export const historyEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), id: z.string(), at, text: z.string() }),
  z.object({
    kind: z.literal('assistant'),
    id: z.string(),
    at,
    parts: z.array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('text'), text: z.string() }),
        z.object({ type: z.literal('reasoning'), text: z.string() }),
        z.object({
          type: z.literal('tool'),
          id: z.string(),
          name: z.string(),
          status: z.enum(['pending', 'running', 'completed', 'error']),
          input: z.unknown().optional(),
          output: z.string().optional(),
          error: z.string().optional(),
        }),
      ]),
    ),
  }),
  z.object({
    kind: z.literal('shell'),
    id: z.string(),
    at,
    command: z.string(),
    status: z.string(),
    exit: z.number().nullable().optional(),
    output: z.string().optional(),
  }),
  /** Anything else worth a line: end of an execution, model switch, compaction. */
  z.object({ kind: z.literal('note'), id: z.string(), at, text: z.string() }),
]);
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const sessionHistorySchema = z.object({
  capy: z.string(), // Stable Capy ID, not the display name.
  taskId: z.string(),
  assignmentId: z.string().nullable().optional(),
  /** The running execution, if any; a reply must name it. */
  executionId: z.string().nullable(),
  /** Oldest first. */
  entries: z.array(historyEntrySchema),
  pending: z.array(pendingRequestSchema),
  /** Older entries were left out. */
  truncated: z.boolean(),
});
export type SessionHistory = z.infer<typeof sessionHistorySchema>;

/** Only one-off answers: a permission never becomes permanent from Backstage. */
export const replySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('permission'),
    id: z.string().min(1).max(200),
    decision: z.enum(['once', 'reject']),
    message: text(2000).trim().min(1).optional(),
  }),
  z.object({
    kind: z.literal('form'),
    id: z.string().min(1).max(200),
    answer: z.record(
      z.union([
        text(10_000),
        z.number(),
        z.boolean(),
        z.array(text(1000)).max(100),
      ]),
    ),
  }),
]);
export type Reply = z.infer<typeof replySchema>;

/** Centrala → runner. */
export type SessionRequest =
  | { type: 'session.history'; requestId: string; capy: string }
  | {
      type: 'session.reply';
      requestId: string;
      capy: string;
      executionId: string;
      reply: Reply;
    };

/** Runner → centrala, one per request. */
export const sessionResultSchema = z.union([
  z.object({
    type: z.literal('session.history.result'),
    requestId: z.string(),
    ok: z.literal(true),
    history: sessionHistorySchema,
  }),
  z.object({
    type: z.literal('session.reply.result'),
    requestId: z.string(),
    ok: z.literal(true),
  }),
  z.object({
    type: z.enum(['session.history.result', 'session.reply.result']),
    requestId: z.string(),
    ok: z.literal(false),
    error: text(2000),
  }),
]);
export type SessionResult = z.infer<typeof sessionResultSchema>;

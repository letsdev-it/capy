import { z } from 'zod/v3';
import {
  checkValue,
  exitOf,
  exitsOf,
  givesReason,
  resultField,
  resultName,
  resultSchema,
  resultType,
  showAnswer,
} from '../results';
import { signalUrl } from '../signals';
import type { StepDefinition } from '../types';
import type { BlockType, WorkflowDefinition } from './base';
import { registerBlock } from './registry';

/**
 * Waits until another system sends something to the address of the block
 *. The address is a variable, so an earlier block can pass it on.
 */

const LIMITS = {
  '60': '1 hour',
  '1440': '1 day',
  '4320': '3 days',
  '10080': '7 days',
  '43200': '30 days',
};

const configSchema = z
  .object({
    /** What the signal brings; a yes or no and a choice lead on by themselves. */
    data: resultSchema.refine(
      r => !givesReason(r),
      'a signal brings no reason; use JSON for more than one value',
    ),
    /** In minutes; for ever when not given. */
    limit: z.enum(['60', '1440', '4320', '10080', '43200']).optional(),
  })
  .strict()
  .refine(({ data }) => !exitsOf(data).some(e => e.id === 'late'), {
    path: ['data'],
    message: 'late is the way out for no signal in time',
  });
type SignalConfig = z.infer<typeof configSchema>;

const outputSchema = z
  .object({
    exit: z.string(),
    value: z.unknown(),
    received_at: z.string().optional(),
  })
  .strict();
type SignalOutput = z.infer<typeof outputSchema>;

const shown = ({ data }: SignalConfig, { exit, value }: SignalOutput) =>
  exit === 'late' ? 'No signal in time' : showAnswer(data, value);

function waitStep(id: string, workflow: WorkflowDefinition): StepDefinition {
  const { config, title, next } = workflow.blocks[id];
  const settings = config as SignalConfig;
  const { data, limit } = settings;
  return {
    id,
    order: 'signal',
    title,
    requires: { capy: null },
    inputSchema: z
      .object({
        pullRequest: z.number().optional(),
        revision: z.string().optional(),
        trigger: z.string().optional(),
      })
      .strict(),
    outputSchema,
    evidenceLimitMs: 0,
    prepare: () => ({ prompt: '', revision: null }),
    settle: () => ({ kind: 'running' }),
    opens: (_step, { now }) => ({
      state: 'settling',
      problem: null,
      problemDetail: null,
      sealedAt: now,
    }),
    watch: (step, { now, signal }) => {
      if (signal) {
        const { value, receivedAt } = signal;
        return {
          kind: 'completed',
          output: {
            exit: exitOf(data, value),
            value,
            received_at: receivedAt.toISOString(),
          },
        };
      }
      const waited = now.getTime() - (step.sealedAt ?? now).getTime();
      if (!limit || waited < Number(limit) * 60_000) return undefined;
      return next.late
        ? { kind: 'completed', output: { exit: 'late', value: null } }
        : {
            kind: 'problem',
            problem: 'late',
            detail: `No signal came within ${LIMITS[limit]}`,
          };
    },
    status: step =>
      step.state === 'waiting_for_human'
        ? undefined
        : { status: 'waiting', reason: 'signal', on: `signal:${title}` },
    actions: step => (step.problem === 'late' ? ['continue'] : undefined),
    retractable: true,
    said: output => ({
      source: 'block',
      author: title,
      content: shown(settings, output as SignalOutput),
    }),
  };
}

const signal: BlockType<SignalConfig> = {
  type: 'signal',
  version: 1,
  title: 'Signal',
  format: 2,
  look: {
    group: 'Flow',
    icon: 'M12 11c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 2c0-3.31-2.69-6-6-6s-6 2.69-6 6c0 2.22 1.21 4.15 3 5.19l1-1.74c-1.19-.7-2-1.97-2-3.45 0-2.21 1.79-4 4-4s4 1.79 4 4c0 1.48-.81 2.75-2 3.45l1 1.74c1.79-1.04 3-2.97 3-5.19zM12 3C6.48 3 2 7.48 2 13c0 3.7 2.01 6.92 4.99 8.65l1-1.73C5.61 18.53 4 15.96 4 13c0-4.42 3.58-8 8-8s8 3.58 8 8c0 2.96-1.61 5.53-4 6.92l1 1.73c2.99-1.73 5-4.95 5-8.65 0-5.52-4.48-10-10-10z',
    color: 'teal',
  },
  description: 'Waits until another system sends something to its address.',
  takes: () => 'result',
  fields: [
    resultField(
      'data',
      'What it brings',
      ['json', 'boolean', 'choice', 'text', 'number'],
      false,
    ),
    {
      kind: 'choice',
      key: 'limit',
      label: 'Wait at most',
      none: 'As long as it takes',
      options: Object.entries(LIMITS).map(([value, label]) => ({
        value,
        label,
      })),
    },
  ],
  offers: [
    {
      title: 'Signal',
      description: 'Waits until another system sends something.',
      config: {
        data: { type: 'json', schema: { type: 'object' } },
        limit: '1440',
      },
    },
  ],
  describe: ({ data, limit }) => [
    { label: 'Brings', value: resultName(data) },
    {
      label: 'Wait at most',
      value: limit ? LIMITS[limit] : 'As long as it takes',
    },
  ],
  config: configSchema,
  outputs: ({ data }) => [
    ...exitsOf(data).map(exit => ({
      ...exit,
      gives: 'result' as const,
      required: true,
    })),
    // Without it a person is asked.
    {
      id: 'late',
      label: 'No signal in time',
      gives: 'result' as const,
      required: false,
    },
  ],
  variables: ({ data }) => ({
    /** Where the next signal has to be sent. */
    url: 'string',
    result: resultType(data),
    /** Of every round of the run. */
    results: `${resultType(data)}[]` as const,
    received_at: 'string',
  }),
  known: (block, round, run) => ({ url: signalUrl(run, { block, round }) }),
  save: (previous, { exit, value, received_at }: SignalOutput) => {
    const { results = [] } = previous as { results?: unknown[] };
    return exit === 'late'
      ? { results }
      : { result: value, results: [...results, value], received_at };
  },
  accepts: ({ data }, body) => {
    // Other systems have forms of their own, so JSON is taken as it comes.
    const value =
      data.type === 'json'
        ? body ?? {}
        : (body as { result?: unknown } | null | undefined)?.result;
    const problem = checkValue(data, value);
    return problem ? { ok: false, problem } : { ok: true, value };
  },
  shows: (config, output) => shown(config, output as SignalOutput),
  step: waitStep,
};
registerBlock(signal);

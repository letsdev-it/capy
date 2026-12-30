import { z } from 'zod/v3';
import type { ReviewSnapshot } from '../../../board/types';
import type { StepDefinition } from '../../types';
import { type BlockType, choice, type WorkflowDefinition } from '../base';
import { registerBlock } from '../registry';
import { OPEN } from './facts';
import { codeProblems } from './rules';

/** Waits for CI and says what it found about the commit. */

type Check = ReviewSnapshot['checks'][number];

const GOOD = ['success', 'neutral', 'skipped'];
const BAD = [
  'failure',
  'error',
  'timed_out',
  'cancelled',
  'action_required',
  'startup_failure',
];

/**
 * What all checks of a commit say together. It is settled only when none is
 * left to wait for, so whoever has to fix them hears about all at once.
 */
export function checksOf(review: ReviewSnapshot | undefined): {
  state: 'unknown' | 'running' | 'none' | 'passed' | 'failed';
  failed: Check[];
} {
  const checks = review?.checks ?? [];
  const failed = checks.filter(c => BAD.includes(c.state));
  // Not being able to read them is not the same as having none.
  if (!review || checks.some(c => c.state === 'unknown'))
    return { state: 'unknown', failed: [] };
  if (
    review.checksRunning ||
    checks.some(c => ![...GOOD, ...BAD].includes(c.state))
  )
    return { state: 'running', failed };
  if (!checks.length) return { state: 'none', failed };
  return { state: failed.length ? 'failed' : 'passed', failed };
}

export const showChecks = (checks: Check[]) =>
  checks
    .map(c => `- ${c.name}: ${c.state}${c.url ? ` (${c.url})` : ''}`)
    .join('\n');

/** CI needs a moment to show up after a push, and may do so bit by bit. */
export const NONE_AFTER_MS = 2 * 60_000;
export const PASSED_AFTER_MS = 30_000;

const LIMITS = {
  '15': '15 minutes',
  '30': '30 minutes',
  '60': '1 hour',
  '180': '3 hours',
};
const configSchema = z
  .object({
    /** In minutes. */
    limit: z.enum(['15', '30', '60', '180']),
  })
  .strict();
type ChecksConfig = z.infer<typeof configSchema>;

const outputSchema = z
  .object({
    exit: z.enum(['passed', 'failed', 'none', 'late']),
    revision: z.string(),
    failed: z.array(
      z.object({
        name: z.string(),
        state: z.string(),
        url: z.string().optional(),
      }),
    ),
  })
  .strict();
type ChecksOutput = z.infer<typeof outputSchema>;

function checksStep(id: string, workflow: WorkflowDefinition): StepDefinition {
  const { config, title } = workflow.blocks[id];
  const { limit } = config as ChecksConfig;
  return {
    id,
    order: 'checks',
    title,
    requires: { capy: null },
    inputSchema: z
      .object({ pullRequest: z.number(), revision: z.string() })
      .strict(),
    outputSchema,
    evidenceLimitMs: 0,
    prepare: () => ({ prompt: '', revision: null }),
    settle: () => ({ kind: 'running' }),
    // Nobody has to be found for it; the provider is read all the time anyway.
    opens: (_step, { now }) => ({
      state: 'settling',
      problem: null,
      problemDetail: null,
      sealedAt: now,
    }),
    watch: (step, { now, pullRequest: o }) => {
      const revision = String(step.input.revision);
      const waited = now.getTime() - (step.sealedAt ?? now).getTime();
      const gives = (exit: ChecksOutput['exit'], failed: Check[] = []) => ({
        kind: 'completed' as const,
        output: { exit, revision, failed },
      });
      if (o?.kind === 'confirmed' && o.pr.sha === revision) {
        const { state, failed } = checksOf(o.review);
        if (state === 'failed') return gives('failed', failed);
        if (state === 'passed' && waited >= PASSED_AFTER_MS)
          return gives('passed');
        if (state === 'none' && waited >= NONE_AFTER_MS) return gives('none');
      }
      return waited >= Number(limit) * 60_000 ? gives('late') : undefined;
    },
    // A new commit or a request of people makes the answer worthless.
    retractable: true,
    said: output => {
      const { exit, failed } = output as ChecksOutput;
      if (exit !== 'failed' && exit !== 'late') return undefined;
      return {
        source: 'checks',
        author: title,
        content:
          exit === 'failed'
            ? showChecks(failed)
            : `CI gave no result within ${LIMITS[limit]}.`,
      };
    },
  };
}

const checks: BlockType<ChecksConfig> = {
  type: 'checks',
  version: 1,
  title: 'Checks',
  format: 2,
  look: {
    group: 'Repository',
    icon: 'M22 5.18L10.59 16.6l-4.24-4.24 1.41-1.41 2.83 2.83 10-10L22 5.18zM12 20c-4.41 0-8-3.59-8-8s3.59-8 8-8c1.57 0 3.04.46 4.28 1.25l1.45-1.45A10 10 0 0012 2C6.48 2 2 6.48 2 12s4.48 10 10 10c1.73 0 3.36-.44 4.78-1.22l-1.5-1.5c-1 .46-2.11.72-3.28.72z',
    color: 'violet',
  },
  description: 'Waits for the checks of CI on the pull request.',
  takes: () => 'result',
  fields: [choice('limit', 'Wait at most', LIMITS)],
  offers: [
    {
      title: 'Checks',
      description: 'Waits for the checks of CI on the pull request.',
      config: { limit: '60' },
    },
  ],
  config: configSchema,
  outputs: () =>
    [
      { id: 'passed', label: 'Passed', silent: true },
      { id: 'failed', label: 'Failed' },
      { id: 'none', label: 'No checks', silent: true },
      { id: 'late', label: 'No result in time' },
    ].map(output => ({ ...output, gives: 'result' as const, required: true })),
  needs: () => [OPEN],
  problems: (_name, workflow) => codeProblems(workflow),
  repository: () => 'changes',
  variables: () => ({
    result: 'string',
    revision: 'string',
    /** The checks that failed the last time. */
    failed: 'string[]',
    /** How many times in a row; it begins anew when they pass. */
    failures: 'number',
  }),
  save: (previous, { exit, revision, failed }: ChecksOutput) => {
    const { failures = 0 } = previous as { failures?: number };
    const after = { failed: failures + 1, late: failures, passed: 0, none: 0 };
    return {
      result: exit,
      revision,
      failed: failed.map(c => `${c.name} (${c.state})`),
      failures: after[exit],
    };
  },
  shows: (_config, output) => {
    const { exit, failed } = output as ChecksOutput;
    return exit === 'failed'
      ? showChecks(failed)
      : { passed: 'Passed', none: 'No checks', late: 'No result in time' }[
          exit
        ];
  },
  step: checksStep,
};
registerBlock(checks);

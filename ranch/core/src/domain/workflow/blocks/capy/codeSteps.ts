import { z } from 'zod/v3';
import type { BoardExecution } from '../../../board/types';
import { unfinished } from '../../attempt';
import { fixOrder, implementOrder, reviewOrder } from '../../orders';
import type {
  ObservedPullRequest,
  PullRequestObservation,
  Settlement,
  StepDefinition,
  WorkflowFacts,
} from '../../types';

/** What DEV and REV are ordered to do, and when it is done. */

/** Five minutes of confirmed absence; the provider needs a few seconds. */
export const EVIDENCE_LIMIT_MS = 5 * 60_000;

export const NO_EXPLANATION =
  'DEV completed without a new commit. No explanation was reported.';

const revision = z.string().min(1);
const pullRequest = z.number().int().positive();
const onRevision = z.object({ pullRequest, revision }).strict();

const implementOutput = z.discriminatedUnion('result', [
  z.object({ result: z.literal('changed'), pullRequest, revision }).strict(),
  /** Only a human may say so. */
  z.object({ result: z.literal('no_change') }).strict(),
]);
const fixOutput = z.discriminatedUnion('result', [
  z.object({ result: z.literal('changed'), pullRequest, revision }).strict(),
  z
    .object({
      result: z.literal('declined'),
      revision,
      reason: z.string().nullable(),
    })
    .strict(),
]);
const reviewOutput = z
  .object({
    /** `none`: REV published nothing, because the commit had changed. */
    verdict: z.enum(['approved', 'changes_requested', 'none']),
    revision,
    reviewId: z.string().nullable(),
    feedback: z.string().nullable(),
    /** The head had moved on, so the verdict is only history. */
    outdated: z.boolean(),
  })
  .strict();

export type ReviewOutput = z.infer<typeof reviewOutput>;
export type FixOutput = z.infer<typeof fixOutput>;

export const isDraft = (o: { pr: ObservedPullRequest }) =>
  o.pr.state === 'draft';

/** The reading, if it was started after the attempt had ended. */
function readAfter(
  execution: BoardExecution,
  facts: WorkflowFacts,
): PullRequestObservation | undefined {
  const o = facts.pullRequest;
  return o && execution.endedAt && o.at >= execution.endedAt ? o : undefined;
}

/** The end of a turn proves nothing: DEV is done when its PR can be reviewed. */
function settleDeveloper(
  execution: BoardExecution,
  facts: WorkflowFacts,
  output: (
    pr: ObservedPullRequest,
    o: Extract<PullRequestObservation, { kind: 'confirmed' }>,
  ) => Record<string, unknown>,
): Settlement {
  const early = unfinished(execution);
  if (early) return early;
  const o = readAfter(execution, facts);
  if (!o) return { kind: 'unconfirmed', evidence: 'not_read' };
  if (o.kind === 'missing' || (o.kind === 'confirmed' && isDraft(o)))
    return { kind: 'unconfirmed', evidence: 'missing' };
  if (o.kind !== 'confirmed')
    return { kind: 'unconfirmed', evidence: 'unknown' };
  return { kind: 'completed', output: output(o.pr, o) };
}

export type StepContract = Omit<StepDefinition, 'id' | 'title' | 'requires'>;

const implement: StepContract = {
  order: 'implement',
  inputSchema: z.object({}).strict(),
  outputSchema: implementOutput,
  evidenceLimitMs: EVIDENCE_LIMIT_MS,
  prepare: (_input, facts) => implementOrder(facts),
  settle: (_step, execution, facts) =>
    settleDeveloper(execution, facts, pr => ({
      result: 'changed',
      pullRequest: pr.number,
      revision: pr.sha,
    })),
};

const fix: StepContract = {
  order: 'fix',
  inputSchema: onRevision,
  outputSchema: fixOutput,
  evidenceLimitMs: EVIDENCE_LIMIT_MS,
  prepare: (input, facts) => fixOrder(input, facts),
  settle: (step, execution, facts) =>
    settleDeveloper(execution, facts, (pr, o) =>
      pr.sha === step.input.revision
        ? {
            result: 'declined',
            revision: pr.sha,
            reason:
              execution.refusalReason ??
              (o.refusal?.executionId === execution.id
                ? o.refusal.reason
                : null),
          }
        : { result: 'changed', pullRequest: pr.number, revision: pr.sha },
    ),
};

const review: StepContract = {
  order: 'review',
  inputSchema: onRevision,
  outputSchema: reviewOutput,
  evidenceLimitMs: EVIDENCE_LIMIT_MS,
  prepare: (input, facts) => reviewOrder(input, facts),
  settle: (step, execution, facts) => {
    const early = unfinished(execution);
    if (early) return early;
    const o = readAfter(execution, facts);
    if (!o) return { kind: 'unconfirmed', evidence: 'not_read' };
    if (o.kind !== 'confirmed')
      return { kind: 'unconfirmed', evidence: 'unknown' };
    const reviewed = execution.revision ?? String(step.input.revision);
    const outdated = o.pr.sha !== reviewed;
    const verdict =
      o.verdict?.executionId === execution.id && o.verdict.revision === reviewed
        ? o.verdict
        : undefined;
    // REV publishes nothing about a commit that is no longer the head.
    if (!verdict && !outdated) {
      return {
        kind: 'unconfirmed',
        evidence: o.verdict === undefined ? 'unknown' : 'missing',
      };
    }
    return {
      kind: 'completed',
      output: {
        verdict: verdict?.decision ?? 'none',
        revision: reviewed,
        reviewId: verdict?.reviewId ?? null,
        feedback: verdict?.feedback ?? null,
        outdated,
      },
    };
  },
};

export const CONTRACTS: Record<'implement' | 'fix' | 'review', StepContract> = {
  implement,
  fix,
  review,
};

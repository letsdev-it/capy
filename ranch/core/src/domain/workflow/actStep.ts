import { z } from 'zod/v3';
import type { Action } from './blocks/actions';
import type { WorkflowDefinition } from './definition';
import { filler } from './fill';
import type { StepDefinition, WorkflowStep } from './types';

/** What a step of an action keeps about its attempts. */
export type ActionState = {
  /** Worked out before the first attempt and sent the same every time. */
  request: unknown;
  /** Attempts so far; the last one goes on while the step is active. */
  tries: {
    startedAt: string;
    endedAt?: string;
    result?: 'done' | 'failed' | 'unknown';
    reason?: string;
  }[];
  /** How many times it may still be repeated without asking. */
  left: number;
  /** Not before this time; null when it may start at once. */
  nextAt: string | null;
};

/** The pauses before it is tried again after a sure failure. */
export const RETRY_AFTER_MS = [5_000, 30_000, 120_000];

/** What an earlier run already did at this block, or may have done. */
export const doneBefore = (
  step: Pick<WorkflowStep, 'runId' | 'definition'>,
  all: readonly WorkflowStep[],
): WorkflowStep | undefined =>
  all
    .filter(
      s =>
        s.runId !== step.runId &&
        s.definition === step.definition &&
        (s.state === 'completed'
          ? s.output?.exit !== 'failed'
          : !!s.action?.tries.some(t => !t.result || t.result === 'unknown')),
    )
    .at(-1);

/** A step the system does itself; it needs no Capy and no person. */
export function actStep(
  id: string,
  workflow: WorkflowDefinition,
  action: Action,
  shown: (output: Record<string, unknown>) => string,
): StepDefinition {
  const { config, title } = workflow.blocks[id];
  return {
    id,
    order: 'act',
    title,
    requires: { capy: null },
    action,
    inputSchema: z
      .object({
        pullRequest: z.number().optional(),
        revision: z.string().optional(),
        trigger: z.string().optional(),
      })
      .strict(),
    outputSchema: z.object({ exit: z.string() }).passthrough(),
    evidenceLimitMs: 0,
    // Nobody gets an order; the request is worked out when it is opened.
    prepare: () => ({ prompt: '', revision: null }),
    settle: () => ({ kind: 'running' }),
    opens: (step, { all, ...facts }) => ({
      action: {
        request: action.prepare(config, filler(workflow, facts)),
        tries: [],
        left: RETRY_AFTER_MS.length,
        nextAt: null,
      },
      ...(!action.repeatable(config) && doneBefore(step, all)
        ? {
            state: 'waiting_for_human' as const,
            problem: 'repeated' as const,
            problemDetail: 'An earlier run of this task has done this already',
          }
        : {}),
    }),
    status: step => {
      if (step.state === 'waiting_for_human') {
        return step.problem === 'unknown' || step.problem === 'repeated'
          ? {
              status: 'needs_human',
              reason: 'decision',
              on: 'human:operator',
            }
          : undefined;
      }
      return step.action?.nextAt
        ? {
            status: 'waiting',
            reason: 'retry',
            on: `provider:${action.target?.(config) ?? id}`,
          }
        : { status: 'in_progress', reason: null, on: null };
    },
    actions: step =>
      step.problem === 'unknown' || step.problem === 'repeated'
        ? ['retry', 'accept']
        : undefined,
    said: output => ({
      source: 'block',
      author: title,
      content: shown(output) || 'Done',
    }),
  };
}

import { z } from 'zod/v3';
import type { Proposal } from '../proposalForm';
import { resultSchema, showAnswer } from '../results';
import type { OrderFacts, StepDefinition } from '../types';
import { givenBy, parseReference, valueOf } from '../variables';
import { type BlockType, DIVIDED, SAID, type WorkflowDefinition } from './base';
import { registerBlock } from './registry';

const configSchema = z
  .object({
    /** The variable with the proposal, e.g. `planner.result`. */
    proposal: z.string().min(1),
  })
  .strict();
type Config = z.infer<typeof configSchema>;

const outputSchema = z.object({
  exit: z.enum(['accepted', 'changes']),
  /** As the person accepted it. */
  proposal: z.unknown().optional(),
  comment: z.string().optional(),
  by: z.string().nullable(),
});
type Output = z.infer<typeof outputSchema>;

const show = (proposal: unknown) => showAnswer({ type: 'tasks' }, proposal);

function approveStep(id: string, workflow: WorkflowDefinition): StepDefinition {
  const { config, title } = workflow.blocks[id];
  const read = ({
    task,
    run,
    steps = [],
  }: Pick<OrderFacts, 'task' | 'run' | 'steps'>) =>
    valueOf(
      { ...workflow, task, run, steps, given: givenBy(workflow, steps) },
      (config as Config).proposal,
    ) as Proposal | undefined;
  return {
    id,
    order: 'approve_tasks',
    title,
    requires: { capy: null },
    inputSchema: z.object({}).strict(),
    outputSchema,
    evidenceLimitMs: 0,
    prepare: () => ({ prompt: '', revision: null }),
    settle: () => ({ kind: 'running' }),
    opens: (_step, { now, ...facts }) => ({
      state: 'waiting_for_human',
      problem: null,
      problemDetail: null,
      question: read(facts)?.summary ?? null,
      sealedAt: now,
    }),
    status: () => ({
      status: 'needs_human',
      reason: 'decision',
      on: 'human:operator',
    }),
    actions: () => ['decide_tasks'],
    proposal: read,
    said: output => ({
      source: 'block',
      author: title,
      content: String((output as Output).comment ?? ''),
    }),
  };
}

const DESCRIPTION =
  'Shows the proposed tasks to a person. Once accepted they are on the board.';

/**
 * The only way from a proposal to tasks. A person may change it before
 * accepting, or send it back with a comment.
 */
const approveTasks: BlockType<Config> = {
  type: 'approve_tasks',
  version: 1,
  title: 'Approve tasks',
  description: DESCRIPTION,
  takes: () => 'result',
  only: () => 'planning',
  format: 2,
  look: {
    group: 'People',
    icon: 'M19 3h-4.18C14.4 1.84 13.3 1 12 1s-2.4.84-2.82 2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 0c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm-2 14l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z',
    color: 'pink',
  },
  fields: [{ kind: 'variable', key: 'proposal', label: 'The proposal' }],
  offers: [
    {
      title: 'Approve tasks',
      description: DESCRIPTION,
      config: { proposal: '' },
    },
  ],
  describe: (c, showText = t => t) => [
    {
      label: 'The proposal',
      value: showText(`{{${c.proposal}}}`).slice(2, -2),
    },
  ],
  config: configSchema,
  problems: (name, { blocks }) => {
    const { proposal } = blocks[name].config as Config;
    const reference = parseReference(proposal);
    const source = reference && blocks[reference.prefix];
    const result = resultSchema.safeParse(source?.config.result);
    return reference?.name === 'result' &&
      result.success &&
      result.data.type === 'tasks'
      ? []
      : [
          `${name}.proposal: has to be the result of a Capy that proposes tasks`,
        ];
  },
  outputs: () => [
    {
      id: 'accepted',
      label: 'Accepted',
      gives: 'result',
      required: true,
      adds: [DIVIDED],
    },
    {
      id: 'changes',
      label: 'Sent back',
      gives: 'result',
      required: true,
      adds: [SAID],
      drops: [DIVIDED],
    },
  ],
  variables: () => ({
    result: 'json',
    /** What the person said the last time it was sent back. */
    comment: 'string',
    comments: 'string[]',
    rejections: 'number',
  }),
  save: (previous, { exit, proposal, comment }: Output) => {
    const { comments = [], rejections = 0 } = previous as {
      comments?: string[];
      rejections?: number;
    };
    return exit === 'accepted'
      ? { ...previous, result: proposal, comments, rejections }
      : {
          ...previous,
          comment,
          comments: comment ? [...comments, comment] : comments,
          rejections: rejections + 1,
        };
  },
  shows: (_config, output) => {
    const { exit, proposal, comment } = output as Output;
    return exit === 'accepted' ? show(proposal) : comment ?? null;
  },
  step: approveStep,
};
registerBlock(approveTasks);

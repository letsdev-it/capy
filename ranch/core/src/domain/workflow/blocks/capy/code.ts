import { z } from 'zod/v3';
import type { VariableType } from '../../variables';
import { type BlockType, choice } from '../base';
import { registerBlock } from '../registry';
import { TEXTS } from './codePrompt';
import { CONTRACTS } from './codeSteps';
import { accessOf, CHANGE, needsOf, OPEN, ORDER, outputsOf } from './facts';
import {
  describeLimits,
  LIMIT_FIELDS,
  limitSettings,
  limitsFrom,
} from './limits';
import { CAPY, PROMPT } from './look';
import { codeProblems, sessionProblems } from './rules';

/** Work on a repository: its prompts, DEV and REV, and the pull request. */

const promptConfig = z
  .object({
    order: z.enum(['implement', 'fix', 'review']),
    session: z.enum(['fresh', 'continue']),
  })
  .strict();
type PromptConfig = z.infer<typeof promptConfig>;

/** Its text is in the code; only legacy workflows have it. */
const prompt: BlockType<PromptConfig> = {
  type: 'prompt',
  version: 1,
  title: 'Prompt',
  look: { ...PROMPT, group: 'Repository' },
  description: 'Writes the order for a Capy.',
  takes: () => 'result',
  leads: 'a prompt leads only to a Capy',
  fields: [
    choice('order', 'Order', {
      implement: 'Write the code',
      fix: 'Respond to feedback',
      review: 'Review the change',
    }),
    choice('session', 'Session', {
      fresh: 'Fresh session',
      continue: 'Continue the session',
    }),
  ],
  config: promptConfig,
  outputs: ({ order }) => outputsOf(order),
  needs: ({ order }) => needsOf(order),
  problems: (name, workflow) => [
    ...codeProblems(workflow),
    ...sessionProblems(name, workflow),
  ],
  repository: () => 'changes',
  newer: ({ order, session }) => ({
    version: 3,
    config: { order, ...TEXTS[order], session },
  }),
  step: (id, { blocks }) => {
    const { config, next, title } = blocks[id];
    return {
      ...CONTRACTS[(config as PromptConfig).order],
      id,
      title,
      requires: {
        capy: {
          role: blocks[next.next].config.role as string,
          repository: accessOf((config as PromptConfig).order),
          ...limitsFrom(blocks[next.next].config),
        },
      },
    };
  },
};
registerBlock(prompt);

const capyConfig = z.discriminatedUnion('result', [
  z
    .object({
      role: z.literal('developer'),
      result: z.literal('change'),
      ...limitSettings,
    })
    .strict(),
  z
    .object({
      role: z.literal('reviewer'),
      result: z.literal('review'),
      ...limitSettings,
    })
    .strict(),
]);
type CapyConfig = z.infer<typeof capyConfig>;

const capy: BlockType<CapyConfig> = {
  type: 'capy',
  version: 1,
  title: 'Capy',
  look: { ...CAPY, group: 'Repository' },
  description: 'A Capy of a herd does what the prompt before it says.',
  takes: ({ result }) => (result === 'review' ? ORDER.review : ORDER.change),
  follows: ({ result }) =>
    result === 'review'
      ? 'REV follows only the block “Review the change”'
      : 'DEV follows only “Write the code” and “Respond to feedback”',
  fields: [
    {
      kind: 'variants',
      key: 'role',
      label: 'Role',
      options: [
        {
          value: 'developer',
          label: 'DEV',
          initial: { result: 'change' },
          fields: [],
        },
        {
          value: 'reviewer',
          label: 'REV',
          initial: { result: 'review' },
          fields: [],
        },
      ],
    },
    ...LIMIT_FIELDS,
  ],
  describe: ({ role, result, ...limits }) => [
    { label: 'Role', value: role === 'developer' ? 'DEV' : 'REV' },
    { label: 'Result', value: result === 'change' ? 'A change' : 'A verdict' },
    ...describeLimits(limits),
  ],
  config: capyConfig,
  outputs: ({ result }) =>
    (result === 'change'
      ? [
          {
            id: 'changed',
            label: 'Changed',
            silent: true,
            adds: [CHANGE, OPEN],
          },
          {
            id: 'declined',
            label: 'Declined',
            silent: true,
            adds: [CHANGE, OPEN],
          },
          { id: 'no_change', label: 'No change needed', silent: true },
        ]
      : [
          { id: 'approved', label: 'Approved', silent: true },
          { id: 'changes_requested', label: 'Changes requested' },
        ]
    ).map(output => ({ ...output, gives: 'result' as const, required: true })),
  problems: (_name, workflow) => codeProblems(workflow),
  repository: () => 'changes',
  variables: ({ result }: CapyConfig): Record<string, VariableType> =>
    result === 'change'
      ? {
          result: 'string',
          pull_request: 'number',
          revision: 'string',
          /** Why the last order left the commit unchanged. */
          reason: 'string',
        }
      : {
          verdict: 'string',
          revision: 'string',
          /** What was asked for in every round of the run. */
          feedback: 'string[]',
          /** Requests for changes since the last approval. */
          rejections: 'number',
        },
  save: (previous, output, { result }: CapyConfig) => {
    if (result === 'change') {
      return {
        result: output.result,
        pull_request: output.pullRequest ?? previous.pull_request,
        revision: output.revision ?? previous.revision,
        ...(output.reason ? { reason: output.reason } : {}),
      };
    }
    const before = { feedback: [], rejections: 0, ...previous };
    // A verdict about a commit that was no longer the head says nothing.
    if (output.outdated || output.verdict === 'none') return before;
    const rejected = output.verdict === 'changes_requested';
    return {
      verdict: output.verdict,
      revision: output.revision,
      feedback:
        rejected && output.feedback
          ? [...before.feedback, output.feedback]
          : before.feedback,
      rejections: rejected ? before.rejections + 1 : 0,
    };
  },
};
registerBlock(capy);

/** People review and merge at the Git provider. */
const pullRequest: BlockType<{}> = {
  type: 'pull_request',
  version: 1,
  title: 'Pull request',
  look: {
    group: 'Repository',
    icon: 'M17 20.41L18.41 19 15 15.59 13.59 17 17 20.41zM7.5 8H11v5.59L5.59 19 7 20.41l6-6V8h3.5L12 3.5 7.5 8z',
    color: 'violet',
  },
  description:
    'Waits for people to review at the Git provider. Triggers say what a merge does.',
  takes: () => 'result',
  fields: [],
  offers: [
    {
      title: 'Pull request',
      description: 'Waits for people to review and merge.',
      config: {},
    },
  ],
  config: z.object({}).strict(),
  outputs: () => [
    {
      id: 'changes_requested',
      label: 'Changes requested',
      gives: 'result',
      required: true,
    },
    // Without these the pull request stays with people.
    { id: 'conflict', label: 'Conflict', gives: 'result', required: false },
    /** Of a commit that has not failed them before. */
    {
      id: 'checks_failed',
      label: 'Checks failed',
      gives: 'result',
      required: false,
    },
    {
      id: 'updated',
      label: 'New commit',
      gives: 'result',
      required: false,
      silent: true,
    },
  ],
  needs: () => [OPEN],
  problems: (_name, workflow) => codeProblems(workflow),
  repository: () => 'changes',
  elsewhere: true,
  events: {
    'pull_request.merged': { label: 'Pull request merged', adds: [CHANGE] },
    'pull_request.closed': { label: 'Pull request closed', adds: [CHANGE] },
  },
};
registerBlock(pullRequest);

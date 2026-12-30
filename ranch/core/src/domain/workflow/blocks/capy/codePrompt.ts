import { z } from 'zod/v3';
import { fillOrder, fillPart } from '../../fill';
import {
  DEFAULT_TEXTS,
  fixParts,
  implementParts,
  reviewParts,
  type SystemParts,
} from '../../orders';
import { templateVariables } from '../../template';
import type { OrderFacts, StepCause } from '../../types';
import type { VariableType } from '../../variables';
import { type Addition, type BlockType, choice } from '../base';
import { registerBlock } from '../registry';
import { CONTRACTS } from './codeSteps';
import { accessOf, needsOf, outputsOf } from './facts';
import { limitsFrom } from './limits';
import { PROMPT } from './look';
import { codeProblems, sessionProblems } from './rules';

/**
 * Orders for work on a repository in the words of the workflow. What
 * the engine depends on is added by the system: the branch, how to publish so
 * that the result is recognised, and what other people and Capies said.
 */

const text = z.string().trim().min(1);
const session = z.enum(['fresh', 'continue']);
const configSchema = z.discriminatedUnion('order', [
  z.object({ order: z.literal('implement'), text, session }).strict(),
  z
    .object({
      order: z.literal('fix'),
      text,
      /** Said when the pull request conflicts with its base branch. */
      conflict: text,
      session,
    })
    .strict(),
  z.object({ order: z.literal('review'), text, session }).strict(),
]);
export type CodePromptConfig = z.infer<typeof configSchema>;

/** What the orders say at first. */
export const TEXTS = {
  implement: { text: DEFAULT_TEXTS.implement },
  fix: { text: DEFAULT_TEXTS.fix, conflict: DEFAULT_TEXTS.conflict },
  review: { text: DEFAULT_TEXTS.review },
};
const NAMES = {
  implement: 'Write the code',
  fix: 'Respond to feedback',
  review: 'Review the change',
};
const SESSION = choice('session', 'Session', {
  fresh: 'Fresh session',
  continue: 'Continue the session',
});
const ORDER_TEXT = {
  kind: 'text',
  key: 'text',
  label: 'Order',
  lines: true,
  variables: true,
} as const;

/** What the system would say now; `conflict` is already filled in. */
function partsOf(
  config: CodePromptConfig,
  input: { pullRequest: number; revision: string },
  facts: OrderFacts,
  conflict: string,
): SystemParts {
  switch (config.order) {
    case 'implement':
      return implementParts(facts);
    case 'fix':
      return fixParts(input, facts, conflict);
    default:
      return reviewParts(input, facts);
  }
}

const said = (
  source: StepCause['source'],
  author: string,
  content: string,
): StepCause => ({
  taskId: '',
  runId: '',
  source,
  scope: '',
  externalId: source,
  stepId: null,
  author,
  content,
  revision: null,
  observedAt: new Date(0),
  withdrawnAt: null,
});
/** Shown in the editor in place of what only a run knows. */
const EXAMPLE = {
  input: {
    pullRequest: '‹number›' as unknown as number,
    revision: '‹commit›',
  },
  facts: {
    task: {} as OrderFacts['task'],
    capy: { name: '‹name of the Capy›' },
    branches: { baseBranch: '‹base branch›', branch: '‹branch of the task›' },
    causes: [
      said('human', '‹person›', '‹what they ask for now›'),
      said('reviewer', 'REV', '‹what REV asks for›'),
    ],
    humanRequests: [said('human', '‹person›', '‹what they asked for›')],
  },
};

const prompt: BlockType<CodePromptConfig> = {
  type: 'prompt',
  version: 3,
  title: 'Prompt',
  format: 2,
  look: { ...PROMPT, group: 'Repository' },
  description: 'Writes the order for a Capy that works on a repository.',
  takes: () => 'result',
  leads: 'a prompt leads only to a Capy',
  fields: [
    {
      kind: 'variants',
      key: 'order',
      label: 'Kind of work',
      options: (['implement', 'fix', 'review'] as const).map(value => ({
        value,
        label: NAMES[value],
        initial: TEXTS[value],
        fields: [
          ORDER_TEXT,
          ...(value === 'fix'
            ? [{ ...ORDER_TEXT, key: 'conflict', label: 'When it conflicts' }]
            : []),
        ],
      })),
    },
    SESSION,
  ],
  offers: [
    {
      title: NAMES.implement,
      description: 'A DEV changes a repository and opens a pull request.',
      config: { order: 'implement', ...TEXTS.implement, session: 'fresh' },
      then: {
        output: 'next',
        type: 'capy',
        version: 1,
        name: 'DEV',
        config: { role: 'developer', result: 'change' },
      },
    },
    {
      title: NAMES.review,
      description: 'A REV approves the pull request or asks for changes.',
      config: { order: 'review', ...TEXTS.review, session: 'continue' },
      then: {
        output: 'next',
        type: 'capy',
        version: 1,
        name: 'REV',
        config: { role: 'reviewer', result: 'review' },
      },
    },
    {
      title: NAMES.fix,
      description: 'An order for the DEV that is already in the workflow.',
      config: { order: 'fix', ...TEXTS.fix, session: 'continue' },
    },
  ],
  templates: config =>
    config.order === 'fix' ? [config.text, config.conflict] : [config.text],
  own: ({ order }): Record<string, VariableType> => {
    const developer = {
      assignment: 'string',
      branch: 'string',
      base_branch: 'string',
    } as const;
    switch (order) {
      case 'implement':
        return developer;
      case 'fix':
        return {
          people: 'string',
          disagreement: 'string',
          feedback: 'string',
          ...developer,
          pull_request: 'number',
        };
      default:
        return { people: 'string', pull_request: 'number', revision: 'string' };
    }
  },
  adds: (id, { blocks }): Addition[] => {
    const config = blocks[id].config as CodePromptConfig;
    const { parts, rules } = partsOf(config, EXAMPLE.input, EXAMPLE.facts, '');
    const named = templateVariables(config.text);
    return [
      ...parts.map(p => ({
        title: p.title,
        text: p.text,
        place: `order.${p.name}`,
        placed: named.includes(`order.${p.name}`),
      })),
      rules,
    ];
  },
  describe: (config, show = t => t) => [
    { label: 'Kind of work', value: NAMES[config.order] },
    {
      label: 'Session',
      value: SESSION.options.find(o => o.value === config.session)!.label,
    },
    { label: 'Order', value: show(config.text) },
    ...(config.order === 'fix'
      ? [{ label: 'When it conflicts', value: show(config.conflict) }]
      : []),
  ],
  config: configSchema,
  outputs: ({ order }) => outputsOf(order),
  needs: ({ order }) => needsOf(order),
  problems: (name, workflow) => [
    ...codeProblems(workflow),
    ...sessionProblems(name, workflow),
  ],
  repository: () => 'changes',
  step: (id, workflow) => {
    const { config: settings, next, title } = workflow.blocks[id];
    const config = settings as CodePromptConfig;
    return {
      ...CONTRACTS[config.order],
      id,
      title,
      requires: {
        capy: {
          role: workflow.blocks[next.next].config.role as string,
          repository: accessOf(config.order),
          ...limitsFrom(workflow.blocks[next.next].config),
        },
      },
      prepare: (input, facts) => {
        const system = (conflict: string) =>
          partsOf(config, input, facts, conflict);
        const conflict =
          config.order === 'fix'
            ? fillPart(workflow, config.conflict, facts, system(''))
            : '';
        return {
          prompt: fillOrder(workflow, config.text, facts, system(conflict)),
          revision: config.order === 'review' ? input.revision : null,
        };
      },
    };
  },
};
registerBlock(prompt);

import { z } from 'zod/v3';
import {
  exitsOf,
  givesReason,
  resultField,
  resultName,
  resultSchema,
  resultType,
  showAnswer,
} from '../../results';
import {
  CODE_VARIABLES,
  reasonBlockOf,
  resultBlockOf,
  TASK_VARIABLES,
  templateVariables,
} from '../../template';
import type { VariableType } from '../../variables';
import { type BlockType, choice, type WorkflowDefinition } from '../base';
import { registerBlock, changesRepository } from '../registry';
import { answerAdditions, answerStep } from './answerStep';
import { CHANGE, ORDER } from './facts';
import { describeLimits, LIMIT_FIELDS, limitSettings } from './limits';
import { CAPY, PROMPT } from './look';
import { placeProblems, sessionProblems } from './rules';

/** Any other work: the order is written in the workflow. */

const SESSION = choice('session', 'Session', {
  fresh: 'Fresh session',
  continue: 'Continue the session',
});
const ROLE = choice('role', 'Role', {
  developer: 'DEV',
  reviewer: 'REV',
  arbiter: 'ARB',
});
const label = (field: typeof SESSION, value: string) =>
  field.options.find(o => o.value === value)?.label ?? value;

const textPromptConfig = z
  .object({
    /** The order, with variables; see `template.ts`. */
    text: z.string().trim().min(1),
    session: z.enum(['fresh', 'continue']),
  })
  .strict();
export type TextPromptConfig = z.infer<typeof textPromptConfig>;

const answerCapyConfig = z
  .object({
    role: z.enum(['developer', 'reviewer', 'arbiter']),
    result: resultSchema,
    /**
     * It gets the repository of the task to read. Around a pull request
     * it always has the commit in question.
     */
    reads_repository: z.literal(true).optional(),
    ...limitSettings,
  })
  .strict();
export type AnswerCapyConfig = z.infer<typeof answerCapyConfig>;

/** Legacy workflows have variables of their own. */
function oldVariableProblems(
  name: string,
  workflow: WorkflowDefinition,
): string[] {
  const { blocks, format } = workflow;
  if (format === 2) return [];
  const known = [
    ...TASK_VARIABLES,
    ...(changesRepository(workflow) ? CODE_VARIABLES : []),
  ];
  const isAnswer = (id: string | undefined, withReason: boolean) => {
    const source = id && Object.hasOwn(blocks, id) ? blocks[id] : undefined;
    if (source?.type !== 'capy' || source.version !== 2) return false;
    return (
      !withReason || givesReason((source.config as AnswerCapyConfig).result)
    );
  };
  return templateVariables((blocks[name].config as TextPromptConfig).text)
    .filter(
      v =>
        !known.includes(v) &&
        !isAnswer(resultBlockOf(v), false) &&
        !isAnswer(reasonBlockOf(v), true),
    )
    .map(v => `${name}: unknown variable {{${v}}}`);
}

const prompt: BlockType<TextPromptConfig> = {
  type: 'prompt',
  version: 2,
  title: 'Prompt',
  look: { ...PROMPT, group: 'Capies' },
  description: 'Writes the order for a Capy.',
  takes: () => 'result',
  leads: 'a prompt leads only to a Capy',
  fields: [
    {
      kind: 'text',
      key: 'text',
      label: 'Order',
      lines: true,
      variables: true,
    },
    SESSION,
  ],
  offers: [
    {
      title: 'Prompt and Capy',
      description: 'An order in your own words and a Capy that does it.',
      name: 'Prompt',
      config: { text: '', session: 'continue' },
      then: {
        output: 'next',
        type: 'capy',
        version: 2,
        name: 'Capy',
        config: { role: 'developer', result: { type: 'text' } },
      },
    },
    {
      title: 'Prompt',
      description: 'Another order for a Capy that is already here.',
      config: { text: '', session: 'continue' },
    },
  ],
  templates: ({ text }) => [text],
  describe: ({ text, session }, show = t => t) => [
    { label: 'Order', value: show(text) },
    { label: 'Session', value: label(SESSION, session) },
  ],
  config: textPromptConfig,
  outputs: () => [
    { id: 'next', label: '', gives: ORDER.answer, required: true },
  ],
  // The Capy gets a checkout of the commit it is asked about.
  needs: (_config, workflow) => (changesRepository(workflow) ? [CHANGE] : []),
  problems: (name, workflow) => [
    ...sessionProblems(name, workflow),
    ...oldVariableProblems(name, workflow),
  ],
  adds: answerAdditions,
  step: answerStep,
};
registerBlock(prompt);

/** The result is a setting apart from the role. */
const capy: BlockType<AnswerCapyConfig> = {
  type: 'capy',
  version: 2,
  title: 'Capy',
  look: { ...CAPY, group: 'Capies' },
  description: 'A Capy of a herd does what the prompt before it says.',
  takes: () => ORDER.answer,
  follows: () => 'this Capy follows only the block “Prompt”',
  fields: [
    ROLE,
    resultField(
      'result',
      'Result',
      ['text', 'boolean', 'choice', 'number', 'json', 'tasks'],
      true,
    ),
    {
      kind: 'flag',
      key: 'reads_repository',
      label: 'Can read the repository of the task',
    },
    ...LIMIT_FIELDS,
  ],
  offers: [
    {
      title: 'Capy',
      description: 'Does what the prompt before it says.',
      config: { role: 'developer', result: { type: 'text' } },
    },
  ],
  describe: ({ role, result, reads_repository, ...limits }) => [
    { label: 'Role', value: label(ROLE, role) },
    { label: 'Result', value: resultName(result) },
    ...(reads_repository
      ? [{ label: 'Repository', value: 'Reads the repository' }]
      : []),
    ...describeLimits(limits),
  ],
  repository: ({ reads_repository }) =>
    reads_repository ? 'reads' : undefined,
  problems: placeProblems,
  only: ({ result }) => (result.type === 'tasks' ? 'planning' : undefined),
  config: answerCapyConfig,
  outputs: ({ result }) =>
    exitsOf(result).map(exit => ({
      ...exit,
      gives: 'result' as const,
      required: true,
    })),
  variables: ({ result }): Record<string, VariableType> => ({
    result: resultType(result),
    /** Of every round of the run. */
    results: `${resultType(result)}[]`,
    ...(givesReason(result)
      ? ({ reason: 'string', reasons: 'string[]' } as const)
      : {}),
  }),
  save: (previous, { value, reason }) => {
    const { results = [], reasons = [] } = previous as Record<string, any[]>;
    return {
      result: value,
      results: [...results, value],
      ...(reason ? { reason, reasons: [...reasons, reason] } : {}),
    };
  },
  shows: ({ result }, { value, reason }) => {
    const answer = showAnswer(result, value);
    return reason ? `${answer}\n${reason}` : answer;
  },
};
registerBlock(capy);

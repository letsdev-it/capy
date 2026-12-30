import { z } from 'zod/v3';
import { fillIn } from '../fill';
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
import type { HumanAnswer, StepDefinition } from '../types';
import { type BlockType, choice, type WorkflowDefinition } from './base';
import { registerBlock } from './registry';

const humanConfig = z
  .object({
    /** Shown to the person, with variables like a prompt. */
    question: z.string().trim().min(1),
    answer: resultSchema.refine(
      r => !['json', 'tasks'].includes(r.type) && !givesReason(r),
      'a person answers with yes or no, a choice, a text or a number',
    ),
    comment: z.enum(['none', 'optional']),
    /** The ways out that need a comment. */
    comment_required: z.array(z.string()).optional(),
    /** The role that is to answer, as a label; the operator when empty. */
    who: z.string().trim().min(1).max(60).optional(),
  })
  .strict()
  .superRefine(({ answer, comment, comment_required: required }, ctx) => {
    if (!required?.length) return;
    const issue = (message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (comment === 'none') issue('a required comment has to be allowed');
    const exits = exitsOf(answer).map(e => e.id);
    for (const id of required) {
      if (!exits.includes(id)) issue(`there is no answer ${id}`);
    }
  });
type HumanConfig = z.infer<typeof humanConfig>;

/** What the step gives for an answer, or why it cannot be taken. */
function readAnswer(
  { answer, comment: mode, comment_required: required = [] }: HumanConfig,
  { value, comment }: HumanAnswer,
  by: string | null,
):
  | { ok: true; output: Record<string, unknown> }
  | { ok: false; code: string; message: string } {
  const problem = checkValue(answer, value);
  if (problem) return { ok: false, code: 'invalid_answer', message: problem };
  const exit = exitOf(answer, value);
  const said = mode === 'none' ? '' : comment?.trim() ?? '';
  if (!said && required.includes(exit)) {
    return {
      ok: false,
      code: 'comment_required',
      message: 'this answer needs a comment',
    };
  }
  return {
    ok: true,
    output: { exit, value, ...(said ? { comment: said } : {}), by },
  };
}

const showOutput = (
  { answer }: HumanConfig,
  { value, comment }: Record<string, unknown>,
) => [showAnswer(answer, value), comment].filter(Boolean).join('\n');

/** Nobody has to be found for it, so it waits from the moment it is opened. */
function askStep(id: string, workflow: WorkflowDefinition): StepDefinition {
  const { config, title } = workflow.blocks[id];
  const settings = config as HumanConfig;
  return {
    id,
    order: 'ask',
    title,
    requires: { capy: null },
    inputSchema: z
      .object({
        pullRequest: z.number().optional(),
        /** The commit the answer is about, once there is one. */
        revision: z.string().optional(),
        /** The trigger that led here; the run goes on after it. */
        trigger: z.string().optional(),
      })
      .strict(),
    outputSchema: z.object({
      exit: z.string(),
      value: z.unknown(),
      comment: z.string().optional(),
      by: z.string().nullable(),
    }),
    evidenceLimitMs: 0,
    prepare: (_input, facts) => ({
      prompt: fillIn(workflow, settings.question, facts),
      revision: null,
    }),
    settle: () => ({ kind: 'running' }),
    opens: (_step, { now, ...facts }) => ({
      state: 'waiting_for_human',
      problem: null,
      problemDetail: null,
      question: fillIn(workflow, settings.question, facts),
      sealedAt: now,
    }),
    status: () => ({
      status: 'needs_human',
      reason: 'decision',
      on: `human:${settings.who ?? 'operator'}`,
    }),
    actions: () => ['answer'],
    retractable: true,
    overrules: true,
    said: output => ({
      source: 'block',
      author: title,
      content: showOutput(settings, output),
    }),
    question: step => ({
      text: step.question ?? settings.question,
      answer: settings.answer,
      comment: settings.comment !== 'none',
      commentRequired: settings.comment_required ?? [],
    }),
    readAnswer: (answer, by) => readAnswer(settings, answer, by),
  };
}

/** Asks a person and goes on with the answer. */
const human: BlockType<HumanConfig> = {
  type: 'human',
  version: 1,
  title: 'Human',
  description: 'Asks a person a question and waits for the answer.',
  takes: () => 'result',
  format: 2,
  look: {
    group: 'People',
    icon: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
    color: 'pink',
  },
  fields: [
    {
      kind: 'text',
      key: 'question',
      label: 'Question',
      lines: true,
      variables: true,
    },
    resultField(
      'answer',
      'Answer',
      ['boolean', 'choice', 'text', 'number'],
      false,
    ),
    choice('comment', 'Comment', { none: 'No comment', optional: 'Allowed' }),
    { kind: 'exits', key: 'comment_required', label: 'Comment required for' },
    {
      kind: 'text',
      key: 'who',
      label: 'Who answers',
      help: 'A label; the operator when empty',
      optional: true,
    },
  ],
  offers: [
    {
      title: 'Human',
      description: 'Asks a person a question and waits for the answer.',
      config: {
        question: '',
        answer: { type: 'boolean' },
        comment: 'optional',
      },
    },
  ],
  templates: ({ question }) => [question],
  describe: ({ question, answer, comment, who }, show = t => t) => [
    { label: 'Who', value: who ?? 'Operator' },
    { label: 'Question', value: show(question) },
    { label: 'Answer', value: resultName(answer) },
    ...(comment === 'none' ? [] : [{ label: 'Comment', value: 'Comment' }]),
  ],
  config: humanConfig,
  outputs: ({ answer }) =>
    exitsOf(answer).map(exit => ({
      ...exit,
      gives: 'result' as const,
      required: true,
    })),
  variables: ({ answer, comment }) => ({
    result: resultType(answer),
    /** Of every round of the run. */
    results: `${resultType(answer)}[]` as const,
    ...(comment === 'none'
      ? {}
      : ({ comment: 'string', comments: 'string[]' } as const)),
    answered_by: 'string',
  }),
  save: (previous, { value, comment, by }) => {
    const { results = [], comments = [] } = previous as Record<string, any[]>;
    return {
      result: value,
      results: [...results, value],
      // No comment this time is not the comment of the last round.
      ...(comment ? { comment } : {}),
      comments: comment ? [...comments, comment] : comments,
      answered_by: by,
    };
  },
  shows: showOutput,
  step: askStep,
};
registerBlock(human);

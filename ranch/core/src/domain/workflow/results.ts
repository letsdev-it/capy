import Ajv, { type ValidateFunction } from 'ajv';
import { z } from 'zod/v3';
import type { BlockField } from './blocks/base';
import {
  type Proposal,
  PROPOSAL_SCHEMA,
  proposalProblems,
} from './proposalForm';

/**
 * What a Capy is to give back. Every type is a short way to write a
 * JSON Schema, so all answers are checked in the same way. The answer is the
 * last message of the Capy, which works with every tool a herd may use.
 */

const optionId = z.string().regex(/^[a-z][a-z0-9_]*$/);

export const resultSchema = z.discriminatedUnion('type', [
  z
    .object({ type: z.literal('boolean'), reason: z.literal(true).optional() })
    .strict(),
  z
    .object({
      type: z.literal('choice'),
      options: z
        .array(z.object({ id: optionId, label: z.string().min(1) }).strict())
        .min(2)
        .refine(
          options => new Set(options.map(o => o.id)).size === options.length,
          'the ids of the options must differ',
        ),
      /** The Capy has to say why, in words. */
      reason: z.literal(true).optional(),
    })
    .strict(),
  z.object({ type: z.literal('text') }).strict(),
  z.object({ type: z.literal('number') }).strict(),
  z
    .object({
      type: z.literal('json'),
      schema: z.record(z.unknown()).superRefine((schema, ctx) => {
        try {
          compile(schema);
        } catch (error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `not a JSON Schema: ${(error as Error).message}`,
          });
        }
      }),
    })
    .strict(),
  /** How a goal is to be divided. */
  z.object({ type: z.literal('tasks') }).strict(),
]);
export type ResultConfig = z.infer<typeof resultSchema>;

function compile(schema: object): ValidateFunction {
  return new Ajv({ strict: false, logger: false }).compile(schema);
}

const RESULT_NAMES: Record<ResultConfig['type'], string> = {
  boolean: 'Yes or no',
  choice: 'A choice',
  text: 'Text',
  number: 'A number',
  json: 'JSON',
  tasks: 'A proposal of tasks',
};

const FIELDS: Record<ResultConfig['type'], BlockField[]> = {
  boolean: [],
  choice: [
    {
      kind: 'list',
      key: 'options',
      label: 'Options',
      add: 'Add an option',
      identity: 'id',
      item: [
        { kind: 'text', key: 'label', label: 'Label' },
        {
          kind: 'text',
          key: 'id',
          label: 'Value',
          help: 'What conditions compare with: small letters, digits and _',
        },
      ],
      initial: { id: 'option', label: '' },
    },
  ],
  text: [],
  number: [],
  json: [{ kind: 'json', key: 'schema', label: 'JSON Schema' }],
  tasks: [],
};
const INITIAL: Record<ResultConfig['type'], Record<string, unknown>> = {
  boolean: {},
  choice: {
    options: [
      { id: 'option_1', label: 'Option 1' },
      { id: 'option_2', label: 'Option 2' },
    ],
  },
  text: {},
  number: {},
  json: { schema: { type: 'object' } },
  tasks: {},
};

/** The form for a result; a block may leave out some of the types. */
export const resultField = (
  key: string,
  label: string,
  types: ResultConfig['type'][],
  reason: boolean,
): BlockField => ({
  kind: 'group',
  key,
  label,
  fields: [
    {
      kind: 'variants',
      key: 'type',
      label: 'Type',
      options: types.map(type => ({
        value: type,
        label: RESULT_NAMES[type],
        initial: INITIAL[type],
        fields: [
          ...FIELDS[type],
          ...(reason && (type === 'boolean' || type === 'choice')
            ? [
                {
                  kind: 'flag' as const,
                  key: 'reason',
                  label: 'Has to say why',
                },
              ]
            : []),
        ],
      })),
    },
  ],
});

export const resultName = (result: ResultConfig) =>
  result.type === 'choice'
    ? result.options.map(o => o.label).join(' / ')
    : RESULT_NAMES[result.type];

function schemaOf(result: ResultConfig): Record<string, unknown> {
  switch (result.type) {
    case 'boolean':
      return { type: 'boolean' };
    case 'choice':
      return { enum: result.options.map(o => o.id) };
    case 'text':
      return { type: 'string', minLength: 1 };
    case 'number':
      return { type: 'number' };
    case 'tasks':
      return PROPOSAL_SCHEMA;
    default:
      return result.schema;
  }
}

/** Whether the answer comes with a reason, as `{{reasons.<block>}}`. */
export const givesReason = (result: ResultConfig) =>
  'reason' in result && !!result.reason;

/** The ways out of a block: a yes or no and a choice branch by themselves. */
export function exitsOf(result: ResultConfig): { id: string; label: string }[] {
  if (result.type === 'boolean')
    return [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ];
  return result.type === 'choice'
    ? result.options
    : [{ id: 'done', label: '' }];
}

/** Why the value is not what was asked for; undefined when it is. */
export function checkValue(
  result: ResultConfig,
  value: unknown,
): string | undefined {
  if (result.type === 'tasks')
    return proposalProblems(value).join('; ') || undefined;
  const check = compile(schemaOf(result));
  return check(value)
    ? undefined
    : (check.errors ?? [])
        .map(e => `result${e.instancePath} ${e.message}`)
        .join('; ');
}

export function exitOf(result: ResultConfig, value: unknown): string {
  if (result.type === 'boolean') return value ? 'yes' : 'no';
  return result.type === 'choice' ? String(value) : 'done';
}

/** An answer as people read it. */
export function showAnswer(result: ResultConfig, value: unknown): string {
  if (result.type === 'boolean') return value ? 'Yes' : 'No';
  if (result.type === 'choice')
    return result.options.find(o => o.id === value)?.label ?? String(value);
  if (result.type === 'tasks') {
    const { summary, tasks } = value as Proposal;
    return [summary, ...tasks.map((t, i) => `${i + 1}. ${t.title}`)].join('\n');
  }
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/** Tells a Capy how to answer. */
export function answerRules(result: ResultConfig): string {
  const meaning =
    result.type === 'choice'
      ? `\nThe values mean:\n${result.options
          .map(o => `- "${o.id}": ${o.label}`)
          .join('\n')}`
      : '';
  return `When you are done, end with a final message that contains only one JSON code block:
\`\`\`json
{"result": <your answer>${
    givesReason(result) ? ', "reason": "<why, in a few sentences>"' : ''
  }}
\`\`\`
"result" has to match this JSON Schema: ${JSON.stringify(
    schemaOf(result),
  )}${meaning}
A program reads this message. Put nothing before or after the block, and keep it under 20000 characters.`;
}

export type Answer =
  | { ok: true; exit: string; value: unknown; reason?: string }
  | { ok: false; problem: string };

/** The last thing in a text that looks like the agreed form. */
function findResult(
  text: string,
): { result: unknown; reason?: unknown } | undefined {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map(
    m => m[1],
  );
  const braces = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  for (const candidate of [...blocks.reverse(), text, braces]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && 'result' in parsed)
        return parsed;
    } catch {
      // Not this one.
    }
  }
  return undefined;
}

export function readAnswer(
  result: ResultConfig,
  text: string | null | undefined,
): Answer {
  if (!text?.trim())
    return { ok: false, problem: 'there was no final message' };
  const found = findResult(text);
  if (!found) {
    return {
      ok: false,
      problem: 'the final message has no JSON of the form {"result": …}',
    };
  }
  const problem = checkValue(result, found.result);
  if (problem) return { ok: false, problem };
  const answer = {
    ok: true as const,
    exit: exitOf(result, found.result),
    value: found.result,
  };
  if (!givesReason(result)) return answer;
  return typeof found.reason === 'string' && found.reason.trim()
    ? { ...answer, reason: found.reason.trim() }
    : { ok: false, problem: 'there is no "reason"' };
}

export const resultType = ({
  type,
}: ResultConfig): 'boolean' | 'string' | 'number' | 'json' => {
  if (type === 'tasks') return 'json';
  return type === 'choice' || type === 'text' ? 'string' : type;
};

import { z } from 'zod/v3';
import { type BlockField, choice } from './blocks/base';

/** One comparison of a condition block, as it is stored and shown. */

const OPERATORS = {
  eq: '=',
  ne: '≠',
  lt: '<',
  lte: '≤',
  gt: '>',
  gte: '≥',
  /** An item of a list or a part of a text. */
  contains: 'contains',
} as const;
export type Operator = keyof typeof OPERATORS;

/** The form for a comparison. */
export const TEST_FIELDS: BlockField[] = [
  { kind: 'variable', key: 'left', label: 'Variable' },
  choice('op', 'Comparison', OPERATORS),
  { kind: 'value', key: 'right', label: 'Compared with' },
];
export const NEW_TEST = { left: '', op: 'eq', right: { value: '' } };

export const testSchema = z
  .object({
    /** A variable, e.g. `reviewer.rejections`. */
    left: z.string().min(1),
    op: z.enum(Object.keys(OPERATORS) as [Operator, ...Operator[]]),
    right: z.union([
      z
        .object({ value: z.union([z.string(), z.number(), z.boolean()]) })
        .strict(),
      z.object({ variable: z.string().min(1) }).strict(),
    ]),
  })
  .strict();
export type Test = z.infer<typeof testSchema>;

export function showTest(
  { left, op, right }: Test,
  show: (reference: string) => string = text => text,
): string {
  const other =
    'variable' in right ? show(right.variable) : JSON.stringify(right.value);
  return `${show(left)} ${OPERATORS[op]} ${other}`;
}

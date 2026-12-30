import { z } from 'zod/v3';
import type { CapyLimits } from '../../types';
import type { BlockField } from '../base';

/** Settings every Capy block has; none of them is needed. */

const SILENCE = {
  '5': '5 minutes',
  '15': '15 minutes',
  '30': '30 minutes',
  '60': '1 hour',
};
const WORK = {
  '30': '30 minutes',
  '60': '1 hour',
  '120': '2 hours',
  '240': '4 hours',
  '480': '8 hours',
};

/** To be spread into the settings of a Capy. */
export const limitSettings = {
  /** Minutes without a sign of life. */
  silence: z.enum(['5', '15', '30', '60']).optional(),
  /** Minutes of work of one attempt. */
  work: z.enum(['30', '60', '120', '240', '480']).optional(),
  budget_usd: z.number().positive().max(10_000).optional(),
  budget_tokens: z.number().int().positive().optional(),
};
const schema = z.object(limitSettings);
type LimitSettings = z.infer<typeof schema>;

const options = (from: Record<string, string>) =>
  Object.entries(from).map(([value, label]) => ({ value, label }));

export const LIMIT_FIELDS: BlockField[] = [
  {
    kind: 'choice',
    key: 'silence',
    label: 'Stuck after',
    help: 'Without a sign of life',
    none: 'As usual (15 minutes)',
    options: options(SILENCE),
  },
  {
    kind: 'choice',
    key: 'work',
    label: 'Work at most',
    help: 'Each attempt, without the time it waits',
    none: 'As usual (2 hours)',
    options: options(WORK),
  },
  {
    kind: 'number',
    key: 'budget_usd',
    label: 'Budget in USD',
    help: 'For all rounds of a run together; needs a model with a known price',
  },
  {
    kind: 'number',
    key: 'budget_tokens',
    label: 'Budget in tokens',
    help: 'For all rounds together, without reads from the cache',
  },
];

export const describeLimits = (c: LimitSettings) => [
  ...(c.silence ? [{ label: 'Stuck after', value: SILENCE[c.silence] }] : []),
  ...(c.work ? [{ label: 'Work at most', value: WORK[c.work] }] : []),
  ...(c.budget_usd ? [{ label: 'Budget', value: `$${c.budget_usd}` }] : []),
  ...(c.budget_tokens
    ? [{ label: 'Budget', value: `${c.budget_tokens} tokens` }]
    : []),
];

/** Nothing for a block without any, so that its steps stay as they were. */
export function limitsFrom(config: Record<string, unknown>): {
  limits?: CapyLimits;
} {
  const c = config as LimitSettings;
  const limits: CapyLimits = {
    ...(c.silence ? { silenceMs: Number(c.silence) * 60_000 } : {}),
    ...(c.work ? { workMs: Number(c.work) * 60_000 } : {}),
    ...(c.budget_usd ? { budgetUsd: c.budget_usd } : {}),
    ...(c.budget_tokens ? { budgetTokens: c.budget_tokens } : {}),
  };
  return Object.keys(limits).length ? { limits } : {};
}

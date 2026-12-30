import { z } from 'zod/v3';
import type { BlockType } from './base';
import { registerBlock } from './registry';

const config = z.object({ rounds: z.number().int().min(1).max(10) }).strict();

/**
 * Counts how often the run comes by. It makes loops safe: a way back through
 * the first two outputs can be taken only so many times. Conditions replaced
 * it in format 2.
 */
const limit: BlockType<z.infer<typeof config>> = {
  type: 'limit',
  version: 1,
  title: 'Limit',
  description: 'Lets a loop go on only for a number of rounds.',
  takes: () => 'result',
  format: 1,
  look: {
    group: 'Flow',
    icon: 'M15 1H9v2h6V1zm-4 13h2V8h-2v6zm8.03-6.61l1.42-1.42c-.43-.51-.9-.99-1.41-1.41l-1.42 1.42C16.07 4.74 14.12 4 12 4c-4.97 0-9 4.03-9 9s4.02 9 9 9 9-4.03 9-9c0-2.12-.74-4.07-1.97-5.61zM12 20c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z',
    color: 'teal',
  },
  fields: [],
  describe: ({ rounds }) => [{ label: 'Rounds', value: String(rounds) }],
  config,
  outputs: () =>
    [
      { id: 'below', label: 'Below the limit' },
      { id: 'reached', label: 'Limit reached' },
      { id: 'exceeded', label: 'Past the limit' },
    ].map(output => ({ ...output, gives: 'result' as const, required: true })),
  bounded: ['below', 'reached'],
  choose: ({ rounds }, { passes }) => {
    if (passes < rounds) return 'below';
    return passes === rounds ? 'reached' : 'exceeded';
  },
};
registerBlock(limit);

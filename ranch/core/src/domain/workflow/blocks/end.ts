import { z } from 'zod/v3';
import { type BlockType, choice, type EndStatus } from './base';
import { registerBlock } from './registry';

const NAMES = { done: 'Done', failed: 'Failed', canceled: 'Canceled' };

function end(
  version: number,
  statuses: [EndStatus, ...EndStatus[]],
): BlockType<{ status: EndStatus }> {
  return {
    type: 'end',
    version,
    title: 'End',
    description: 'Ends the task.',
    takes: () => 'result',
    look: {
      group: 'Flow',
      icon: 'M14.4 6L14 4H5v17h2v-7h5.6l.4 2h7V6z',
      color: 'grey',
    },
    fields: [
      choice(
        'status',
        'Status',
        Object.fromEntries(statuses.map(s => [s, NAMES[s]])),
      ),
    ],
    // Only the newest one is for new workflows.
    ...(statuses.includes('failed')
      ? {
          offers: [
            {
              title: 'End',
              description: 'Ends the task as done, failed or canceled.',
              name: 'Done',
              config: { status: 'done' },
            },
          ],
        }
      : {}),
    config: z.object({ status: z.enum(statuses) }).strict(),
    outputs: () => [],
    ends: ({ status }) => status,
  };
}

registerBlock(end(1, ['done', 'canceled']));
/** Tells a task that did not work out from one people gave up. */
registerBlock(end(2, ['done', 'failed', 'canceled']));

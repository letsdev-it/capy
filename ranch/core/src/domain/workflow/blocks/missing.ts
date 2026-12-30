import { z } from 'zod/v3';
import type { StepDefinition } from '../types';
import type { BlockType } from './base';

/**
 * Stands for a block whose type is not there now, e.g. because its plugin was
 * uninstalled. It keeps its place and its ways, so the workflow can be
 * read and drawn. It does nothing: a run waits in front of it.
 */

const anything = z.object({}).passthrough();

const step = (id: string, title: string): StepDefinition => ({
  id,
  order: 'missing',
  title,
  requires: { capy: null },
  inputSchema: anything,
  outputSchema: anything,
  evidenceLimitMs: 0,
  // One that was open when the block went stays as it was.
  status: () => ({
    status: 'needs_human',
    reason: 'block',
    on: 'human:operator',
  }),
  actions: () => [],
  prepare: () => {
    throw new Error(`The block ${id} is missing`);
  },
  settle: () => ({ kind: 'running' }),
});

export const missingBlock = (type: string, version: number): BlockType => ({
  type,
  version,
  title: 'Missing block',
  description: 'Its plugin is not installed.',
  takes: () => 'result',
  look: {
    group: '',
    icon: 'M11.07 12.85c.77-1.39 2.25-2.21 3.11-3.44.91-1.29.4-3.7-2.18-3.7-1.69 0-2.52 1.28-2.87 2.34L6.54 6.96C7.25 4.83 9.18 3 11.99 3c2.35 0 3.96 1.07 4.78 2.41.7 1.15 1.11 3.3.03 4.9-1.2 1.77-2.35 2.31-2.97 3.45-.25.46-.35.76-.35 2.24h-2.89c-.01-.78-.13-2.05.48-3.15zM14 20c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2z',
    color: 'grey',
  },
  fields: [],
  config: anything,
  describe: () => [{ label: 'Block', value: `${type}, version ${version}` }],
  // Its real ones are not known; see `outputsOfBlock`.
  outputs: () => [],
  step: (id, { blocks }) => step(id, blocks[id].title),
});

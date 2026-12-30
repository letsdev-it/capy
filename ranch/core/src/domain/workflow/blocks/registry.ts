import type { WorkflowBlock, WorkflowDefinition } from '../definition';
import { missingBlock } from './missing';
import type { BlockEvent, BlockOutput, BlockType } from './base';

/**
 * The blocks there are. It starts empty: each block adds itself when
 * its file is loaded, and a plugin may add more. A stored workflow names the
 * type and version, so those can be taken once.
 */
const registered = new Map<string, BlockType>();
const key = (type: string, version: number) => `${type}@${version}`;

export function registerBlock<Config>(block: BlockType<Config>): void {
  const name = key(block.type, block.version);
  if (registered.has(name)) throw new Error(`Block ${name} is already there`);
  registered.set(name, block);
}

export const blockTypes = (): BlockType[] => [...registered.values()];

export const blockType = (type: string, version: number) =>
  registered.get(key(type, version));

const missing = new Map<string, BlockType>();

export const isMissing = ({
  type,
  version,
}: Pick<WorkflowBlock, 'type' | 'version'>) => !blockType(type, version);

/** Blocks that are not there now, by their ids. */
export const missingIn = ({ blocks }: Pick<WorkflowDefinition, 'blocks'>) =>
  Object.keys(blocks).filter(id => isMissing(blocks[id]));

/** The type of a block, or what stands for one that is missing. */
export function typeOf({ type, version }: WorkflowBlock): BlockType {
  const known = blockType(type, version);
  if (known) return known;
  const name = key(type, version);
  if (!missing.has(name)) missing.set(name, missingBlock(type, version));
  return missing.get(name)!;
}

export const outputsOfBlock = (block: WorkflowBlock): BlockOutput[] =>
  isMissing(block)
    ? // All that is known are the ways that somebody has led on.
      Object.keys(block.next).map(id => ({
        id,
        label: id === 'next' ? '' : id,
        gives: 'result',
        required: false,
      }))
    : typeOf(block).outputs(block.config);

const usesOf = ({ blocks }: Pick<WorkflowDefinition, 'blocks'>) =>
  Object.values(blocks).map(b => typeOf(b).repository?.(b.config));

/** Whether tasks of the workflow have a repository. */
export const usesRepository = (workflow: Pick<WorkflowDefinition, 'blocks'>) =>
  usesOf(workflow).some(use => use !== undefined);

/** Whether they change it, so that the run is about a pull request. */
export const changesRepository = (
  workflow: Pick<WorkflowDefinition, 'blocks'>,
) => usesOf(workflow).includes('changes');

/** Everything triggers can respond to, by the blocks that bring it. */
export const events = (): Map<string, BlockEvent> =>
  new Map(blockTypes().flatMap(b => Object.entries(b.events ?? {})));

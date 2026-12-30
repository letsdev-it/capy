/**
 * Loads the blocks that come with Capy, each of which registers itself. The
 * files are named here only because bundling needs that; nothing else about
 * them is known here, and leaving one out just means it is not there.
 */
import './approveTasks';
import './capy';
import './condition';
import './end';
import './httpRequest';
import './human';
import './limit';
import './signal';

export type { BlockType } from './base';
export {
  changesRepository,
  blockType,
  blockTypes,
  events,
  isMissing,
  missingIn,
  outputsOfBlock,
  registerBlock,
  typeOf,
  usesRepository,
} from './registry';

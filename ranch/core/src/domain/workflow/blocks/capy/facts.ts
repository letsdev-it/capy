import type { RepositoryAccess } from '../../types';
import { SAID } from '../base';

/** What the blocks of this set tell each other about the run. */

/** There is a commit to look at. */
export const CHANGE = 'a change';
/** DEV and REV can still work on it. */
export const OPEN = 'an open pull request';

export const ORDER = {
  change: 'order:change',
  review: 'order:review',
  answer: 'order:answer',
} as const;

type CodeOrder = 'implement' | 'fix' | 'review';

/** What comes out of an order for work on a repository. */
export const outputsOf = (order: CodeOrder) => [
  {
    id: 'next',
    label: '',
    gives: order === 'review' ? ORDER.review : ORDER.change,
    required: true,
  },
];
export const needsOf = (order: CodeOrder) =>
  ({ implement: [], review: [OPEN], fix: [OPEN, SAID] }[order]);
/** What its Capy may do with the repository. */
export const accessOf = (order: CodeOrder): RepositoryAccess =>
  order === 'review' ? 'review' : 'change';

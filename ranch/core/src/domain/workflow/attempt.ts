import type { BoardExecution } from '../board/types';
import type { Settlement } from './types';

/** What every step makes of an attempt that did not succeed. */
export function unfinished(execution: BoardExecution): Settlement | undefined {
  switch (execution.state) {
    case 'pending':
    case 'running':
      return { kind: 'running' };
    case 'failed':
    case 'interrupted':
      return {
        kind: 'problem',
        problem: execution.stopped ?? execution.state,
        detail: execution.error,
      };
    default:
      return undefined;
  }
}

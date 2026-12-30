import type { Task } from '../board/types';
import { typeOf } from './blocks/registry';
import type { WorkflowBlock, WorkflowDefinition } from './definition';
import type { WorkflowStep } from './types';
import { type RunFacts, type Scope, workerOf } from './variables';

/** Which way out of its block a step took; undefined when it took none. */
function exitOf(step: WorkflowStep): string | undefined {
  const output = step.output ?? {};
  // A verdict about a commit that was no longer the head leads nowhere.
  if (step.state !== 'completed' || output.outdated) return undefined;
  const exit = output.exit ?? output.verdict ?? output.result;
  return exit === undefined ? undefined : String(exit);
}

/** What conditions may ask about besides the steps. */
export type RunContext = { task?: Task; run?: RunFacts };

/** Called for every block that chooses a way, with what is known then. */
type OnChoice = (
  stepId: string,
  block: string,
  scope: Scope,
  exit: string,
) => void;

/**
 * The blocks each step led to: limits and conditions on the way and, last,
 * where the way ends. Those have no steps of their own, so where they led is
 * worked out from the steps every time and cannot disagree with them.
 * Conditions see the variables as they were then. For limits an approval ends
 * a dispute, so the next one is counted from the beginning.
 */
export function waysOf(
  { blocks, constants }: Pick<WorkflowDefinition, 'blocks' | 'constants'>,
  steps: readonly WorkflowStep[],
  context: RunContext = {},
  onChoice?: OnChoice,
): Map<string, string[]> {
  const ways = new Map<string, string[]>();
  const given = new Map<string, Record<string, unknown>>();
  const scope: Scope = { blocks, constants, ...context, given };
  let passes: Record<string, number> = {};
  for (const step of steps) {
    const worker = workerOf({ blocks }, step);
    if (step.variables) given.set(worker, step.variables);
    const exit = exitOf(step);
    if (exit === undefined) continue;
    if (step.output?.verdict === 'approved') passes = {};
    let to: string | undefined = blocks[worker].next[exit];
    const way: string[] = [];
    while (to) {
      way.push(to);
      const block: WorkflowBlock = blocks[to];
      const { choose } = typeOf(block);
      if (!choose) break;
      passes[to] = (passes[to] ?? 0) + 1;
      const side = choose(block.config, { scope, passes: passes[to] });
      onChoice?.(step.id, to, scope, side);
      to = block.next[side];
    }
    ways.set(step.id, way);
  }
  return ways;
}

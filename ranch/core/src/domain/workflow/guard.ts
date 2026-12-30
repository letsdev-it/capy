import type { WorkflowDefinition } from './definition';
import { type RunContext, waysOf } from './route';
import type { WorkflowStep } from './types';
import { workerOf } from './variables';

/**
 * Keeps a run from going round for ever. Every block has a number of
 * times a run may come by. It is counted here from the steps and not from
 * variables, which a block may start anew. When a person lets the run go on,
 * all blocks are counted from that step again, or the next one in the same
 * loop would stop it at once.
 */

export const DEFAULT_PASSES = 10;

/** The block that would be passed too often if this step were opened. */
export function overPassed(
  definition: WorkflowDefinition,
  steps: readonly WorkflowStep[],
  /** The prompt block of the step. */
  next: string,
  context: RunContext,
): { block: string; passes: number } | undefined {
  if (definition.format !== 2) return undefined;
  const { blocks } = definition;
  const since = Math.max(
    0,
    steps.findLastIndex(s => !!s.allowedAt),
  );
  const counted = steps.slice(since);
  const ways = waysOf(definition, steps, context);
  // A step nobody was ordered to do was not a pass.
  const ordered = counted.filter(s => s.sealedAt);
  const worker = workerOf(definition, { definition: next });
  const last = steps.at(-1);
  const way = (last && ways.get(last.id)) ?? [];
  // It may be opened for another reason than the way of the last step.
  const between = way.at(-1) === next ? way.slice(0, -1) : [];
  const passes: [block: string, passes: number][] = [
    ...between.map((id): [string, number] => [
      id,
      counted.filter(s => ways.get(s.id)?.includes(id)).length,
    ]),
    [next, ordered.filter(s => s.definition === next).length + 1],
    [
      worker,
      ordered.filter(s => workerOf(definition, s) === worker).length + 1,
    ],
  ];
  const over = passes.find(
    ([id, count]) => count > (blocks[id].max_passes ?? DEFAULT_PASSES),
  );
  return over && { block: over[0], passes: over[1] - 1 };
}

import { typeOf } from './blocks/registry';
import type { WorkflowDefinition } from './definition';
import type { StepDefinition } from './types';

/** The steps of a workflow, as its blocks describe them. */
export const stepDefinitions = (
  workflow: WorkflowDefinition,
): Record<string, StepDefinition> =>
  Object.fromEntries(
    Object.entries(workflow.blocks).flatMap(([id, block]) => {
      const step = typeOf(block).step?.(id, workflow);
      return step ? [[id, step]] : [];
    }),
  );

/** How the task ends in the blocks where it does. */
export const endsOf = ({ blocks }: Pick<WorkflowDefinition, 'blocks'>) =>
  Object.fromEntries(
    Object.entries(blocks).flatMap(([id, block]) => {
      const status = typeOf(block).ends?.(block.config);
      return status ? [[id, status]] : [];
    }),
  );

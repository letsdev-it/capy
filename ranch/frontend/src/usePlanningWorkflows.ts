import { useCapyData } from './useCapyData';
import type { WorkflowView } from './workflowTypes';

export function usePlanningWorkflows(enabled: boolean) {
  const { value } = useCapyData<{ workflows: WorkflowView[] }>(
    enabled ? '/workflows' : undefined,
  );
  return (
    value?.workflows.filter(workflow => workflow.kind === 'planning') ?? []
  );
}

import type { RootConfigService } from '@backstage/backend-plugin-api';
import type { WorkflowLimits } from '@letsdev-it/capy-ranch-core';

const KEY = 'capy.workflows.maxParallel';

/** How many runs of each workflow may go on at once. */
export function readWorkflowLimits(
  config: RootConfigService,
): WorkflowLimits | undefined {
  const limits = config.getOptionalConfig(KEY);
  if (!limits) return undefined;
  return Object.fromEntries(
    limits.keys().map(id => {
      const limit = limits.getNumber(id);
      if (!Number.isInteger(limit) || limit < 1)
        throw new Error(`${KEY}.${id} must be a whole number of at least 1`);
      return [id, limit];
    }),
  );
}

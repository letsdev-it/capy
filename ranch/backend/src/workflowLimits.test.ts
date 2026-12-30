import { mockServices } from '@backstage/backend-test-utils';
import { readWorkflowLimits } from './workflowLimits';

const read = (maxParallel?: object) =>
  readWorkflowLimits(
    mockServices.rootConfig({
      data: { capy: { workflows: maxParallel ? { maxParallel } : {} } } as any,
    }),
  );

describe('readWorkflowLimits', () => {
  it('reads a limit for each workflow', () => {
    expect(read()).toBeUndefined();
    expect(read({ default: 3, development: 8 })).toEqual({
      default: 3,
      development: 8,
    });
  });

  it.each([0, -1, 1.5])('refuses %s', limit => {
    expect(() => read({ development: limit })).toThrow(
      'capy.workflows.maxParallel.development',
    );
  });
});

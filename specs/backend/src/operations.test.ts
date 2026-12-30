import { mockCredentials, mockServices } from '@backstage/backend-test-utils';
import type { ActionsRegistryService } from '@backstage/backend-plugin-api/alpha';
import type { Session } from '@letsdev-it/capy-specs-core';
import { operations } from './operations';

it('uses the same caller and input validation for registered document and planning actions', async () => {
  const user = 'user:default/ada';
  const entityRef = 'component:default/shop';
  const revision = 'b'.repeat(40);
  const path = 'returns.md';
  const session: Session = {
    user,
    resolve: async ref => ({
      entityRef: ref,
      source: {
        host: 'example.org',
        repo: 'acme/shop',
        branch: 'main',
        directory: 'docs',
      },
      writable: false,
      canPlan: true,
    }),
    links: { list: jest.fn(), record: jest.fn() },
    plan: jest.fn(async () => ({ goalId: 'goal-1' })),
    provider: () => ({
      snapshot: async () => ({ branch: 'main', revision, files: [path] }),
      read: async () => '14 days',
      history: async () => [],
      pulls: async () => [],
      propose: jest.fn(),
    }),
  };
  const start = jest.fn(() => session);
  const credentials = mockCredentials.user(user);
  const logger = mockServices.logger.mock();
  const register = jest.fn();
  operations({ register }, mockServices.httpAuth.mock(), start);
  const registered = new Map<
    string,
    Parameters<ActionsRegistryService['register']>[0]
  >(register.mock.calls.map(([spec]) => [spec.name, spec]));
  expect(registered.size).toBe(10);
  const invoke = (name: string, input: Record<string, unknown>) =>
    registered
      .get(name)!
      .action({ input, credentials, logger, secrets: undefined });
  await expect(
    invoke('read-document', { entityRef, revision, path }),
  ).resolves.toEqual({ output: { content: '14 days' } });
  expect(start).toHaveBeenCalledWith(credentials);
  const request = {
    entityRef,
    path,
    revision,
    title: 'Returns',
    requestId: 'request-01',
  };
  await expect(
    invoke('propose-change', { ...request, content: '30 days' }),
  ).rejects.toMatchObject({ name: 'NotAllowedError' });
  await expect(
    invoke('plan-goal', { ...request, repo: 'other/repo' }),
  ).rejects.toMatchObject({ name: 'InputError' });
  expect(session.plan).not.toHaveBeenCalled();
  await expect(invoke('plan-goal', request)).resolves.toEqual({
    output: { goalId: 'goal-1' },
  });
  expect(session.links.record).toHaveBeenCalledWith(
    entityRef,
    expect.objectContaining({ goalId: 'goal-1', revision }),
  );
});

import { githubRuntime } from './githubRuntime';
import type { GitRuntime } from '@letsdev-it/capy-node';
import type { GithubApps } from '../githubApps';

describe('GitHub runtime routing', () => {
  it('routes credentials by repository and rejects ambiguous or unmatched repositories', async () => {
    const calls: string[] = [];
    const runtime = (name: string): GitRuntime => ({
      repositories: [`org/${name}`],
      reader: { check: jest.fn(), approvedReview: jest.fn() },
      apps: {
        token: async (role: string, repo: string) => {
          calls.push(`${name}:${role}:${repo}`);
          return {
            token: name,
            expiresAt: '',
            repo,
            scope: 'repository',
            permissions: {},
          };
        },
        reviewerBotLogin: async () => `${name}[bot]`,
      } as unknown as GithubApps,
    });
    let git = [runtime('one'), runtime('two')];
    const routed = githubRuntime(() => git);
    await expect(
      routed.apps.token('developer', 'org/one'),
    ).resolves.toMatchObject({ token: 'one' });
    await expect(
      routed.apps.token('reviewer', 'org/two'),
    ).resolves.toMatchObject({ token: 'two' });
    expect(calls).toEqual(['one:developer:org/one', 'two:reviewer:org/two']);
    await expect(
      Promise.resolve().then(() => routed.apps.token('developer', 'org/three')),
    ).rejects.toThrow('is not configured');
    git = [runtime('one'), { ...runtime('two'), repositories: ['org/one'] }];
    await expect(
      Promise.resolve().then(() => routed.apps.token('developer', 'org/one')),
    ).rejects.toThrow('matches multiple');
  });
});

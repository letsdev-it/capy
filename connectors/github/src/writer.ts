import { z } from 'zod/v3';
import { githubRepo, type GitWriter } from '@letsdev-it/capy-node';

const pullRequest = z.object({ state: z.enum(['open', 'closed']) });

/**
 * The changes the centrala makes at GitHub by itself, with the identity
 * of the developer App, which opened the pull requests. It cannot merge,
 * approve or push: nothing here asks for that.
 */
export class GithubWriter implements GitWriter {
  constructor(
    private readonly token: (repo: string) => Promise<string>,
    private readonly request = fetch,
  ) {}

  private async call(
    method: 'GET' | 'PATCH' | 'POST',
    repo: string,
    path: string,
    body?: object,
  ): Promise<unknown> {
    const slug = githubRepo(repo);
    if (!slug) throw new Error('Invalid GitHub repository');
    const response = await this.request(
      `https://api.github.com/repos/${slug}${path}`,
      {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          Accept: 'application/vnd.github+json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${await this.token(slug)}`,
        },
      },
    );
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return response.json();
  }

  async closePullRequest(repo: string, number: number, why: string) {
    const path = `/pulls/${number}`;
    const { state } = pullRequest.parse(await this.call('GET', repo, path));
    // Somebody was faster, or the last attempt got this far.
    if (state === 'closed') return;
    await this.comment(repo, number, why);
    await this.call('PATCH', repo, path, { state: 'closed' });
  }

  async comment(repo: string, number: number, text: string) {
    await this.call('POST', repo, `/issues/${number}/comments`, { body: text });
  }
}

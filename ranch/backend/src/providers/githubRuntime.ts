import type { GitRuntime } from '@letsdev-it/capy-node';
import {
  githubRepo,
  GithubAppError,
  ROLE_PERMISSIONS,
  type GithubAppRole,
  type GithubPermissions,
} from '@letsdev-it/capy-node';

/** Routes each repository to exactly one configured Git runtime. */
class RoutedGithubApps {
  constructor(private readonly getGit: () => GitRuntime[]) {}
  private matches(repo: string) {
    const slug = githubRepo(repo);
    if (!slug) return [];
    return this.getGit().filter(
      g =>
        !g.repositories.length ||
        g.repositories.some(r => githubRepo(r) === slug),
    );
  }
  supports(repo: string) {
    return this.matches(repo).length === 1;
  }
  runtime(repo: string) {
    const slug = githubRepo(repo);
    if (!slug) throw new GithubAppError('Invalid GitHub repository');
    const matches = this.matches(repo);
    if (matches.length !== 1)
      throw new GithubAppError(
        matches.length
          ? `GitHub repository ${slug} matches multiple Git configurations`
          : `GitHub repository ${slug} is not configured`,
      );
    return matches[0];
  }
  token(
    role: GithubAppRole,
    repo: string,
    permissions: GithubPermissions = ROLE_PERMISSIONS[role],
  ) {
    return this.runtime(repo).apps.token(role, repo, permissions);
  }
  reviewerBotLogin() {
    const candidates = this.getGit();
    if (candidates.length !== 1)
      return Promise.reject(
        new GithubAppError(
          'Reviewer identity requires a repository-specific Git configuration',
        ),
      );
    return candidates[0].apps.reviewerBotLogin();
  }
}

export function githubRuntime(getGit: () => GitRuntime[]) {
  return { apps: new RoutedGithubApps(getGit) };
}

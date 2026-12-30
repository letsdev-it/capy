const repository = /^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i;

/** Accept a GitHub owner/repo or a canonical GitHub clone URL. */
export function githubRepo(value: string) {
  const slug = value
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '');
  if (!repository.test(slug) || /\/(?:\.|\.\.)$/.test(slug)) return undefined;
  return slug.toLowerCase();
}

/**
 * GitHub App identities: the centrala reads, DEV publishes, REV reviews.
 * Private keys stay in the centrala; it issues installation tokens with
 * explicit permissions. DEV and REV tokens are limited to exactly one
 * repository; the read-only centrala token covers the whole installation.
 */
export type GithubAppRole = 'centrala' | 'developer' | 'reviewer';
export const GITHUB_APP_ROLES: GithubAppRole[] = [
  'centrala',
  'developer',
  'reviewer',
];

export type Access = 'read' | 'write';
export type GithubPermissions = Partial<
  Record<'contents' | 'pull_requests' | 'checks' | 'statuses', Access>
>;

/** What each role may ask for; requests are narrowed further per operation. */
export const ROLE_PERMISSIONS: Record<GithubAppRole, GithubPermissions> = {
  centrala: {
    contents: 'read',
    pull_requests: 'read',
    checks: 'read',
    statuses: 'read',
  },
  developer: {
    contents: 'write',
    pull_requests: 'write',
    checks: 'read',
    statuses: 'read',
  },
  reviewer: { contents: 'read', pull_requests: 'write' },
};

/** Which repositories a role's token covers. */
export const ROLE_SCOPE: Record<GithubAppRole, 'installation' | 'repository'> =
  {
    centrala: 'installation',
    developer: 'repository',
    reviewer: 'repository',
  };

export type InstallationToken = {
  token: string;
  expiresAt: string;
  /** The repository asked for; the token covers only it unless scope is installation. */
  repo: string;
  scope: 'installation' | 'repository';
  permissions: GithubPermissions;
};

/** A readable, secret-free failure of App authentication or token issuance. */
export class GithubAppError extends Error {
  name = 'GithubAppError';
}

export interface GitCredentials {
  token(
    role: GithubAppRole,
    repo: string,
    permissions?: GithubPermissions,
  ): Promise<InstallationToken>;
  reviewerBotLogin(): Promise<string | undefined>;
}

export type GitDevCheck = {
  state: 'missing' | 'draft' | 'open' | 'closed' | 'ready' | 'unavailable';
  checkedAt: string;
  branchState?: 'published' | 'missing' | 'unavailable';
  branchSha?: string;
  pr?: { url: string; number: number; sha: string; merged?: boolean };
  error?: string;
};

export type GitDevBranches = { baseBranch: string; branch: string };
export type GitReviewSnapshot = {
  decision: 'approved' | 'pending' | 'changes_requested' | 'unknown';
  reviewers: { name: string; state: string }[];
  checks: { name: string; state: string; url?: string }[];
  /** CI has more to do, though every check known so far may have ended. */
  checksRunning?: boolean;
  requests: { id: string; author: string; feedback: string }[];
  /** Whether the PR merges cleanly into its base; providers may not know yet. */
  mergeable?: 'mergeable' | 'conflicting' | 'unknown';
};
export type GitPullRequest = NonNullable<GitDevCheck['pr']>;

export interface GitReader {
  developerResponse?(
    repo: string,
    pr: GitPullRequest,
    since: Date,
    until?: Date,
    name?: string,
  ): Promise<string | undefined>;
  reviewSnapshot?(repo: string, pr: GitPullRequest): Promise<GitReviewSnapshot>;
  check(repo: string, dev: GitDevBranches): Promise<GitDevCheck>;
  /** The last commit of a branch; undefined when there is no such branch. */
  head?(repo: string, branch: string): Promise<string | undefined>;
  reviewerRequest?(
    repo: string,
    pr: GitPullRequest,
    login: string,
    name: string,
    since: Date,
  ): Promise<{ id: string; feedback: string } | undefined>;
  approvedReview(
    repo: string,
    pr: GitPullRequest,
    login: string,
    name: string,
    since: Date,
  ): Promise<number | undefined>;
}
/** The few changes the centrala makes at a provider by itself. */
export interface GitWriter {
  /** Closes a pull request that is still open, with a comment that says why. */
  closePullRequest(repo: string, number: number, why: string): Promise<void>;
  comment(repo: string, number: number, text: string): Promise<void>;
}
export const fullCommitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

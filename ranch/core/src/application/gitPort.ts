import type { GitCredentials, GitReader, GitWriter } from '@letsdev-it/capy-core';

export type {
  GitDevBranches,
  GitDevCheck,
  GitPullRequest,
  GitReviewSnapshot,
} from '@letsdev-it/capy-core';

/** What `Reviews` reads from a Git provider; the same contract as `GitRuntime`. */
export type GitReaderPort = GitReader;

/** A part of `GitRuntime`: the real runtime satisfies it as it is. */
export interface GitPort {
  reader: GitReaderPort;
  writer?: GitWriter;
  apps: Pick<GitCredentials, 'reviewerBotLogin'>;
}

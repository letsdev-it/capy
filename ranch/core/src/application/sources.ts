import type { Knex } from 'knex';
import { missingSources, type RunSource, setSource } from '../domain';
import { fullCommitId } from '@letsdev-it/capy-core';
import { readBoard } from '../store/read';
import type { ForemanInbox } from './foremanInbox';
import type { GitPort } from './gitPort';

/**
 * Asks the Git provider which commit a run that only reads a repository looks
 * at. It is asked again until there is an answer; the reason stands on
 * the task in the meantime.
 */
export class Sources {
  constructor(
    private readonly options: {
      knex: Knex;
      inbox: ForemanInbox;
      git: (repo: string) => GitPort;
    },
  ) {}

  async drain(): Promise<void> {
    const { knex, inbox } = this.options;
    for (const wanted of missingSources(await readBoard(knex))) {
      const source = await this.find(wanted.repo, wanted.branch);
      if (source.problem && source.problem === wanted.problem) continue;
      await inbox.submit(b => setSource(b, { runId: wanted.runId, source }));
    }
  }

  private async find(repo: string, branch: string): Promise<RunSource> {
    try {
      const { reader } = this.options.git(repo);
      if (!reader.head)
        return { problem: 'The provider of the repository cannot say it' };
      const revision = await reader.head(repo, branch);
      if (!revision)
        return { problem: `${repo} has no branch ${branch}, or it is hidden` };
      return fullCommitId.test(revision)
        ? { revision }
        : { problem: `The provider gave no full commit of ${branch}` };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { problem: reason.slice(0, 1000) };
    }
  }
}

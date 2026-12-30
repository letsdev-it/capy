import type { Knex } from 'knex';
import { type Cleanup, finishCleanup, pendingCleanups } from '../domain';
import { readBoard } from '../store/read';
import type { ForemanInbox } from './foremanInbox';
import type { GitPort } from './gitPort';

/**
 * Cleans up after restarts: closes the pull request of an old run and
 * later names the one that replaced it. Each step is recorded once it worked,
 * so a provider that does not answer is simply asked again.
 */
export class Cleanups {
  /** What was last wrong with a run, to say it once. */
  private readonly failing = new Map<string, string>();

  constructor(
    private readonly options: {
      knex: Knex;
      inbox: ForemanInbox;
      git: (repo: string) => GitPort;
      warn: (message: string) => void;
    },
  ) {}

  async drain() {
    const { knex, inbox, warn } = this.options;
    for (const cleanup of pendingCleanups(await readBoard(knex))) {
      const { id } = cleanup.run;
      try {
        await this.carryOut(cleanup);
        await inbox.submit(board => finishCleanup(board, cleanup));
        this.failing.delete(id);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (this.failing.get(id) !== reason) {
          warn(
            `Pull request #${cleanup.number} of ${cleanup.repo} could not be cleaned up: ${reason}`,
          );
        }
        this.failing.set(id, reason);
      }
    }
  }

  private async carryOut({ repo, number, action, replacedBy }: Cleanup) {
    if (action === 'drop') return;
    const { writer } = this.options.git(repo);
    if (!writer) throw new Error('the Git integration cannot write');
    if (action === 'close') {
      await writer.closePullRequest(
        repo,
        number,
        'Closed by Capy: the task was restarted from the beginning. The branch stays, and the next pull request will be linked here.',
      );
    } else {
      await writer.comment(repo, number, `Replaced by #${replacedBy}.`);
    }
  }
}

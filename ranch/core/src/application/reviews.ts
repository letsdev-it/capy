import type { Knex } from 'knex';
import {
  observeTask,
  type PullRequestObservation,
  refreshReadiness,
} from '../domain';
import { readBoard } from '../store/read';
import type { ForemanInbox } from './foremanInbox';
import type { GitPort } from './gitPort';
import { isObservable, observePullRequest } from './pullRequests';
import { Steps } from '../telemetry/steps';
import type { Telemetry } from '../telemetry/telemetry';

export type ReviewsOptions = {
  knex: Knex;
  inbox: ForemanInbox;
  /** The Git provider of a repository. */
  git: (repo: string) => GitPort;
  /** Pushes the desired state to the host of the herd (given by the host). */
  notify: (herd: string) => Promise<void>;
  warn: (message: string) => void;
  telemetry?: Pick<Telemetry, 'integration'>;
};

/**
 * Reads what the Git provider shows about open tasks and hands it to
 * the Ranch Foreman as facts. It decides nothing: the workflow does. Repeating a reading is
 * harmless, so a lost event only delays the work until the next one.
 */
export class Reviews {
  /** What was last wrong with the readings of a task, to say it once. */
  private readonly unclear = new Map<string, string>();

  constructor(private readonly options: ReviewsOptions) {}

  async poll() {
    const { knex, inbox, git, notify, warn, telemetry } = this.options;
    const board = await readBoard(knex);
    for (const task of board.tasks) {
      if (!isObservable(board, task)) continue;
      const steps = new Steps();
      try {
        const observation = await observePullRequest(git, board, task, steps);
        this.report(task.id, observation);
        const result = await inbox.submit(
          b =>
            observeTask(b, {
              taskId: task.id,
              version: task.version,
              observation,
            }),
          undefined,
          { steps: steps.all },
        );
        if (!result.ok) continue;
        const ended = result.changes.assignments.filter(a => a.endedAt);
        for (const herd of new Set(ended.map(a => a.herd))) await notify(herd);
      } catch (error) {
        warn(`Board observation failed for ${task.id}: ${error}`);
      } finally {
        telemetry?.integration(task.id, 'git.observe_pull_request', steps.all);
      }
    }
  }

  private report(taskId: string, observation: PullRequestObservation) {
    const reason = 'reason' in observation ? observation.reason : undefined;
    if (reason && this.unclear.get(taskId) !== reason) {
      this.options.warn(
        `Pull request of task ${taskId} is ${observation.kind}: ${reason}`,
      );
    }
    if (reason) this.unclear.set(taskId, reason);
    else this.unclear.delete(taskId);
  }

  /** Starts tasks whose dependencies are met, if an event was missed. */
  async drain() {
    await this.options.inbox.submit(refreshReadiness);
  }
}

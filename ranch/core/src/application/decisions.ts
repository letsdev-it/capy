import type { Knex } from 'knex';
import {
  type Actor,
  type CommandResult,
  acceptAction,
  confirmNoChange,
  continueRun,
  needsReading,
  observeTask,
  openStepOf,
  raiseBudget,
  type PullRequestObservation,
  retryStep,
  type StepDecision,
} from '../domain';
import { readBoard } from '../store/read';
import { Steps } from '../telemetry/steps';
import type { ForemanInbox } from './foremanInbox';
import type { GitPort } from './gitPort';
import { observePullRequest } from './pullRequests';

export type DecisionRequest = Pick<
  StepDecision,
  'taskId' | 'version' | 'stepId'
>;

const COMMANDS = {
  retry: retryStep,
  no_change: confirmNoChange,
  continue: continueRun,
  accept: acceptAction,
  raise: raiseBudget,
};

/**
 * Decisions of people about steps. Before one that rests on a missing
 * result, the provider is asked again, outside of the Ranch Foreman queue. The command
 * then checks the version of the task and the age of the reading. Reading and
 * writing are not one operation: a pull request opened in between is found by
 * the next reading, unless the task has ended.
 */
export class Decisions {
  constructor(
    private readonly options: {
      knex: Knex;
      inbox: ForemanInbox;
      git: (repo: string) => GitPort;
    },
  ) {}

  async decide(
    action: keyof typeof COMMANDS,
    request: DecisionRequest,
    requestedBy: Actor,
  ): Promise<CommandResult> {
    const { inbox } = this.options;
    const steps = new Steps();
    const observation = await this.read(request, steps);
    const measured = { steps: steps.all };
    const result = await inbox.submit(
      board =>
        COMMANDS[action](
          board,
          { ...request, ...(observation ? { observation } : {}) },
          requestedBy,
        ),
      undefined,
      measured,
    );
    if (
      !result.ok &&
      observation &&
      result.rejections.some(r => r.code === 'result_found')
    ) {
      // The person gets the reason, and the work goes on at once.
      await inbox.submit(
        board =>
          observeTask(board, {
            taskId: request.taskId,
            version: request.version,
            observation,
          }),
        undefined,
        measured,
      );
    }
    return result;
  }

  private async read(
    { taskId, stepId }: DecisionRequest,
    steps: Steps,
  ): Promise<PullRequestObservation | undefined> {
    const board = await readBoard(this.options.knex);
    const task = board.tasks.find(t => t.id === taskId);
    const step = task && openStepOf(board, task.id);
    return task?.repo && step?.id === stepId && needsReading(step)
      ? observePullRequest(this.options.git, board, task, steps)
      : undefined;
  }
}

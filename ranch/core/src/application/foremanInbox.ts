import type { Knex } from 'knex';
import {
  type Board,
  type CommandResult,
  noticeChanges,
  type WorkflowLimits,
} from '../domain';
import { writeNotices } from '../store/notices';
import { readBoard } from '../store/read';
import { applyChanges, BoardConflictError } from '../store/write';
import type { Commit } from '../telemetry/boardSpans';

// The router of the API turns a lost race into an HTTP conflict.
export { BoardConflictError };

/**
 * The Inbox of the Ranch Foreman: the only entry for commands that change the board.
 * Commands are handled one at a time, in the order of submission. The next
 * one starts after the previous one was validated and written (or rejected),
 * so commands do not race each other in this process. The `version` check at
 * write time stays as the second line of defence (a conflict is retried).
 *
 * The inbox lives in the memory of the process. External effects are not run
 * here: they are queued in the board (`board_effects`) and their results come
 * back as further commands.
 */
export class ForemanInbox {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly knex: Knex,
    private readonly options: {
      retries?: number;
      /** How many runs of a workflow may go on at once. */
      workflowLimits?: WorkflowLimits;
      /** Where other systems send signals. */
      signalAddress?: string;
      /** Told about every written command; must neither throw nor block. */
      onCommit?: (commit: Commit) => void;
    } = {},
  ) {}

  /**
   * Reads the board, runs the command and writes its changes. After a
   * conflict it reads again and runs the command again, up to `retries`
   * times (3 by default). A rejected command writes nothing and resolves
   * with its reasons. Other errors reject the promise. `measured` is
   * what the caller knows about the command, for telemetry only.
   */
  submit<T extends object>(
    command: (board: Board) => CommandResult<T> | Promise<CommandResult<T>>,
    afterWrite?: (trx: Knex.Transaction) => Promise<void>,
    measured?: Pick<Commit, 'steps' | 'summary'>,
  ): Promise<CommandResult<T>> {
    const submittedAt = Date.now();
    return this.run(async () => {
      const startedAt = Date.now();
      const retries = this.options.retries ?? 3;
      for (let attempt = 0; ; attempt++) {
        const board: Board = {
          ...(await readBoard(this.knex)),
          limits: this.options.workflowLimits,
          signalAddress: this.options.signalAddress,
        };
        const result = await command(board);
        if (!result.ok) return result;
        try {
          const now = new Date();
          const notices = noticeChanges(board, result.changes);
          await applyChanges(
            this.knex,
            result.changes,
            now,
            notices.length
              ? async trx => {
                  await writeNotices(trx, notices, now);
                  await afterWrite?.(trx);
                }
              : afterWrite,
          );
          this.options.onCommit?.({
            board,
            changes: result.changes,
            submittedAt,
            startedAt,
            finishedAt: Date.now(),
            ...measured,
          });
          return result;
        } catch (error) {
          if (!(error instanceof BoardConflictError) || attempt >= retries) {
            throw error;
          }
        }
      }
    });
  }

  /**
   * Runs any operation in the same queue, after everything submitted
   * earlier. Used for writes outside the board (hosts and herds), so that they
   * are ordered with commands too. Must not be called from inside a queued
   * operation: that would wait for itself.
   */
  run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

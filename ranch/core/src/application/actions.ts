import type { Knex } from 'knex';
import {
  ACTION_LIMIT_MS,
  type ActionResult,
  definitionOf,
  actionsGoingOn,
  actionsToStart,
  finishAction,
  startAction,
} from '../domain';
import type { HttpConnection } from '@letsdev-it/capy-core';
import { readBoard } from '../store/read';
import type { ForemanInbox } from './foremanInbox';

type Running = { controller: AbortController; done: Promise<void> };

/**
 * Runs the actions of workflows. An attempt is stored before it starts
 * and runs outside of the Ranch Foreman queue. One this process does not know was cut
 * off by a restart, so nobody can say what came of it.
 */
export class Actions {
  private readonly running = new Map<string, Running>();

  constructor(
    private readonly options: {
      knex: Knex;
      inbox: ForemanInbox;
      connection: (id: string) => HttpConnection | undefined;
      warn: (message: string) => void;
      fetch?: typeof fetch;
      limitMs?: number;
      /** Called after an action has led on. */
      moved?: () => Promise<void>;
    },
  ) {}

  /** Starts what may start; does not wait for it. */
  async drain(): Promise<void> {
    const { knex, inbox } = this.options;
    const board = await readBoard(knex);
    const active = new Set(actionsGoingOn(board).map(s => s.id));
    for (const [id, { controller }] of this.running) {
      if (!active.has(id)) controller.abort();
    }
    for (const step of actionsGoingOn(board)) {
      if (this.running.has(step.id)) continue;
      await inbox.submit(b =>
        finishAction(
          b,
          { stepId: step.id, attempt: step.action!.tries.length },
          { kind: 'unknown', reason: 'Capy was restarted in the meantime' },
        ),
      );
    }
    for (const step of actionsToStart(board, new Date())) {
      if (this.running.has(step.id)) continue;
      const controller = new AbortController();
      // Known before it is stored as active, so no other call takes it for lost.
      let release = () => {};
      const done = new Promise<void>(resolve => {
        release = resolve;
      });
      this.running.set(step.id, { controller, done });
      const end = () => {
        this.running.delete(step.id);
        release();
      };
      try {
        const started = await inbox.submit(b => startAction(b, step.id));
        if (started.ok) {
          void this.attempt(step.id, controller)
            .catch(error => this.options.warn(`Action failed: ${error}`))
            .finally(end);
        } else end();
      } catch (error) {
        end();
        throw error;
      }
    }
  }

  /** Until nothing goes on, also what the last action led to; for tests. */
  async settled(): Promise<void> {
    while (this.running.size)
      await Promise.all([...this.running.values()].map(r => r.done));
  }

  private async attempt(stepId: string, controller: AbortController) {
    const { knex, inbox, connection, moved } = this.options;
    const board = await readBoard(knex);
    const step = board.steps!.find(s => s.id === stepId)!;
    const { request, tries } = step.action!;
    const timer = setTimeout(
      () => controller.abort(),
      this.options.limitMs ?? ACTION_LIMIT_MS,
    );
    let result: ActionResult;
    try {
      result = await definitionOf(board, step).action!.run(request, {
        key: `${stepId}`,
        signal: controller.signal,
        connection,
        fetch: this.options.fetch ?? fetch,
      });
    } catch (error) {
      // An action should say how it ended; one that does not says nothing.
      this.options.warn(`Action ${stepId} threw: ${error}`);
      result = { kind: 'unknown', reason: 'The action stopped with an error' };
    } finally {
      clearTimeout(timer);
    }
    const written = await inbox.submit(b =>
      finishAction(b, { stepId, attempt: tries.length }, result),
    );
    if (!written.ok) return;
    await moved?.();
    // The next step may be an action as well.
    await this.drain();
  }
}

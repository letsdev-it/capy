import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import {
  assignableRole,
  herdProfile,
  capyName,
  continueStep,
  dispatchCapy,
  isNameTaken,
  nextStepFor,
  releaseSlot,
  runnerEnabled,
  workingIn,
} from '../domain';
import { readBoard } from '../store/read';
import type { ForemanInbox } from './foremanInbox';
import type { Herds } from './herds';

const NOTHING = { ok: false as const, rejections: [] };

/**
 * Gives ready steps to Capies. Which step it is and why has
 * been decided by the workflow; here only requirements and resources count.
 * Every grant is a command of its own, decided on the current board.
 */
export class Scheduler {
  constructor(
    private readonly options: { knex: Knex; inbox: ForemanInbox; herds: Herds },
  ) {}

  /** Called inside an inbox command so admission and herd changes are ordered. */
  private async availableHerd(host: string, herd: string) {
    const { herds } = this.options;
    const knownHerd = await herds.herd(herd);
    if (!knownHerd || knownHerd.host !== host || knownHerd.enabled === false)
      return undefined;
    const knownHost = await herds.host(host);
    return knownHost &&
      knownHost.enabled !== false &&
      runnerEnabled(knownHost, knownHerd)
      ? { ...knownHerd, ...herdProfile(knownHerd, knownHost) }
      : undefined;
  }

  /**
   * Hands waiting steps back to the Capies of a herd they belong to, up to
   * its free places. These Capies are known to the runner, so no offer of a
   * slot is needed. Tells whether anything was handed over.
   */
  async continueHerd(name: string): Promise<boolean> {
    const { inbox, herds } = this.options;
    for (let any = false; ; any = true) {
      const result = await inbox.submit(async board => {
        const herd = await herds.herd(name);
        return herd
          ? continueStep(board, {
              herd: name,
              maxConcurrency: herd.maxConcurrency,
              executionId: randomUUID(),
            })
          : NOTHING;
      });
      if (!result.ok) return any;
    }
  }

  /** The same for every herd; returns those that have new orders. */
  async continueAll(): Promise<string[]> {
    const { knex } = this.options;
    const { steps, assignments } = await readBoard(knex);
    const waiting = new Set(
      steps!.flatMap(s => (s.state === 'ready' ? [s.assignmentId] : [])),
    );
    const names = new Set(
      assignments.filter(a => waiting.has(a.id)).map(a => a.herd),
    );
    const continued: string[] = [];
    for (const name of names) {
      if (await this.continueHerd(name)) continued.push(name);
    }
    return continued;
  }

  /**
   * Gives new assignments for the places the runner offers. Its offer was
   * made before the last orders, so those are counted here again.
   */
  async fillSlots(
    host: string,
    name: string,
    offered: number,
    excluded: ReadonlySet<string>,
  ): Promise<void> {
    const { knex, inbox } = this.options;
    const outstanding = (await readBoard(knex)).capies.filter(
      c =>
        c.host === host &&
        c.herd === name &&
        c.status === 'provisioning' &&
        !c.acceptedAt,
    ).length;
    for (let slot = outstanding; slot < offered; slot++) {
      const result = await inbox.submit(async board => {
        const herd = await this.availableHerd(host, name);
        if (!herd || workingIn(board, name) >= herd.maxConcurrency)
          return NOTHING;
        const step = nextStepFor(board, assignableRole(herd), excluded);
        const task = board.tasks.find(t => t.id === step?.taskId);
        if (!step || !task) return NOTHING;
        const now = new Date();
        return dispatchCapy(
          board,
          {
            stepId: step.id,
            version: task.version,
            host,
            herd: name,
            assignmentId: randomUUID(),
            capyId: randomUUID(),
            name: capyName(candidate => isNameTaken(board, candidate, now)),
            executionId: randomUUID(),
          },
          now,
        );
      });
      if (!result.ok) return;
    }
  }

  /** Frees a place in a full herd whose Capies are all idle. */
  async releaseFor(
    host: string,
    name: string,
    idleIds: ReadonlySet<string>,
    excluded: ReadonlySet<string>,
  ): Promise<void> {
    await this.options.inbox.submit(async board => {
      const herd = await this.availableHerd(host, name);
      const role = herd && assignableRole(herd);
      if (!role || idleIds.size < herd.maxCapies) return NOTHING;
      return releaseSlot(board, {
        host,
        herd: name,
        role,
        maxCapies: herd.maxCapies,
        idleIds,
        excluded,
      });
    });
  }
}

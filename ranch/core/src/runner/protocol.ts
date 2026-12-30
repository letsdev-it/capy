import type { Knex } from 'knex';
import {
  acceptCapy,
  type Board,
  boardBranches,
  type BoardExecution,
  Capy,
  definitionOf,
  expireProvisioning,
  markHostOffline,
  ProvisioningLimits,
  reconcileHostReport,
  refuseCapy,
  reportBoardExecution,
  reportCapyStatus,
  ReportedStatus,
  type RepositoryAccess,
  runnerLimits,
} from '../domain';
import { syncRequests } from '../application/escalations';
import type { ForemanInbox } from '../application/foremanInbox';
import type { Herds } from '../application/herds';
import type { Scheduler } from '../application/scheduler';
import { readBoard } from '../store/read';
import type {
  DesiredCapy,
  DesiredState,
  RunnerReport,
  TokenDecision,
  TokenRequest,
} from './types';

export type RunnerProtocolOptions = {
  knex: Knex;
  inbox: ForemanInbox;
  herds: Herds;
  scheduler: Scheduler;
  limits?: ProvisioningLimits;
  /** Clone URL of a repository for the runner. */
  cloneUrl?: (repo: string) => string;
};

const empty = (): DesiredState => ({ type: 'desired', herds: [] });
const statusMap: Record<string, ReportedStatus> = {
  idle: 'idle',
  busy: 'busy',
  'waiting-for-human': 'waiting_for_human',
  'waiting-for-quota': 'waiting_for_quota',
  'waiting-for-retry': 'waiting_for_retry',
  error: 'error',
};

/**
 * Handles the runner messages without a transport: reports are
 * reconciled with the board before any new work is granted. Board writes go
 * through the Ranch Foreman inbox, reads through `store/read`.
 *
 * A report is handled as a whole, one at a time (own queue, separate from
 * the inbox queue), because granting work depends on what the report just
 * changed.
 */
export class RunnerProtocol {
  private queue: Promise<unknown> = Promise.resolve();
  private reported = new Map<string, Set<string>>();
  private readonly knex: Knex;
  private readonly inbox: ForemanInbox;
  private readonly herds: Herds;
  private readonly scheduler: Scheduler;
  private readonly limits: ProvisioningLimits;
  private readonly cloneUrl: (repo: string) => string;

  constructor(options: RunnerProtocolOptions) {
    this.knex = options.knex;
    this.inbox = options.inbox;
    this.herds = options.herds;
    this.scheduler = options.scheduler;
    this.limits = options.limits ?? { acceptMs: 10_000, readyMs: 600_000 };
    this.cloneUrl = options.cloneUrl ?? (repo => repo);
  }

  private read() {
    return readBoard(this.knex);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Handles a report of a host: records its heartbeat, reconciles the Capies
   * with the board, gives waiting steps to its herds and returns the entries
   * to stop. Work goes back to known Capies before new ones are assigned.
   * Roles come from Core (none for withdrawn herds or herds of another host).
   */
  handleReport(host: string, report: RunnerReport): Promise<DesiredState> {
    return this.serialize(async () => {
      await this.herds.recordHeartbeat(host);
      const stops = empty();
      await this.inbox.submit(b => expireProvisioning(b, this.limits));
      const reported = report.herds.flatMap(h =>
        h.capies.filter(c => c.board && c.capyId),
      );
      this.reported.set(host, new Set(reported.map(c => c.capyId!)));
      const reconciled = await this.inbox.submit(board =>
        reconcileHostReport(board, {
          host,
          capyIds: reported.map(c => c.capyId!),
        }),
      );
      const stopIds = new Set(reconciled.ok ? reconciled.stop : []);
      const excluded = new Set<string>();
      for (const herd of report.herds) {
        const entries: DesiredCapy[] = [];
        for (const capy of herd.capies) {
          if (!capy.board || !capy.capyId) continue;
          const id = capy.capyId;
          const board = await this.read();
          const own = board.capies.find(
            c => c.capyId === id && c.host === host && c.herd === herd.name,
          );
          const assignment = board.assignments.find(
            a => a.id === own?.assignmentId && !a.endedAt,
          );
          if (
            stopIds.has(id) ||
            !assignment ||
            assignment.id !== capy.assignmentId ||
            assignment.taskId !== capy.taskId
          ) {
            entries.push({
              board: true,
              capyId: id,
              name: capy.name,
              taskId: capy.taskId,
              assignmentId: capy.assignmentId,
              executionId: null,
              status: 'retired',
            });
            continue;
          }
          if (own?.status === 'provisioning') {
            if (capy.refusal) {
              await this.inbox.submit(b =>
                refuseCapy(b, { capyId: id, reason: capy.refusal! }),
              );
              excluded.add(assignment.taskId);
              entries.push({
                board: true,
                capyId: id,
                name: capy.name,
                taskId: capy.taskId,
                assignmentId: capy.assignmentId,
                executionId: null,
                status: 'retired',
              });
              continue;
            }
            if (capy.accepted || capy.execution) {
              await this.inbox.submit(b => acceptCapy(b, { capyId: id }));
            }
            // An acceptance-only report reserves a slot but does not confirm startup.
            if (!capy.execution || capy.accepted) continue;
            const execution = board.executions?.find(
              e =>
                e.id === capy.execution?.id && e.assignmentId === assignment.id,
            );
            if (!execution) continue;
            await this.inbox.submit(b =>
              reportCapyStatus(b, { capyId: id, status: 'busy' }),
            );
          }
          if (capy.refusal && own) {
            // The host lost this Capy and could not create it again.
            const order = board.executions?.find(
              e => e.assignmentId === assignment.id && e.state === 'pending',
            );
            if (order) {
              await this.inbox.submit(b =>
                reportBoardExecution(b, {
                  capyId: id,
                  executionId: order.id,
                  state: 'failed',
                  status: 'error',
                  error: capy.refusal,
                }),
              );
            }
            continue;
          }
          // It is being created again; it has not started to work.
          if (capy.accepted) continue;
          const waitingFor = capy.pending?.some(r => r.kind === 'permission')
            ? 'permission'
            : capy.waitingFor ?? 'question';
          if (capy.execution) {
            const execution = capy.execution;
            const pending = capy.pending;
            const shouldSync =
              execution.state === 'running' &&
              pending !== undefined &&
              (capy.status === 'waiting-for-human' || pending.length === 0);
            await this.inbox.submit(
              b =>
                reportBoardExecution(b, {
                  capyId: id,
                  executionId: capy.execution!.id,
                  state: capy.execution!.state,
                  status: statusMap[capy.status],
                  waitingFor,
                  error: capy.execution!.error,
                  refusalReason: capy.execution!.refusalReason,
                  answer: capy.execution!.summary,
                  usage: capy.execution!.usage,
                  stopped: capy.execution!.stopped,
                }),
              shouldSync
                ? trx =>
                    syncRequests(
                      trx,
                      {
                        taskId: assignment.taskId,
                        assignmentId: assignment.id,
                        capyId: id,
                        executionId: execution.id,
                      },
                      pending ?? [],
                    )
                : undefined,
              { summary: execution.summary },
            );
          } else if (own?.status !== 'provisioning' && capy.status !== 'idle') {
            // Recover a returning host or reflect a waiting status.
            await this.inbox.submit(b =>
              reportCapyStatus(b, {
                capyId: id,
                status: statusMap[capy.status],
                ...(capy.status === 'waiting-for-human' ? { waitingFor } : {}),
              }),
            );
          } else if (own?.status === 'offline') {
            await this.inbox.submit(b =>
              reportCapyStatus(b, { capyId: id, status: 'idle' }),
            );
          }
        }
        if (entries.length)
          stops.herds.push({ name: herd.name, capies: entries });
        if (
          herd.boardSlots === 0 &&
          herd.capies.length > 0 &&
          herd.capies.every(
            c => c.status === 'idle' && !c.refusal && !c.accepted,
          )
        ) {
          const idleIds = new Set(
            herd.capies.flatMap(c => (c.capyId ? [c.capyId] : [])),
          );
          await this.scheduler.releaseFor(host, herd.name, idleIds, excluded);
        }
        if ((await this.herds.herd(herd.name))?.host !== host) continue;
        await this.scheduler.continueHerd(herd.name);
        if (herd.boardSlots) {
          await this.scheduler.fillSlots(
            host,
            herd.name,
            herd.boardSlots,
            excluded,
          );
        }
      }
      return stops;
    });
  }

  async desired(host: string): Promise<DesiredState> {
    const board = await this.read();
    const result = empty();
    for (const capy of board.capies) {
      if (capy.host !== host) continue;
      const assignment = board.assignments.find(
        a => a.id === capy.assignmentId,
      );
      const task = board.tasks.find(t => t.id === assignment?.taskId);
      if (!assignment || !task) continue;
      const retired = !!assignment.endedAt || capy.status === 'retired';
      if (
        (retired || capy.status === 'error') &&
        !this.reported.get(host)?.has(capy.capyId)
      )
        continue;
      const execution =
        capy.status === 'error'
          ? undefined
          : board.executions?.find(
              e =>
                e.assignmentId === assignment.id &&
                (e.state === 'pending' || e.state === 'running'),
            );
      const entry: DesiredCapy = {
        board: true,
        capyId: capy.capyId,
        name: capy.name,
        taskId: task.id,
        assignmentId: assignment.id,
        executionId: retired ? null : execution?.id ?? null,
        ...(retired ? { status: 'retired' as const } : {}),
      };
      if (execution && !retired) {
        const access = accessOf(board, execution, assignment.role);
        const step = board.steps?.find(s => s.id === execution.stepId);
        entry.task = {
          title: task.title,
          // Written once, when the order was given.
          prompt: execution.prompt ?? '',
          role: assignment.role,
          ...(task.repo && access ? { repo: this.cloneUrl(task.repo) } : {}),
          ...(task.repo && access === 'change'
            ? { dev: boardBranches(board, task) }
            : {}),
          ...(access === 'read' ? { access } : {}),
          ...(step ? { limits: runnerLimits(board, step) } : {}),
          ...(execution.revision ? { revision: execution.revision } : {}),
        };
      }
      let herd = result.herds.find(h => h.name === capy.herd);
      if (!herd) {
        herd = { name: capy.herd, capies: [] };
        result.herds.push(herd);
      }
      herd.capies.push(entry);
    }
    return result;
  }

  /** A Capy of the board by its ID, retired ones included. */
  async capy(capyId: string): Promise<Capy | undefined> {
    return (await this.read()).capies.find(c => c.capyId === capyId);
  }

  /** Periodic work: expires provisioning and marks silent hosts offline. */
  tick(timeoutMs: number, now: Date = new Date()): Promise<void> {
    return this.serialize(async () => {
      await this.inbox.submit(b => expireProvisioning(b, this.limits));
      for (const host of await this.herds.offlineHosts(timeoutMs, now)) {
        await this.inbox.submit(b => markHostOffline(b, { host }));
      }
    });
  }

  /**
   * The domain decision whether a Capy of this host may get a GitHub token
   *. The caller authenticates the runner and issues the token.
   */
  async mayIssueToken(
    host: string,
    request: TokenRequest,
  ): Promise<TokenDecision> {
    const board = await this.read();
    const assignment = board.assignments.find(
      a => a.id === request.assignmentId,
    );
    if (!assignment) {
      return { ok: false, reason: 'The assignment is not on the board' };
    }
    const capy = board.capies.find(c => c.assignmentId === assignment.id);
    if (
      assignment.endedAt ||
      !capy ||
      capy.retiredAt ||
      ['retired', 'offline', 'error'].includes(capy.status)
    ) {
      return { ok: false, reason: 'The assignment is not active' };
    }
    if (
      capy.host !== host ||
      capy.herd !== assignment.herd ||
      (await this.herds.herd(assignment.herd))?.host !== host
    ) {
      return { ok: false, reason: 'The assignment belongs to another host' };
    }
    if (request.capyId !== capy.capyId) {
      return {
        ok: false,
        reason: 'The Capy does not belong to the assignment',
      };
    }
    const desired = await this.desired(host);
    const entry = desired.herds
      .find(h => h.name === assignment.herd)
      ?.capies.find(c => c.assignmentId === assignment.id);
    if (
      !entry?.executionId ||
      entry.executionId !== request.executionId ||
      entry.capyId !== capy.capyId
    ) {
      return { ok: false, reason: 'The execution is not current' };
    }
    const access = accessOf(
      board,
      board.executions!.find(e => e.id === request.executionId)!,
      assignment.role,
    );
    if (!access) {
      return { ok: false, reason: 'The step may not use the repository' };
    }
    const task = board.tasks.find(t => t.id === assignment.taskId);
    if (!task?.repo) return { ok: false, reason: 'The task has no repository' };
    return {
      ok: true,
      // Whoever only reads does it as the reviewer App, whatever the role is.
      role: access === 'change' ? 'developer' : 'reviewer',
      repo: task.repo,
      ...(access === 'read' ? { readOnly: true as const } : {}),
    };
  }
}

/**
 * What the Capy may do with the repository: the step says it, not the role
 *. Orders from before steps had it follow the role.
 */
function accessOf(
  board: Board,
  { stepId }: Pick<BoardExecution, 'stepId'>,
  role: string,
): RepositoryAccess | undefined {
  const step = board.steps?.find(s => s.id === stepId);
  if (step) return definitionOf(board, step).requires.capy?.repository;
  switch (role.toLowerCase()) {
    case 'developer':
      return 'change';
    case 'reviewer':
    case 'rev':
      return 'review';
    case 'arbiter':
      return 'read';
    default:
      return undefined;
  }
}

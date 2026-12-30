import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import {
  Escalation,
  PendingRequest,
  Reply,
  openEscalation,
  transition,
  validAnswer,
  Board,
} from '../domain';
import { ConflictError, InputError, NotFoundError } from '@letsdev-it/capy-core';
import { listEscalations, getEscalation, readSnapshot } from '../store/read';
import { saveEscalation } from '../store/write';
import type { ForemanInbox } from './foremanInbox';
import type { Telemetry } from '../telemetry/telemetry';

export type DeliverReply = (
  host: string,
  item: { capyId: string; executionId: string; answer: Reply },
) => Promise<'accepted' | 'stale' | 'retry'>;
type Origin = Pick<
  Escalation,
  'taskId' | 'assignmentId' | 'capyId' | 'executionId'
>;

function activeHost(board: Board, ref: Origin) {
  const a = board.assignments.find(
    x => x.id === ref.assignmentId && x.taskId === ref.taskId && !x.endedAt,
  );
  const e = board.executions?.find(
    x =>
      x.id === ref.executionId &&
      x.assignmentId === a?.id &&
      x.state === 'running' &&
      !x.endedAt,
  );
  return (
    e &&
    board.capies.find(
      c => c.capyId === ref.capyId && c.assignmentId === a?.id && !c.retiredAt,
    )?.host
  );
}

/** Part of the execution report transaction. Missing data is not an empty list. */
export async function syncRequests(
  trx: Knex.Transaction,
  ref: Origin,
  pending: PendingRequest[],
) {
  const board = await readSnapshot(trx);
  if (!activeHost(board, ref)) return;
  const known = await listEscalations(trx, { executionId: ref.executionId });
  const now = new Date().toISOString();
  const key = (r: PendingRequest) => JSON.stringify([r.kind, r.id]);
  const incoming = new Map(pending.map(r => [key(r), r]));
  for (const old of known) {
    if (!incoming.delete(key(old.request)) && old.status === 'assigned')
      await saveEscalation(trx, transition(old, 'canceled', 'foreman', now));
  }
  for (const request of incoming.values()) {
    await saveEscalation(
      trx,
      openEscalation({ ...ref, request, id: randomUUID() }, now),
    );
  }
}

/** Answer once in the queue of the Ranch Foreman. Never hold the inbox during transport. */
export class Escalations {
  private readonly sending = new Set<string>();
  constructor(
    private readonly db: Knex,
    private readonly inbox: ForemanInbox,
    private readonly deliver: DeliverReply,
    private readonly telemetry?: Pick<Telemetry, 'duringExecution'>,
  ) {}
  async answer(id: string, reply: Reply, actor: string) {
    const start = Date.now();
    const answered = await this.inbox.run(() =>
      this.db.transaction(async trx => {
        const row = await getEscalation(trx, id);
        if (!row) throw new NotFoundError('Unknown escalation');
        if (
          row.status !== 'assigned' ||
          !activeHost(await readSnapshot(trx), row)
        )
          throw new ConflictError('This request is no longer open');
        if (!validAnswer(row.request, reply))
          throw new InputError('Reply does not match the request');
        const next = {
          ...transition(row, 'answered', actor, new Date().toISOString()),
          answer: reply,
          answeredBy: actor,
        };
        await saveEscalation(trx, next);
        return next;
      }),
    );
    const wait = `wait:${answered.request.id}`;
    this.telemetry?.duringExecution(answered.executionId, {
      id: `answer:${id}`,
      // The runner measures the wait itself under this id.
      parentId: wait,
      kind: 'span',
      name: 'foreman.answer_escalation',
      label: 'Human answered',
      start,
      end: Date.now(),
      input: { request: answered.request, asked_at: answered.createdAt },
      output: { answer: reply, answered_by: actor },
      attributes: {
        actor: 'human',
        category: answered.category,
        waited_ms: start - Date.parse(answered.createdAt),
      },
    });
    return answered;
  }
  async drain() {
    const items = await listEscalations(this.db, { status: 'answered' });
    await Promise.all(items.map(item => this.send(item.id)));
  }
  private async send(id: string) {
    if (this.sending.has(id)) return;
    this.sending.add(id);
    try {
      const pending = await this.inbox.run(async () => {
        const row = await getEscalation(this.db, id);
        if (row?.status !== 'answered' || !row.answer) return undefined;
        return {
          row,
          host: activeHost(await readSnapshot(this.db), row),
          answer: row.answer,
        };
      });
      if (!pending) return;
      const { row, host, answer } = pending;
      const start = Date.now();
      const result = host
        ? await this.deliver(host, {
            capyId: row.capyId,
            executionId: row.executionId,
            answer,
          })
        : 'stale';
      if (result === 'retry') return;
      this.telemetry?.duringExecution(row.executionId, {
        id: `deliver:${id}`,
        parentId: `wait:${row.request.id}`,
        kind: 'span',
        debug: true,
        name: 'foreman.deliver_answer',
        label: 'Deliver answer to the Capy',
        start,
        end: Date.now(),
        input: { host, capy: row.capyId, answer },
        output: { result },
        attributes: { actor: 'foreman', result },
      });
      await this.inbox.run(async () => {
        const current = await getEscalation(this.db, id);
        if (current?.status === 'answered')
          await saveEscalation(
            this.db,
            transition(
              current,
              result === 'accepted' ? 'resolved' : 'canceled',
              result === 'accepted' ? row.capyId : 'foreman',
              new Date().toISOString(),
            ),
          );
      });
    } finally {
      this.sending.delete(id);
    }
  }
}

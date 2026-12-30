import type { Knex } from 'knex';
import { type Escalation, transition } from '../domain/escalation';
import { ConflictError } from '@letsdev-it/capy-core';

const table = 'board_escalations';

type Row = {
  id: string;
  task_id: string;
  capy_id: string;
  assignment_id: string;
  execution_id: string;
  category: Escalation['category'];
  status: Escalation['status'];
  request_id: string;
  request: string;
  answer: string | null;
  answered_by: string | null;
  created_at: Date | string | number;
  target: Escalation['target'];
  version: number;
  events: string;
};

function fromRow(row: Row): Escalation {
  return {
    id: row.id,
    taskId: row.task_id,
    capyId: row.capy_id,
    assignmentId: row.assignment_id,
    executionId: row.execution_id,
    category: row.category,
    status: row.status,
    request: JSON.parse(row.request),
    ...(row.answer === null ? {} : { answer: JSON.parse(row.answer) }),
    ...(row.answered_by === null ? {} : { answeredBy: row.answered_by }),
    createdAt: new Date(row.created_at).toISOString(),
    target: row.target,
    version: Number(row.version),
    events: JSON.parse(row.events),
  };
}

export async function listEscalations(
  db: Knex,
  filter: {
    taskId?: string;
    capyId?: string;
    executionId?: string;
    status?: string;
  },
): Promise<Escalation[]> {
  const query = db<Row>(table);
  if (filter.taskId !== undefined) query.where('task_id', filter.taskId);
  if (filter.capyId !== undefined) query.where('capy_id', filter.capyId);
  if (filter.executionId !== undefined)
    query.where('execution_id', filter.executionId);
  if (filter.status !== undefined) query.where('status', filter.status);
  return (await query.orderBy('created_at').orderBy('id')).map(fromRow);
}

export async function getEscalation(
  db: Knex,
  id: string,
): Promise<Escalation | undefined> {
  const row = await db<Row>(table).where({ id }).first();
  return row && fromRow(row);
}

/** New requests are unique within an execution and category. Updates are versioned. */
export async function saveEscalation(
  db: Knex,
  item: Escalation,
): Promise<void> {
  const mutable = {
    status: item.status,
    answer: item.answer ? JSON.stringify(item.answer) : null,
    answered_by: item.answeredBy ?? null,
    version: item.version,
    events: JSON.stringify(item.events),
  };
  if (item.version === 1) {
    await db<Row>(table).insert({
      id: item.id,
      task_id: item.taskId,
      capy_id: item.capyId,
      assignment_id: item.assignmentId,
      execution_id: item.executionId,
      category: item.category,
      request_id: item.request.id,
      request: JSON.stringify(item.request),
      created_at: new Date(item.createdAt),
      target: item.target,
      ...mutable,
    });
    return;
  }
  const updated = await db<Row>(table)
    .where({ id: item.id, version: item.version - 1 })
    .update(mutable);
  if (!updated)
    throw new ConflictError('Escalation has changed. Refresh and retry.');
}

/** Cancel unanswered requests when their work ends, in the board transaction. */
export async function cancelEscalations(
  db: Knex.Transaction,
  ended: { assignmentIds: string[]; executionIds: string[] },
  at: Date,
): Promise<void> {
  if (!ended.assignmentIds.length && !ended.executionIds.length) return;
  const rows = await db<Row>(table)
    .where('status', 'assigned')
    .where(query =>
      query
        .whereIn('assignment_id', ended.assignmentIds)
        .orWhereIn('execution_id', ended.executionIds),
    )
    .forUpdate();
  for (const row of rows) {
    await saveEscalation(
      db,
      transition(fromRow(row), 'canceled', 'foreman', at.toISOString()),
    );
  }
}

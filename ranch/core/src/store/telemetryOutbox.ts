import type { Knex } from 'knex';
import type { TelemetrySpan } from '../telemetry/observation';

/**
 * Spans wait here for the export. It is a queue, not a place to analyse
 * from: an exported span leaves only its id, by which a repeated delivery is
 * recognised. Langfuse v4 would show a span sent twice as two.
 */
const table = 'telemetry_outbox';

export type QueuedSpan = { id: number; span: TelemetrySpan };

export async function queueSpans(
  knex: Knex,
  spans: TelemetrySpan[],
  now: Date = new Date(),
): Promise<void> {
  const rows = spans.map(span => ({
    span_key: `${span.traceId}:${span.spanId}`,
    payload: JSON.stringify(span),
    created_at: now,
  }));
  await knex.transaction(async trx => {
    // SQLite limits the variables of one statement.
    for (let i = 0; i < rows.length; i += 100) {
      await trx(table)
        .insert(rows.slice(i, i + 100))
        .onConflict('span_key')
        .ignore();
    }
  });
}

export async function queuedSpans(
  knex: Knex,
  limit: number,
): Promise<QueuedSpan[]> {
  const rows = await knex(table)
    .whereNull('exported_at')
    .orderBy('id')
    .limit(limit)
    .select('id', 'payload');
  return rows.map(r => ({ id: Number(r.id), span: JSON.parse(r.payload) }));
}

export async function markExported(
  knex: Knex,
  ids: number[],
  now: Date = new Date(),
): Promise<void> {
  await knex(table)
    .whereIn('id', ids)
    .update({ exported_at: now, payload: '' });
}

/** Forgets old ids and, after a very long outage, the oldest waiting spans. */
export async function pruneSpans(
  knex: Knex,
  options: { exportedBefore: Date; maxWaiting: number },
): Promise<number> {
  await knex(table).where('exported_at', '<', options.exportedBefore).delete();
  const oldestKept = await knex(table)
    .whereNull('exported_at')
    .orderBy('id', 'desc')
    .offset(options.maxWaiting - 1)
    .first('id');
  if (!oldestKept) return 0;
  return knex(table)
    .whereNull('exported_at')
    .where('id', '<', oldestKept.id)
    .delete();
}

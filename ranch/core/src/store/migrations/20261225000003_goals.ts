import type { Knex } from 'knex';

type Name = 'need' | 'goal';
type StoredPayload = Record<string, unknown>;

/** Rewrite machine-readable fields without changing stored user text or ids. */
async function renameKeys<T extends StoredPayload>(
  knex: Knex,
  table: string,
  key: string,
  rename: (payload: T) => boolean,
) {
  let after = 0;
  for (;;) {
    const rows = await knex(table)
      .select('id', 'payload')
      .where('id', '>', after)
      .where('payload', 'like', `%"${key}"%`)
      .orderBy('id')
      .limit(100);
    if (!rows.length) return;
    for (const { id, payload } of rows) {
      const value = JSON.parse(payload);
      if (rename(value)) {
        await knex(table)
          .where({ id })
          .update({ payload: JSON.stringify(value) });
      }
      after = id;
    }
  }
}

function renameKey(value: StoredPayload, from: string, to: string) {
  if (!Object.hasOwn(value, from)) return false;
  value[to] = value[from];
  delete value[from];
  return true;
}

async function migrateNames(knex: Knex, from: Name, to: Name) {
  // Use native column renames to preserve the constraints on SQLite and PostgreSQL.
  await knex.schema.alterTable('board_tasks', table => {
    table.dropIndex([`${from}_id`]);
  });
  for (const table of [
    'board_tasks',
    `board_${from}_sources`,
    'board_source_reports',
  ]) {
    await knex.raw('ALTER TABLE ?? RENAME COLUMN ?? TO ??', [
      table,
      `${from}_id`,
      `${to}_id`,
    ]);
  }
  await knex.schema.alterTable('board_tasks', table => {
    table.index([`${to}_id`]);
  });
  await knex.schema.renameTable(`board_${from}s`, `board_${to}s`);
  await knex.schema.renameTable(`board_${from}_sources`, `board_${to}_sources`);

  if (knex.client.dialect === 'postgresql') {
    for (const [table, constraint] of [
      ['s', '_pkey'],
      ['_sources', '_pkey'],
      ['_sources', '_provider_ref_unique'],
    ]) {
      await knex.raw('ALTER TABLE ?? RENAME CONSTRAINT ?? TO ??', [
        `board_${to}${table}`,
        `board_${from}${table}${constraint}`,
        `board_${to}${table}${constraint}`,
      ]);
    }
    for (const [table, comment] of [
      [
        `board_${to}s`,
        `${to}s handed over by the Ranch Planner; the state is derived from tasks`,
      ],
      ['board_tasks', `Tasks of ${to}s; category is derived from status`],
      ['board_task_events', `Append-only activity log of tasks and ${to}s`],
      [`board_${to}_sources`, `Where a ${to} came from`],
    ]) {
      await knex.schema.alterTable(table, t => t.comment(comment));
    }
  }

  for (const [table, column] of [
    ['board_dependencies', 'dependent_kind'],
    ['board_dependencies', 'prerequisite_kind'],
    ['board_task_events', 'item_kind'],
  ]) {
    await knex(table)
      .where(column, from)
      .update({ [column]: to });
  }
  for (const suffix of ['accepted', 'status_changed', 'tasks_added']) {
    await knex('board_task_events')
      .where({ kind: `${from}.${suffix}` })
      .update({ kind: `${to}.${suffix}` });
  }
  await knex('board_tasks')
    .whereRaw('substr(??, 1, ?) = ?', [
      'waiting_on',
      from.length + 1,
      `${from}:`,
    ])
    .update({
      waiting_on: knex.raw('? || substr(??, ?)', [
        to,
        'waiting_on',
        from.length + 1,
      ]),
    });

  type StoredEffect = StoredPayload & { dependents?: { kind: string }[] };
  await renameKeys<StoredEffect>(knex, 'board_effects', `${from}Id`, effect => {
    if (effect.type !== 'notify_planner') return false;
    const renamed = renameKey(effect, `${from}Id`, `${to}Id`);
    for (const dependent of effect.dependents ?? []) {
      if (dependent.kind === from) dependent.kind = to;
    }
    return renamed;
  });
  type StoredSpan = StoredPayload & { context?: StoredPayload };
  await renameKeys<StoredSpan>(knex, 'telemetry_outbox', `${from}_id`, span => {
    if (!span.context) return false;
    const id = renameKey(span.context, `${from}_id`, `${to}_id`);
    const title = renameKey(span.context, `${from}_title`, `${to}_title`);
    return id || title;
  });
}

export async function up(knex: Knex): Promise<void> {
  await migrateNames(knex, 'need', 'goal');
}

export async function down(knex: Knex): Promise<void> {
  await migrateNames(knex, 'goal', 'need');
}

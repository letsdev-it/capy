import type { Knex } from 'knex';

/**
 * The Capy board: current state in `board_needs` and `board_tasks`
 * (a `version` column guards every write), history in the append-only
 * `board_task_events`. Only the Ranch Foreman writes. Timestamps are with time zone and
 * JSON is kept in text columns, so the schema works on SQLite and Postgres.
 *

 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('board_needs', table => {
    table.comment(
      'Needs handed over by the Ranch Planner; the state is derived from tasks',
    );
    table.text('id').primary();
    table.text('title').notNullable();
    table.text('description').notNullable();
    table.text('status').notNullable();
    table.text('superseded_by').nullable();
    table.integer('version').notNullable();
    // Source link columns (issue tracker, board item) will come later.
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('updated_at', { useTz: true }).notNullable();
  });

  await knex.schema.createTable('board_tasks', table => {
    table.comment('Tasks of needs; `category` is derived from `status`');
    table.text('id').primary();
    table.text('need_id').notNullable().index();
    table.text('title').notNullable();
    table.text('description').notNullable();
    table.text('repo').nullable();
    table.text('base_branch').nullable();
    table.text('category').notNullable();
    table.text('status').notNullable().index();
    table.text('status_reason').nullable();
    table.text('outcome').nullable();
    table.text('superseded_by').nullable();
    table.integer('version').notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('updated_at', { useTz: true }).notNullable();
  });

  await knex.schema.createTable('board_dependencies', table => {
    table.comment('The dependent may not start before its prerequisite ends');
    table.text('dependent_kind').notNullable();
    table.text('dependent_id').notNullable();
    table.text('prerequisite_kind').notNullable();
    table.text('prerequisite_id').notNullable();
    table.primary([
      'dependent_kind',
      'dependent_id',
      'prerequisite_kind',
      'prerequisite_id',
    ]);
    table.index(['prerequisite_kind', 'prerequisite_id']);
  });

  await knex.schema.createTable('board_assignments', table => {
    table.comment('A role on a task given to a herd; a record of history');
    table.text('id').primary();
    table.text('task_id').notNullable().index();
    table.text('role').notNullable();
    table.text('herd').notNullable();
    table.timestamp('started_at', { useTz: true }).notNullable();
    table.timestamp('ended_at', { useTz: true }).nullable();
    table.text('end_reason').nullable();
    // One active assignment per role is a Ranch Foreman rule, not a schema rule.
    table.index(['herd', 'ended_at']);
  });

  await knex.schema.createTable('board_capies', table => {
    table.comment('The Capy of an assignment (1:1)');
    table.text('capy_id').primary();
    table.text('assignment_id').notNullable().unique();
    table.text('name').notNullable().index();
    table.text('herd').notNullable();
    table.text('host').notNullable().index();
    table.text('status').notNullable();
    table.text('waiting_for').nullable();
    table.timestamp('status_changed_at', { useTz: true }).notNullable();
    table.timestamp('accepted_at', { useTz: true }).nullable();
    table.timestamp('retired_at', { useTz: true }).nullable();
  });

  await knex.schema.createTable('board_executions', table => {
    table.comment('Executions of an assignment; no command writes it yet');
    table.text('id').primary();
    table.text('assignment_id').notNullable().index();
    table.text('state').notNullable();
    table.text('error').nullable();
    table.text('revision').nullable();
    table.text('model').nullable();
    table.text('no_change_reason').nullable();
    table.timestamp('started_at', { useTz: true }).notNullable();
    table.timestamp('ended_at', { useTz: true }).nullable();
  });

  await knex.schema.createTable('board_human_requests', table => {
    table.comment('Requests for a human; no command writes it yet');
    table.text('id').primary();
    table.text('task_id').notNullable().index();
    table.text('assignment_id').nullable();
    table.text('kind').notNullable();
    table.text('target_ref').nullable();
    table.text('payload').notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('resolved_at', { useTz: true }).nullable();
    table.text('resolved_by').nullable();
    table.text('resolution').nullable();
  });

  await knex.schema.createTable('board_task_events', table => {
    table.comment('Append-only activity log of tasks and needs');
    table.increments('id').primary();
    table.text('item_kind').notNullable();
    table.text('item_id').notNullable();
    // The version of the task or need after the change, when it changed.
    table.integer('version').nullable();
    table.text('kind').notNullable();
    table.text('actor_kind').notNullable();
    table.text('actor_id').nullable();
    table.text('from_status').nullable();
    table.text('to_status').nullable();
    table.text('data').notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.index(['item_kind', 'item_id', 'id']);
  });
}

/**  */
export async function down(knex: Knex): Promise<void> {
  for (const name of [
    'board_task_events',
    'board_human_requests',
    'board_executions',
    'board_capies',
    'board_assignments',
    'board_dependencies',
    'board_tasks',
    'board_needs',
  ]) {
    await knex.schema.dropTableIfExists(name);
  }
}

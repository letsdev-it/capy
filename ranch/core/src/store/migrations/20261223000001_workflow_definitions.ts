import type { Knex } from 'knex';
import { developmentV1 } from '../../domain/workflow/workflows';

/**
 * Versions of workflows and the runs of tasks through them.
 * Steps from before it all followed the first version, so their tasks get a
 * first run with it. Finished tasks without steps stay without a run.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('board_workflows', table => {
    table.comment('Versions of workflows that runs follow; never change');
    table.text('id').notNullable();
    table.integer('version').notNullable();
    table.text('definition').notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.primary(['id', 'version']);
  });
  await knex.schema.createTable('board_runs', table => {
    table.comment('Passes of tasks through a version of a workflow');
    table.text('id').primary();
    table.text('task_id').notNullable();
    table.integer('number').notNullable();
    table.text('workflow_id').notNullable();
    table.integer('workflow_version').notNullable();
    table.text('state').notNullable();
    table.timestamp('started_at', { useTz: true }).notNullable();
    table.timestamp('ended_at', { useTz: true }).nullable();
    table.text('end_reason').nullable();
    table.unique(['task_id', 'number']);
  });
  for (const name of ['board_steps', 'board_step_causes']) {
    await knex.schema.alterTable(name, table => {
      // Always set; adding it to existing rows needs it to be nullable.
      table.text('run_id').nullable().index();
    });
  }

  const started: {
    id: string;
    status: string;
    updated_at: unknown;
    started_at: unknown;
  }[] = await knex('board_steps')
    .join('board_tasks', 'board_tasks.id', 'board_steps.task_id')
    .groupBy('board_tasks.id', 'board_tasks.status', 'board_tasks.updated_at')
    .select('board_tasks.id', 'board_tasks.status', 'board_tasks.updated_at')
    .min({ started_at: 'board_steps.ready_at' });
  if (!started.length) return;
  const { id, version } = developmentV1;
  await knex('board_workflows').insert({
    id,
    version,
    definition: JSON.stringify(developmentV1),
    created_at: new Date(),
  });
  const ENDED: Record<string, string> = {
    done: 'completed',
    canceled: 'canceled',
    superseded: 'canceled',
  };
  for (const task of started) {
    const runId = `${task.id}:run:1`;
    const ended = ENDED[task.status];
    await knex('board_runs').insert({
      id: runId,
      task_id: task.id,
      number: 1,
      workflow_id: id,
      workflow_version: version,
      state: ended ?? 'running',
      started_at: task.started_at,
      ended_at: ended ? task.updated_at : null,
      end_reason: ended ? `task ${task.status}` : null,
    });
    for (const name of ['board_steps', 'board_step_causes']) {
      await knex(name).where({ task_id: task.id }).update({ run_id: runId });
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const name of ['board_steps', 'board_step_causes']) {
    await knex.schema.alterTable(name, table => {
      table.dropIndex(['run_id']);
    });
    await knex.schema.alterTable(name, table => {
      table.dropColumn('run_id');
    });
  }
  await knex.schema.dropTable('board_runs');
  await knex.schema.dropTable('board_workflows');
}

import type { Knex } from 'knex';

/**
 * Workflow steps and their causes. Executions point to their step
 * and keep the complete order. Finished tasks stay as they are, without steps.
 *
 * Work that was started without steps cannot go on with them, so the migration
 * refuses to run while there is any. It checks this before it changes
 * anything: the previous version still works with the database and can finish
 * those tasks.
 */
export async function up(knex: Knex): Promise<void> {
  const open = await knex('board_tasks')
    .where({ category: 'in_progress' })
    .select('id', 'title', 'status');
  if (open.length) {
    throw new Error(
      `Finish or cancel these tasks with the previous version first: ${open
        .map(t => `${t.title} (${t.id}, ${t.status})`)
        .join('; ')}`,
    );
  }

  await knex.schema.createTable('board_steps', table => {
    table.comment('Occurrences of workflow steps in tasks');
    table.text('id').primary();
    table.text('task_id').notNullable();
    table.text('definition').notNullable();
    table.integer('sequence').notNullable();
    table.integer('iteration').notNullable();
    table.text('state').notNullable().index();
    table.text('problem').nullable();
    table.text('problem_detail').nullable();
    table.text('input').notNullable();
    table.text('output').nullable();
    table.text('assignment_id').nullable();
    table.text('evidence').nullable();
    table.timestamp('ready_at', { useTz: true }).notNullable();
    table.timestamp('sealed_at', { useTz: true }).nullable();
    table.timestamp('started_at', { useTz: true }).nullable();
    table.timestamp('ended_at', { useTz: true }).nullable();
    table.text('end_reason').nullable();
    // How many steps may be open at once is a rule of the policy, not of the
    // schema.
    table.unique(['task_id', 'sequence']);
  });

  await knex.schema.createTable('board_step_causes', table => {
    table.comment('What steps respond to; each cause belongs to one step');
    table.text('task_id').notNullable();
    table.text('source').notNullable();
    // Never null, so that the key also holds without a pull request.
    table.text('scope').notNullable();
    table.text('external_id').notNullable();
    table.text('step_id').nullable().index();
    table.text('author').nullable();
    table.text('content').notNullable();
    table.text('revision').nullable();
    table.timestamp('observed_at', { useTz: true }).notNullable();
    table.timestamp('withdrawn_at', { useTz: true }).nullable();
    table.primary(['task_id', 'source', 'scope', 'external_id']);
  });

  await knex.schema.alterTable('board_executions', table => {
    table.text('step_id').nullable().index();
    table.text('prompt').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_executions', table => {
    table.dropIndex(['step_id']);
  });
  await knex.schema.alterTable('board_executions', table => {
    table.dropColumn('prompt');
    table.dropColumn('step_id');
  });
  await knex.schema.dropTable('board_step_causes');
  await knex.schema.dropTable('board_steps');
}

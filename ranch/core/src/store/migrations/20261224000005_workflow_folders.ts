import type { Knex } from 'knex';

/**
 * Folders of workflows and what was deleted. A deleted workflow keeps
 * its versions, as runs still follow them.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('board_workflow_folders', table => {
    table.comment('Folders people sort workflows into');
    table.text('id').primary();
    table.text('name').notNullable();
    /** Null at the top. */
    table.text('parent_id').nullable();
  });
  await knex.schema.createTable('board_workflow_places', table => {
    table.comment('Where a workflow stands in the list, or that it is deleted');
    table.text('workflow_id').primary();
    table.text('folder_id').nullable();
    table.timestamp('deleted_at', { useTz: true }).nullable();
    table.text('deleted_by').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_workflow_places');
  await knex.schema.dropTable('board_workflow_folders');
}

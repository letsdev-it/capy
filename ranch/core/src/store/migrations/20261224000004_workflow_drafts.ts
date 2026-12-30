import type { Knex } from 'knex';

/**
 * Workflows people make in the editor: who published a version, where
 * its blocks stand, and the drafts. Versions that came with Capy have nobody
 * who published them.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('board_workflows', table => {
    table.text('published_by').nullable();
    table.text('layout').nullable();
  });
  await knex.schema.createTable('board_workflow_drafts', table => {
    table.comment('Workflows people are working on, at most one draft of each');
    table.text('workflow_id').primary();
    table.text('draft').notNullable();
    table.text('layout').notNullable();
    /** The version it began from; null for a new workflow. */
    table.integer('base_version').nullable();
    /** Grows with every change, so that nobody overwrites another person. */
    table.integer('revision').notNullable();
    table.text('updated_by').notNullable();
    table.timestamp('updated_at', { useTz: true }).notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('board_workflow_drafts');
  await knex.schema.alterTable('board_workflows', table => {
    table.dropColumn('published_by');
    table.dropColumn('layout');
  });
}

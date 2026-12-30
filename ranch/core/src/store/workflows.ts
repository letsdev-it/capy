import type { Knex } from 'knex';
import {
  readWorkflow,
  type WorkflowDefinition,
  type WorkflowDraft,
  type WorkflowLayout,
} from '../domain';

/** What the editor stores: drafts, and versions people published. */

export type StoredDraft = {
  id: string;
  draft: WorkflowDraft;
  layout: WorkflowLayout;
  /** The version it began from; null for a new workflow. */
  base: number | null;
  revision: number;
  updatedBy: string;
  updatedAt: Date;
};

type Db = Knex | Knex.Transaction;

const draftFrom = (row: any): StoredDraft => ({
  id: row.workflow_id,
  draft: JSON.parse(row.draft),
  layout: JSON.parse(row.layout),
  base: row.base_version,
  revision: row.revision,
  updatedBy: row.updated_by,
  updatedAt: new Date(row.updated_at),
});

export const listDrafts = async (db: Db): Promise<StoredDraft[]> =>
  (await db('board_workflow_drafts').orderBy('workflow_id')).map(draftFrom);

export async function readDraft(
  db: Db,
  id: string,
): Promise<StoredDraft | undefined> {
  const row = await db('board_workflow_drafts')
    .where({ workflow_id: id })
    .first();
  return row && draftFrom(row);
}

/** Writes the revision after the one the draft was read with. */
export async function writeDraft(
  db: Db,
  { id, draft, layout, base, revision, updatedBy, updatedAt }: StoredDraft,
): Promise<void> {
  await db('board_workflow_drafts')
    .insert({
      workflow_id: id,
      draft: JSON.stringify(draft),
      layout: JSON.stringify(layout),
      base_version: base,
      revision,
      updated_by: updatedBy,
      updated_at: updatedAt,
    })
    .onConflict('workflow_id')
    .merge();
}

export async function deleteDraft(db: Db, id: string): Promise<void> {
  await db('board_workflow_drafts').where({ workflow_id: id }).delete();
}

/** The highest version of a workflow that was ever stored. */
export async function lastStoredVersion(db: Db, id: string): Promise<number> {
  const row = await db('board_workflows')
    .where({ id })
    .max({ last: 'version' })
    .first();
  return Number(row?.last ?? 0);
}

export async function insertVersion(
  db: Db,
  definition: WorkflowDefinition,
  layout: WorkflowLayout,
  publishedBy: string,
  now: Date,
): Promise<void> {
  await db('board_workflows').insert({
    id: definition.id,
    version: definition.version,
    definition: JSON.stringify(definition),
    layout: JSON.stringify(layout),
    published_by: publishedBy,
    created_at: now,
  });
}

export type StoredVersion = {
  definition: WorkflowDefinition;
  layout: WorkflowLayout | null;
  /** Null for a version that came with Capy. */
  publishedBy: string | null;
  createdAt: Date;
};

/** The newest first. */
export const listVersions = async (
  db: Db,
  id: string,
): Promise<StoredVersion[]> =>
  (await db('board_workflows').where({ id }).orderBy('version', 'desc')).map(
    r => ({
      definition: readWorkflow(JSON.parse(r.definition)),
      layout: r.layout ? JSON.parse(r.layout) : null,
      publishedBy: r.published_by,
      createdAt: new Date(r.created_at),
    }),
  );

/** Keeps a version that came with Capy and was not used yet. */
export async function keepVersion(
  db: Db,
  definition: WorkflowDefinition,
  now: Date,
): Promise<void> {
  const { id, version } = definition;
  await db('board_workflows')
    .insert({
      id,
      version,
      definition: JSON.stringify(definition),
      created_at: now,
    })
    .onConflict(['id', 'version'])
    .ignore();
}

/** Moves the blocks of a version on the drawing, which is not a change of it. */
export async function writeLayout(
  db: Db,
  definition: WorkflowDefinition,
  layout: WorkflowLayout,
  now: Date,
): Promise<void> {
  const { id, version } = definition;
  await db('board_workflows')
    .insert({
      id,
      version,
      // A version that came with Capy may not have been used yet.
      definition: JSON.stringify(definition),
      layout: JSON.stringify(layout),
      created_at: now,
    })
    .onConflict(['id', 'version'])
    .merge(['layout']);
}

export type Folder = { id: string; name: string; parent: string | null };
export type Place = { folder: string | null; deletedAt: Date | null };

export const listFolders = async (db: Db): Promise<Folder[]> =>
  (await db('board_workflow_folders').orderBy('name')).map(r => ({
    id: r.id,
    name: r.name,
    parent: r.parent_id,
  }));

export async function writeFolder(
  db: Db,
  { id, name, parent }: Folder,
): Promise<void> {
  await db('board_workflow_folders')
    .insert({ id, name, parent_id: parent })
    .onConflict('id')
    .merge();
}

/** What was in the folder goes one up. */
export async function deleteFolder(
  db: Db,
  { id, parent }: Folder,
): Promise<void> {
  await db('board_workflow_folders')
    .where({ parent_id: id })
    .update({ parent_id: parent });
  await db('board_workflow_places')
    .where({ folder_id: id })
    .update({ folder_id: parent });
  await db('board_workflow_folders').where({ id }).delete();
}

/** By workflow; those nobody has put anywhere are not there. */
export const readPlaces = async (db: Db): Promise<Map<string, Place>> =>
  new Map(
    (await db('board_workflow_places')).map(r => [
      r.workflow_id,
      {
        folder: r.folder_id,
        deletedAt: r.deleted_at ? new Date(r.deleted_at) : null,
      },
    ]),
  );

export async function writePlace(
  db: Db,
  workflowId: string,
  change: {
    folder_id?: string | null;
    deleted_at?: Date | null;
    deleted_by?: string | null;
    current_version?: number | null;
  },
): Promise<void> {
  await db('board_workflow_places')
    .insert({ workflow_id: workflowId, ...change })
    .onConflict('workflow_id')
    .merge(change);
}

export async function forgetPlace(db: Db, workflowId: string): Promise<void> {
  await db('board_workflow_places').where({ workflow_id: workflowId }).delete();
}

import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import {
  checkDraft,
  currentWorkflows,
  DEFAULT_WORKFLOW,
  type DraftCheck,
  draftOf,
  findWorkflow,
  isDeleted,
  isTerminal,
  ourWorkflow,
  type Problem,
  versionFrom,
  versionProblems,
  type WorkflowDefinition,
  type WorkflowDraft,
  type WorkflowLayout,
} from '../domain';
import { ConflictError, InputError, NotFoundError } from '@letsdev-it/capy-core';
import { readBoard, readLayout } from '../store/read';
import {
  deleteDraft,
  deleteFolder,
  type Folder,
  forgetPlace,
  insertVersion,
  keepVersion,
  lastStoredVersion,
  listDrafts,
  listFolders,
  listVersions,
  readDraft,
  readPlaces,
  type StoredDraft,
  writeDraft,
  writeFolder,
  writeLayout,
  writePlace,
} from '../store/workflows';
import type { ForemanInbox } from './foremanInbox';

export type OpenDraft = Pick<StoredDraft, 'draft' | 'layout' | 'base'> & {
  /** 0 until the first change is stored. */
  revision: number;
  check: DraftCheck;
};

export type Published =
  | { ok: true; version: number; created: boolean }
  | { ok: false; problems: Problem[] };

export type VersionInfo = {
  definition: WorkflowDefinition;
  layout: WorkflowLayout | null;
  /** Null for a version that came with Capy. */
  publishedBy: string | null;
  createdAt: Date | null;
  current: boolean;
  /** Runs that go on with it. */
  openRuns: number;
  /** Why it cannot be the current one. */
  problems: Problem[];
};

const CHANGED =
  'Somebody else changed this draft meanwhile. Open it again to go on.';

/**
 * The editor of workflows. Everything is written in the queue of the Ranch Foreman,
 * so a run starts either before a new version is there or after it.
 */
export class Workflows {
  constructor(
    private readonly options: {
      knex: Knex;
      inbox: Pick<ForemanInbox, 'run'>;
      now?: () => Date;
    },
  ) {}

  private get now() {
    return this.options.now?.() ?? new Date();
  }

  /** What new tasks can run, and what people are working on. */
  async list() {
    const { knex } = this.options;
    const [board, drafts, folders, places] = await Promise.all([
      readBoard(knex),
      listDrafts(knex),
      listFolders(knex),
      readPlaces(knex),
    ]);
    const all = currentWorkflows(board);
    const folderOf = (id: string) => places.get(id)?.folder ?? null;
    const workflows = await Promise.all(
      all
        .filter(w => !isDeleted(board, w.id))
        .map(async definition => ({
          definition,
          layout: await readLayout(knex, definition),
          folder: folderOf(definition.id),
          /** Tasks that would go on with it after it was deleted. */
          openTasks: board.tasks.filter(
            t =>
              (t.workflowId ?? DEFAULT_WORKFLOW) === definition.id &&
              !isTerminal(t.status),
          ).length,
          canDelete: definition.id !== DEFAULT_WORKFLOW,
        })),
    );
    return {
      workflows,
      drafts: drafts
        .filter(d => !isDeleted(board, d.id))
        .map(d => ({ ...d, folder: folderOf(d.id) })),
      folders,
      deleted: all.filter(w => isDeleted(board, w.id)),
    };
  }

  private async check(
    db: Knex | Knex.Transaction,
    id: string,
    draft: WorkflowDraft,
    current: WorkflowDefinition | undefined,
  ): Promise<DraftCheck> {
    const last = await lastStoredVersion(db, id);
    // One that came with Capy keeps its number also when nobody uses it.
    const ours = ourWorkflow(id)?.version ?? 0;
    return checkDraft(id, draft, { current, next: Math.max(last, ours) + 1 });
  }

  private async currentOf(id: string) {
    return findWorkflow(await readBoard(this.options.knex), id);
  }

  /** The draft of a workflow, or its current version to begin one with. */
  async open(id: string): Promise<OpenDraft> {
    const { knex } = this.options;
    const current = await this.currentOf(id);
    const stored = await readDraft(knex, id);
    if (stored) {
      const { draft, layout, base, revision } = stored;
      const check = await this.check(knex, id, draft, current);
      return { draft, layout, base, revision, check };
    }
    if (!current) throw new NotFoundError('Unknown workflow');
    const draft = draftOf(current);
    if (!draft) {
      throw new InputError('This workflow is too old for the editor');
    }
    return {
      draft,
      layout: (await readLayout(knex, current)) ?? {},
      base: current.version,
      revision: 0,
      check: await this.check(knex, id, draft, current),
    };
  }

  /** Stores a draft with whatever is wrong with it. */
  save(
    id: string,
    change: {
      draft: WorkflowDraft;
      layout: WorkflowLayout;
      /** The one the change was made to; 0 for the first. */
      revision: number;
    },
    user: string,
  ): Promise<{ revision: number; check: DraftCheck }> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      const [current, stored] = [
        await this.currentOf(id),
        await readDraft(knex, id),
      ];
      if ((stored?.revision ?? 0) !== change.revision) {
        throw new ConflictError(CHANGED);
      }
      const { draft, layout } = change;
      const revision = change.revision + 1;
      await writeDraft(knex, {
        id,
        draft,
        layout,
        base: stored ? stored.base : current?.version ?? null,
        revision,
        updatedBy: user,
        updatedAt: this.now,
      });
      return { revision, check: await this.check(knex, id, draft, current) };
    });
  }

  /** Every version there is, the newest first. */
  async versions(id: string): Promise<VersionInfo[]> {
    const { knex } = this.options;
    const board = await readBoard(knex);
    const current = findWorkflow(board, id);
    if (!current) throw new NotFoundError('Unknown workflow');
    const stored = await listVersions(knex, id);
    const ours = ourWorkflow(id);
    const all: Omit<VersionInfo, 'current' | 'openRuns' | 'problems'>[] = [
      ...stored,
      // Nobody has used it yet, so it is not stored.
      ...(ours && !stored.some(s => s.definition.version === ours.version)
        ? [
            {
              definition: ours,
              layout: null,
              publishedBy: null,
              createdAt: null,
            },
          ]
        : []),
    ].sort((a, b) => b.definition.version - a.definition.version);
    return all.map(version => ({
      ...version,
      current: version.definition.version === current.version,
      openRuns: board.runs!.filter(
        r =>
          r.state === 'running' &&
          r.workflow.id === id &&
          r.workflow.version === version.definition.version,
      ).length,
      problems: versionProblems(version.definition, current),
    }));
  }

  private async version(id: string, version: number): Promise<VersionInfo> {
    const found = (await this.versions(id)).find(
      v => v.definition.version === version,
    );
    if (!found) throw new NotFoundError(`There is no version ${version}`);
    return found;
  }

  /**
   * Begins the draft anew from any version. What no longer fits is shown in
   * the editor like any other problem.
   */
  clone(
    id: string,
    version: number,
    /** Of the draft it replaces; 0 when there is none. */
    revision: number,
    user: string,
  ): Promise<void> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      const { definition, layout } = await this.version(id, version);
      const draft = draftOf(definition);
      if (!draft)
        throw new InputError('This version is too old for the editor');
      const stored = await readDraft(knex, id);
      if ((stored?.revision ?? 0) !== revision)
        throw new ConflictError(CHANGED);
      await writeDraft(knex, {
        id,
        draft,
        layout: layout ?? {},
        base: (await this.currentOf(id))!.version,
        revision: revision + 1,
        updatedBy: user,
        updatedAt: this.now,
      });
    });
  }

  /**
   * New runs start with this version from now on; those that go on keep
   * theirs. Refused when the blocks or the rules do not support it any more.
   */
  makeCurrent(
    id: string,
    version: number,
  ): Promise<{ ok: true } | { ok: false; problems: Problem[] }> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      const { definition, current, problems } = await this.version(id, version);
      if (current) return { ok: true };
      if (problems.length) return { ok: false, problems };
      const [newest] = (await listVersions(knex, id)).filter(
        v => v.publishedBy,
      );
      const usual = newest?.definition.version ?? ourWorkflow(id)?.version;
      await knex.transaction(async trx => {
        await keepVersion(trx, definition, this.now);
        await writePlace(trx, id, {
          // The usual one needs no mark, so newer ones will follow it.
          current_version: version === usual ? null : version,
        });
      });
      return { ok: true };
    });
  }

  /** A workflow with nothing in it. Its id never changes, its title may. */
  create(
    id: string,
    draft: WorkflowDraft,
    folder: string | null,
    user: string,
  ): Promise<void> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      await this.folder(folder);
      if ((await this.currentOf(id)) || (await readDraft(knex, id))) {
        throw new ConflictError(`There already is a workflow ${id}`);
      }
      await writeDraft(knex, {
        id,
        draft,
        layout: {},
        base: null,
        revision: 1,
        updatedBy: user,
        updatedAt: this.now,
      });
      await writePlace(knex, id, { folder_id: folder });
    });
  }

  discard(id: string, revision: number): Promise<void> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      const stored = await readDraft(knex, id);
      if (!stored) return;
      if (stored.revision !== revision) throw new ConflictError(CHANGED);
      await deleteDraft(knex, id);
      if (!(await this.currentOf(id))) await forgetPlace(knex, id);
    });
  }

  /** The folder with that id; null is the top of the list. */
  private async folder(id: string | null): Promise<Folder | null> {
    if (id === null) return null;
    const found = (await listFolders(this.options.knex)).find(f => f.id === id);
    if (!found) throw new NotFoundError('There is no such folder');
    return found;
  }

  private async exists(id: string) {
    const known =
      (await this.currentOf(id)) ?? (await readDraft(this.options.knex, id));
    if (!known) throw new NotFoundError('Unknown workflow');
  }

  move(id: string, folder: string | null): Promise<void> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      await this.exists(id);
      await this.folder(folder);
      await writePlace(knex, id, { folder_id: folder });
    });
  }

  /**
   * Takes a workflow off the list. Its versions stay, so tasks go on with
   * them and it can be restored. One that was never published is gone.
   */
  delete(id: string, user: string): Promise<void> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      if (id === DEFAULT_WORKFLOW)
        throw new InputError(
          'Tasks that name no workflow follow this one, so it has to stay',
        );
      await this.exists(id);
      if (await this.currentOf(id)) {
        await writePlace(knex, id, { deleted_at: this.now, deleted_by: user });
        return;
      }
      await knex.transaction(async trx => {
        await deleteDraft(trx, id);
        await forgetPlace(trx, id);
      });
    });
  }

  restore(id: string): Promise<void> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      await this.exists(id);
      await writePlace(knex, id, { deleted_at: null, deleted_by: null });
    });
  }

  createFolder(name: string, parent: string | null): Promise<string> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      await this.folder(parent);
      const id = randomUUID();
      await writeFolder(knex, { id, name, parent });
      return id;
    });
  }

  changeFolder(id: string, name: string, parent: string | null) {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      await this.folder(id);
      const folders = await listFolders(knex);
      // Not into itself, also not by way of a folder that is in it.
      for (let at = parent; at !== null; ) {
        if (at === id)
          throw new InputError('A folder cannot be moved into itself');
        const above = folders.find(f => f.id === at);
        if (!above) throw new NotFoundError('There is no such folder');
        at = above.parent;
      }
      await writeFolder(knex, { id, name, parent });
    });
  }

  removeFolder(id: string): Promise<void> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      const folder = await this.folder(id);
      await knex.transaction(trx => deleteFolder(trx, folder!));
    });
  }

  /**
   * Makes the draft the current version. When only the drawing differs, the
   * current version gets the new places of its blocks instead.
   */
  publish(id: string, revision: number, user: string): Promise<Published> {
    const { knex, inbox } = this.options;
    return inbox.run(async () => {
      const stored = await readDraft(knex, id);
      if (!stored) throw new NotFoundError('There is no draft');
      if (stored.revision !== revision) throw new ConflictError(CHANGED);
      const current = await this.currentOf(id);
      const { draft } = stored;
      const { problems, changed, next } = await this.check(
        knex,
        id,
        draft,
        current,
      );
      if (problems.length) return { ok: false, problems };
      const known = [
        '#start',
        ...Object.keys(draft.blocks),
        ...draft.triggers.map(t => t.id),
      ];
      const layout = Object.fromEntries(
        Object.entries(stored.layout).filter(([key]) => known.includes(key)),
      );
      await knex.transaction(async trx => {
        if (changed) {
          const definition = versionFrom(id, next, draft);
          await insertVersion(trx, definition, layout, user, this.now);
          await writePlace(trx, id, { current_version: null });
        } else {
          await writeLayout(trx, current!, layout, this.now);
        }
        await deleteDraft(trx, id);
      });
      return {
        ok: true,
        version: changed ? next : current!.version,
        created: changed,
      };
    });
  }
}

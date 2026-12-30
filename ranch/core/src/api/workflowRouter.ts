import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod/v3';
import type { Workflows } from '../application/workflows';
import {
  blockTypeViews,
  draftOf,
  draftSchema,
  emptyDraft,
  layoutSchema,
  planWithoutCode,
  type Problem,
  type WorkflowDefinition,
  type WorkflowLayout,
  workflowView,
} from '../domain';
import { InputError } from '@letsdev-it/capy-core';
import type { Logger } from '@letsdev-it/capy-core';
import { parse } from './parse';

const idSchema = z
  .string()
  .max(60)
  .regex(/^[a-z][a-z0-9_]*$/);
const revision = z.number().int().min(0);
const createBody = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(200),
    kind: z.literal('planning').optional(),
    folder: z.string().nullable().optional(),
  })
  .strict();
const saveBody = z
  .object({ draft: draftSchema, layout: layoutSchema, revision })
  .strict();
const moveBody = z.object({ folder: z.string().nullable() }).strict();
const folderBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    parent: z.string().nullable(),
  })
  .strict();
const revisionBody = z.object({ revision }).strict();

const versionBody = z.object({ version: z.number().int().min(1) }).strict();
const cloneBody = versionBody.extend({ revision }).strict();

const reject = (res: express.Response, problems: Problem[]) =>
  res.status(400).json({
    error: 'rejected',
    rejections: problems.map(({ block, message }) => ({
      code: block ?? 'workflow',
      message,
    })),
  });

/** Null when it has blocks nobody knows any more, so it cannot be drawn. */
function viewOf(definition: WorkflowDefinition, layout: WorkflowLayout | null) {
  try {
    return { ...workflowView(definition), layout };
  } catch {
    return null;
  }
}

export type WorkflowRouterOptions = {
  workflows: Workflows;
  requireOperator: (req: express.Request) => Promise<string>;
  requireReader: (req: express.Request) => Promise<void>;
  /** The connections a block may use. */
  httpConnections: () => string[];
  logger: Logger;
};

/** HTTP API of the workflows and their editor. */
export function createWorkflowRouter({
  workflows,
  requireOperator,
  requireReader,
  httpConnections,
  logger,
}: WorkflowRouterOptions): express.Router {
  const router = Router();
  // Prompts are long; the default of 100 kB may not be enough for a draft.
  const json = express.json({ limit: '2mb' });
  const idOf = (req: express.Request) => {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) throw new InputError('Invalid workflow id');
    return id.data;
  };

  router.get('/workflows', async (req, res) => {
    await requireReader(req);
    const list = await workflows.list();
    res.json({
      workflows: list.workflows.map(({ definition, ...more }) => ({
        ...workflowView(definition),
        ...more,
      })),
      drafts: list.drafts.map(
        ({ id, draft, base, revision: of, folder, updatedBy, updatedAt }) => ({
          id,
          title: draft.title,
          base,
          revision: of,
          folder,
          updatedBy,
          updatedAt,
        }),
      ),
      folders: list.folders,
      deleted: list.deleted.map(({ id, title, version }) => ({
        id,
        title,
        version,
      })),
    });
  });

  /** The blocks there are, as each describes itself. */
  router.get('/workflows/blocks', async (req, res) => {
    await requireReader(req);
    res.json({
      blocks: blockTypeViews({
        http_connections: httpConnections().map(value => ({
          value,
          label: value,
        })),
      }),
    });
  });

  router.post('/workflows', json, async (req, res) => {
    const user = await requireOperator(req);
    const { id, title, kind, folder = null } = parse(createBody, req.body);
    // Planning is always the same few blocks, so it begins with them.
    const draft = kind
      ? { ...draftOf(planWithoutCode)!, title }
      : emptyDraft(title);
    await workflows.create(id, draft, folder, user);
    res.status(201).json({ id });
  });

  router.get('/workflows/:id/draft', async (req, res) => {
    await requireReader(req);
    res.json(await workflows.open(idOf(req)));
  });

  router.post('/workflows/:id/draft', json, async (req, res) => {
    const user = await requireOperator(req);
    res.json(await workflows.save(idOf(req), parse(saveBody, req.body), user));
  });

  router.get('/workflows/:id/versions', async (req, res) => {
    await requireReader(req);
    const versions = await workflows.versions(idOf(req));
    res.json({
      versions: versions.map(({ definition, layout, ...info }) => ({
        ...info,
        version: definition.version,
        canClone: !!draftOf(definition),
        view: viewOf(definition, layout),
      })),
    });
  });

  router.post('/workflows/:id/clone', json, async (req, res) => {
    const user = await requireOperator(req);
    const { version, revision: of } = parse(cloneBody, req.body);
    await workflows.clone(idOf(req), version, of, user);
    res.json({});
  });

  router.post('/workflows/:id/current', json, async (req, res) => {
    const user = await requireOperator(req);
    const id = idOf(req);
    const { version } = parse(versionBody, req.body);
    const done = await workflows.makeCurrent(id, version);
    if (!done.ok) {
      reject(res, done.problems);
      return;
    }
    logger.info(`Workflow ${id}@${version} made current by ${user}`);
    res.json({});
  });

  router.post('/workflows/:id/discard', json, async (req, res) => {
    await requireOperator(req);
    await workflows.discard(idOf(req), parse(revisionBody, req.body).revision);
    res.json({});
  });

  router.post('/workflows/:id/move', json, async (req, res) => {
    await requireOperator(req);
    await workflows.move(idOf(req), parse(moveBody, req.body).folder);
    res.json({});
  });

  router.post('/workflows/:id/delete', async (req, res) => {
    const user = await requireOperator(req);
    const id = idOf(req);
    await workflows.delete(id, user);
    logger.info(`Workflow ${id} deleted by ${user}`);
    res.json({});
  });

  router.post('/workflows/:id/restore', async (req, res) => {
    const user = await requireOperator(req);
    const id = idOf(req);
    await workflows.restore(id);
    logger.info(`Workflow ${id} restored by ${user}`);
    res.json({});
  });

  // Apart from `/workflows/:id`, as a workflow may be called anything.
  router.post('/workflow-folders', json, async (req, res) => {
    await requireOperator(req);
    const { name, parent } = parse(folderBody, req.body);
    res.status(201).json({ id: await workflows.createFolder(name, parent) });
  });

  router.post('/workflow-folders/:folder', json, async (req, res) => {
    await requireOperator(req);
    const { name, parent } = parse(folderBody, req.body);
    await workflows.changeFolder(req.params.folder, name, parent);
    res.json({});
  });

  router.post('/workflow-folders/:folder/delete', async (req, res) => {
    await requireOperator(req);
    await workflows.removeFolder(req.params.folder);
    res.json({});
  });

  router.post('/workflows/:id/publish', json, async (req, res) => {
    const user = await requireOperator(req);
    const id = idOf(req);
    const done = await workflows.publish(
      id,
      parse(revisionBody, req.body).revision,
      user,
    );
    if (!done.ok) {
      reject(res, done.problems);
      return;
    }
    const { version, created } = done;
    if (created) logger.info(`Workflow ${id}@${version} published by ${user}`);
    res.json({ version, created });
  });

  return router;
}

import { z } from 'zod/v3';
import Router from 'express-promise-router';
import express from 'express';
import { InputError } from '@backstage/errors';
import type {
  BackstageCredentials,
  HttpAuthService,
} from '@backstage/backend-plugin-api';
import type { ActionsRegistryService } from '@backstage/backend-plugin-api/alpha';
import { open, type Session } from '@letsdev-it/capy-specs-core';

const entity = z.object({ entityRef: z.string().min(1).max(512) }).strict();
const file = entity.extend({ path: z.string().min(1).max(1024) });
const document = file.extend({
  revision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),
});
const change = document.extend({
  title: z.string().trim().min(1).max(255),
  requestId: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/),
});
const draftNumber = z.coerce.number().int().positive().optional();
const pull = z.object({
  draft: z.boolean().optional(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  revision: z.string(),
  state: z.string(),
  branch: z.string(),
});
const commit = z.object({
  title: z.string(),
  url: z.string(),
  revision: z.string(),
  date: z.string(),
  author: z.string().optional(),
  backstageUser: z.string().optional(),
});
type Start = (credentials: BackstageCredentials) => Session;

export function operations(
  actions: ActionsRegistryService | undefined,
  httpAuth: HttpAuthService,
  start: Start,
  ranchEnabled = true,
) {
  const router = Router();
  router.use(express.json({ limit: '1mb' }));
  function operation<I extends z.AnyZodObject, O extends z.AnyZodObject>(
    path: string,
    name: string,
    description: string,
    input: I,
    output: O,
    run: (
      api: Awaited<ReturnType<typeof open>>,
      args: z.infer<I>,
    ) => Promise<z.infer<O>> | z.infer<O>,
    write = false,
  ) {
    async function invoke(credentials: BackstageCredentials, raw: unknown) {
      const args = input.safeParse(raw);
      if (!args.success) throw new InputError(args.error.message);
      const api = await open(
        start(credentials),
        args.data.entityRef,
        args.data.draftNumber,
      );
      return output.parse(await run(api, args.data));
    }
    actions?.register({
      name,
      title: description,
      description,
      attributes: { readOnly: !write, destructive: false, idempotent: true },
      schema: { input: () => input, output: (): z.AnyZodObject => output },
      action: async ({ input: args, credentials }) => ({
        output: await invoke(credentials, args),
      }),
    });
    const handler: express.RequestHandler = async (req, res) => {
      const credentials = await httpAuth.credentials(req, { allow: ['user'] });
      res.json(await invoke(credentials, write ? req.body : req.query));
    };
    if (write) router.post(path, handler);
    else router.get(path, handler);
  }
  operation(
    '/source',
    'list-documents',
    'List Markdown files and the current TechDocs revision',
    entity.extend({ draftNumber }),
    z.object({
      draftsEnabled: z.boolean(),
      storageKey: z.string(),
      branch: z.string(),
      revision: z.string(),
      files: z.array(z.string()),
      repo: z.string(),
      directory: z.string(),
      writable: z.boolean(),
      canPlan: z.boolean(),
    }),
    api => api.source(),
  );
  operation(
    '/document',
    'read-document',
    'Read a document at the listed revision',
    document.extend({ draftNumber }),
    z.object({ content: z.string() }),
    (api, args) => api.document(args.path, args.revision),
  );
  operation(
    '/history',
    'list-history',
    'List commits affecting this document',
    file.extend({ draftNumber }),
    z.object({ commits: z.array(commit) }),
    (api, args) => api.history(args.path),
  );
  if (ranchEnabled)
    operation(
      '/links',
      'list-linked-goals',
      'Check whether the source revision of each linked goal is still current',
      entity,
      z.object({
        links: z.array(
          z.object({
            goalId: z.string(),
            title: z.string(),
            path: z.string(),
            revision: z.string(),
            pullNumber: z.number().optional(),
            status: z.enum(['current', 'changed', 'unknown']),
          }),
        ),
      }),
      api => api.links(),
    );
  operation(
    '/pulls',
    'list-pulls',
    'List pull requests affecting these TechDocs',
    entity,
    z.object({ pulls: z.array(pull) }),
    api => api.pulls(),
  );
  operation(
    '/proposals',
    'propose-change',
    'Propose a Markdown replacement in a pull request. Reuse requestId on retries.',
    change.extend({ content: z.string().max(512000) }),
    pull,
    (api, { entityRef: _, ...args }) => api.propose(args),
    true,
  );
  if (ranchEnabled) {
    operation(
      '/goals',
      'plan-goal',
      'Create a Ranch goal from a document or pull request head revision. Reuse requestId on retries.',
      change.extend({
        description: z.string().max(20000).default(''),
        pullNumber: z.number().int().positive().optional(),
      }),
      z.object({ goalId: z.string() }),
      (api, { entityRef: _, ...args }) => api.goal(args),
      true,
    );
  }
  operation(
    '/drafts',
    'list-drafts',
    'List shared specification drafts',
    entity,
    z.object({ pulls: z.array(pull) }),
    api => api.drafts(),
  );
  operation(
    '/drafts/push',
    'push-draft',
    'Commit edited documents to a new or existing draft',
    change.omit({ path: true }).extend({
      number: z.number().int().positive().optional(),
      files: z
        .array(
          z
            .object({
              path: file.shape.path,
              content: z.string().max(512000),
              restore: z.boolean().optional(),
            })
            .strict(),
        )
        .min(1)
        .max(50),
    }),
    pull,
    (api, { entityRef: _, ...args }) => api.pushDraft(args),
    true,
  );
  operation(
    '/drafts/ready',
    'submit-draft',
    'Mark a draft ready for review',
    entity.extend({
      number: z.number().int().positive(),
      revision: document.shape.revision,
    }),
    pull,
    (api, args) => api.readyDraft(args.number, args.revision),
    true,
  );
  return router;
}

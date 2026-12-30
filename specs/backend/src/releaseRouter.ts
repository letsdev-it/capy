import { InputError, NotAllowedError } from '@backstage/errors';
import express from 'express';
import Router from 'express-promise-router';
import type { Knex } from 'knex';
import type { z } from 'zod/v3';
import {
  confirmationSchema,
  declarationSchema,
  releaseIdSchema,
  ReleaseStore,
} from './releaseStore';

export { migrateReleases } from './releaseStore';

type ReleaseDependencies = {
  knex: Knex;
  operator: (req: express.Request) => Promise<string>;
  checkGoal: (req: express.Request, id: string) => Promise<void>;
  confirmOperator?: (req: express.Request) => Promise<string>;
};

function parse<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  input: unknown,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new InputError(
      parsed.error.issues
        .map(issue => `${issue.path.join('.') || 'request'}: ${issue.message}`)
        .join('. '),
    );
  }
  return parsed.data;
}

export function allowReleaseReporter(subject: string, allowed?: string[]) {
  if (!allowed?.includes(subject)) {
    throw new NotAllowedError('Release reporter access required');
  }
  return subject;
}

export async function requireReleaseReporter(
  req: express.Request,
  confirmOperator: ReleaseDependencies['confirmOperator'],
) {
  if (!confirmOperator)
    throw new NotAllowedError('Release reporting is disabled');
  return confirmOperator(req);
}

export function registerReleases(
  router: express.Router,
  deps: ReleaseDependencies,
): void {
  const store = new ReleaseStore(deps.knex);
  const routes = Router();
  routes.post('/releases', express.json(), async (req, res) => {
    const operator = await deps.operator(req);
    const input = parse(declarationSchema, req.body);
    await deps.checkGoal(req, input.goalId);
    const result = await store.declare(input, operator);
    res.status(result.created ? 201 : 200).json(result.release);
  });
  routes.get('/releases/:releaseId', async (req, res) => {
    await deps.operator(req);
    const releaseId = parse(releaseIdSchema, req.params.releaseId);
    res.json(await store.get(releaseId, goalId => deps.checkGoal(req, goalId)));
  });
  routes.post(
    '/releases/:releaseId/confirmations',
    express.json(),
    async (req, res) => {
      const reporter = await requireReleaseReporter(req, deps.confirmOperator);
      const releaseId = parse(releaseIdSchema, req.params.releaseId);
      const input = parse(confirmationSchema, req.body);
      const result = await store.confirm(releaseId, input, reporter);
      res.status(result.created ? 201 : 200).json(result.release);
    },
  );
  router.use(routes);
}

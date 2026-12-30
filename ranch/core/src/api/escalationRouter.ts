import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod/v3';
import type { Knex } from 'knex';
import { listEscalations } from '../store/read';
import { InputError } from '@letsdev-it/capy-core';
import type { Escalations } from '../application/escalations';

const id = z.string().min(1).max(200);
const reply = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('permission'),
      id,
      decision: z.enum(['once', 'reject']),
      message: z.string().trim().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('form'),
      id,
      answer: z.record(
        z.union([
          z.string().max(10000),
          z.number().finite(),
          z.boolean(),
          z.array(z.string().max(1000)).max(100),
        ]),
      ),
    })
    .strict(),
]);

export function createEscalationRouter(
  db: Knex,
  service: Escalations,
  requireOperator: (req: express.Request) => Promise<string>,
  deliverAnswers: () => void,
) {
  const router = Router();
  router.get('/escalations', async (req, res) => {
    await requireOperator(req);
    const filter = z
      .object({ taskId: id.optional(), capyId: id.optional() })
      .strict()
      .safeParse(req.query);
    if (!filter.success || (!filter.data.taskId && !filter.data.capyId))
      throw new InputError('A task or Capy is required');
    res
      .set('Cache-Control', 'no-store')
      .json({ escalations: await listEscalations(db, filter.data) });
  });
  router.post('/escalations/:id/answer', express.json(), async (req, res) => {
    const actor = await requireOperator(req);
    const input = reply.safeParse(req.body);
    if (!input.success) throw new InputError('Invalid reply');
    const result = await service.answer(req.params.id, input.data, actor);
    deliverAnswers();
    res.set('Cache-Control', 'no-store').status(202).json(result);
  });
  return router;
}

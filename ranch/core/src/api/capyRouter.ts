import express from 'express';
import type { Herds } from '../application/herds';
import { InputError, NotFoundError } from '@letsdev-it/capy-core';
import { z } from 'zod/v3';
import Router from 'express-promise-router';
import type { Knex } from 'knex';
import { capiesView, herdsView, overviewView } from '../domain';
import {
  readBoard,
  readHerds,
  readHosts,
  readOverviewBoard,
} from '../store/read';

export type CapyRouterOptions = {
  knex: Knex;
  herds: Pick<Herds, 'setEnabled'>;
  requireOperator: (req: express.Request) => Promise<string>;
  /** Throws unless the request may read herds and the board. */
  requireReader: (req: express.Request) => Promise<void>;
  /** A host silent for longer is offline. */
  heartbeatTimeoutMs: number;
};

/**
 * Capy API reads: the overview, hosts, herds and Capies. The
 * board itself is served by the board router. Operator changes go through Herds.
 */
export function createCapyRouter(options: CapyRouterOptions): express.Router {
  const { knex, requireReader, heartbeatTimeoutMs } = options;
  const router = Router();

  const preference = z.object({ enabled: z.boolean() }).strict();
  for (const kind of ['host', 'herd'] as const) {
    router.put(`/${kind}s/:name`, express.json(), async (req, res) => {
      await options.requireOperator(req);
      const input = preference.safeParse(req.body);
      if (!input.success)
        throw new InputError('Expected a boolean enabled flag');
      const { enabled } = input.data;
      if (!(await options.herds.setEnabled(kind, req.params.name, enabled))) {
        throw new NotFoundError(`Unknown ${kind}`);
      }
      res.json({ enabled });
    });
  }

  router.get('/herds', async (req, res) => {
    await requireReader(req);
    const [hosts, herds, board] = await Promise.all([
      readHosts(knex),
      readHerds(knex),
      readBoard(knex),
    ]);
    res.json(herdsView(hosts, herds, board, heartbeatTimeoutMs, new Date()));
  });

  router.get('/capies', async (req, res) => {
    await requireReader(req);
    res.json({ capies: capiesView(await readBoard(knex), new Date()) });
  });

  router.get('/overview', async (req, res) => {
    await requireReader(req);
    const [hosts, herds, { board, activity }] = await Promise.all([
      readHosts(knex),
      readHerds(knex),
      readOverviewBoard(knex),
    ]);
    const now = new Date();

    res.json({
      ...overviewView(hosts, herds, board, heartbeatTimeoutMs, now),
      capacity: herdsView(hosts, herds, board, heartbeatTimeoutMs, now),
      activity,
    });
  });
  return router;
}

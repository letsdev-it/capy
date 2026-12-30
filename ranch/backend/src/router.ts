import { HttpAuthService } from '@backstage/backend-plugin-api';
import {
  AuthenticationError,
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
  ServiceUnavailableError,
} from '@backstage/errors';
import type { EnrollmentStore } from './enrollment';
import { z } from 'zod/v3';
import express from 'express';
import Router from 'express-promise-router';
import { isHostName, registrationSchema } from './capyModel';
import { isHostOnline, type CapyCore } from '@letsdev-it/capy-ranch-core';
import { CapyRegistryService } from './registry';
import { RunnerHub, RunnerUnavailableError } from './runnerHub';
import type { CapabilityCheck } from './capabilityChecks';

export async function createRouter(options: {
  httpAuth: HttpAuthService;
  requireOperator: (req: express.Request) => Promise<string>;
  registry: CapyRegistryService;
  /** Hosts, herds and the board live in Core; the catalog only shows hosts and herds. */
  core: Pick<CapyCore, 'herds' | 'runner'>;
  hub: RunnerHub;
  enrollment: EnrollmentStore;
  heartbeatTimeoutMs: number;
  capabilityChecks?: CapabilityCheck[];
}): Promise<express.Router> {
  const {
    httpAuth,
    requireOperator,
    registry,
    core,
    hub,
    heartbeatTimeoutMs,
    enrollment,
  } = options;
  const router = Router();
  router.use(express.json());

  router.post('/enrollment/tokens', async (req, res) => {
    await requireOperator(req);
    res
      .set('Cache-Control', 'no-store')
      .status(201)
      .json(await enrollment.issue());
  });
  router.get('/enrollment/hosts', async (req, res) => {
    await requireOperator(req);
    res
      .set('Cache-Control', 'no-store')
      .json({ hosts: await enrollment.list() });
  });
  router.delete('/enrollment/hosts/:name', async (req, res) => {
    await requireOperator(req);
    const host = req.params.name.toLowerCase();
    if (!isHostName(host) || !(await enrollment.revoke(host))) {
      throw new NotFoundError('No active runner credential');
    }
    hub.disconnect(host);
    res.status(204).end();
  });
  router.post('/enrollment/exchange', async (req, res) => {
    const input = z
      .object({
        host: z.string().refine(isHostName),
        token: z.string().min(1).max(256),
      })
      .safeParse(req.body);
    if (!input.success) throw new InputError('Invalid enrollment request');
    const host = input.data.host.toLowerCase();
    const result = await enrollment.exchange(input.data.token, host);
    hub.disconnect(host);
    res.set('Cache-Control', 'no-store').status(201).json(result);
  });

  async function requireHost(req: express.Request) {
    if (!isHostName(req.params.name))
      throw new InputError('Invalid host name');
    if (req.path.toLowerCase().startsWith('/enrollment/')) {
      const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
      if (
        !token ||
        (await enrollment.authenticate(token)) !== req.params.name.toLowerCase()
      ) {
        throw new AuthenticationError('Invalid runner credential');
      }
    } else {
      const credentials = await httpAuth.credentials(req, { allow: ['service'] });
      if (!(await hub.mayActAsHost(req.params.name, credentials.principal.subject))) {
        throw new NotAllowedError('Invalid host identity');
      }
    }
  }

  router.get(
    ['/hosts/:name/capability-checks', '/enrollment/hosts/:name/capability-checks'],
    async (req, res) => {
      await requireHost(req);
      res.set('Cache-Control', 'no-store').json({ checks: options.capabilityChecks ?? [] });
    },
  );

  // Same registry for enrolled runners and service clients.
  router.put(
    ['/hosts/:name/registration', '/enrollment/hosts/:name/registration'],
    async (req, res) => {
      await requireHost(req);
      const parsed = registrationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new InputError(`Invalid registration: ${parsed.error.message}`);
      }
      const registered = await core.herds.register(
        req.params.name,
        parsed.data,
      );
      if (!registered.ok) {
        throw new ConflictError(
          `Herd names already registered by another host: ${registered.conflicts
            .map(c => `${c.herd} (${c.host})`)
            .join(', ')}`,
        );
      }
      await registry.register(req.params.name, registered.snapshot);
      res.status(202).end();
    },
  );

  // Session preview. The runner is asked only when someone opens the
  // preview; Core keeps no session content.

  router.get('/capies/:capyId/session', async (req, res) => {
    await httpAuth.credentials(req, { allow: ['user', 'service'] });
    const capy = await core.runner.capy(req.params.capyId);
    if (!capy) throw new NotFoundError(`No Capy ${req.params.capyId}`);
    const host = await core.herds.host(capy.host);
    if (!host || !isHostOnline(host, heartbeatTimeoutMs, new Date())) {
      throw new ServiceUnavailableError(`Host ${capy.host} is offline`);
    }
    let result;
    try {
      result = await hub.request(capy.host, {
        type: 'session.history',
        capy: capy.capyId,
      });
    } catch (error) {
      if (error instanceof RunnerUnavailableError) {
        throw new ServiceUnavailableError(error.message);
      }
      throw error;
    }
    if (!result.ok) throw new ServiceUnavailableError(result.error);
    if (!('history' in result)) throw new Error('Unexpected runner answer');
    res.json(result.history);
  });

  return router;
}

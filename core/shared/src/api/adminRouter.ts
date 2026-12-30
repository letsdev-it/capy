import express from 'express';
import Router from 'express-promise-router';
import type { IntegrationSettings } from '../application/settings';

export type AdminRouterOptions = {
  settings: Pick<IntegrationSettings, 'read' | 'test' | 'save'>;
  /** Throws unless the request may read and change integration settings. */
  requireSettingsOperator: (req: express.Request) => Promise<void>;
};

/**
 * Admin API: the integration settings. Kept apart from the Capy
 * API because it needs its own permission: whoever watches the herds does
 * not have to manage integrations.
 */
export function createAdminRouter(options: AdminRouterOptions): express.Router {
  const { settings, requireSettingsOperator } = options;
  const router = Router();
  router.use('/settings', express.json());

  router.get('/settings', async (req, res) => {
    await requireSettingsOperator(req);
    res.set('Cache-Control', 'no-store').json(settings.read());
  });
  router.post('/settings/test', async (req, res) => {
    await requireSettingsOperator(req);
    res.json(await settings.test(req.body));
  });
  router.put('/settings', async (req, res) => {
    await requireSettingsOperator(req);
    res.set('Cache-Control', 'no-store').json(await settings.save(req.body));
  });

  return router;
}

import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { actionsRegistryServiceRef } from '@backstage/backend-plugin-api/alpha';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import {
  createSpecsRouter,
  specsVersion,
  type SpecProviderRegistration,
} from '@letsdev-it/capy-specs-backend';
import {
  capyRegistryServiceRef,
  startRanch,
  ranchVersion,
  type RanchGoals,
} from '@letsdev-it/capy-ranch-backend';
import express from 'express';
import { version } from '../package.json';
import {
  createRequireOperator,
  createRequireSettingsOperator,
} from './operator';
import { httpProvider, readHttpCredentials } from './providers/http';
import {
  createAdminRouter,
  IntegrationSettings,
  migrateSettings,
} from '@letsdev-it/capy-core';
import {
  capyIntegrationsExtensionPoint,
  type IntegrationProvider,
} from '@letsdev-it/capy-node';

/**
 * Capy: the Backstage host of Ranch, Specs and shared integration settings.
 *
 * Integration modules supply credential references and migration defaults.
 * The current Git configuration lives in the Capy database.
 *
 * @public
 */
export const capyPlugin = createBackendPlugin({
  pluginId: 'capy',
  register(env) {
    const providers: IntegrationProvider[] = [];
    env.registerExtensionPoint(capyIntegrationsExtensionPoint, {
      register(provider) {
        providers.push(provider);
      },
    });
    env.registerInit({
      deps: {
        catalog: catalogServiceRef,
        auth: coreServices.auth,
        actionsRegistry: actionsRegistryServiceRef,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        database: coreServices.database,
        logger: coreServices.logger,
        lifecycle: coreServices.lifecycle,
        scheduler: coreServices.scheduler,
        config: coreServices.rootConfig,
        discovery: coreServices.discovery,
        registry: capyRegistryServiceRef,
      },
      async init({
        catalog,
        auth,
        actionsRegistry,
        httpAuth,
        httpRouter,
        database,
        logger,
        lifecycle,
        scheduler,
        config,
        discovery,
        registry,
      }) {
        const knex = await database.getClient();
        if (!database.migrations?.skip) {
          await migrateSettings(knex);
        }
        const connectors = providers
          .map(({ descriptor, packageVersion }) => ({
            name: descriptor.title,
            version: packageVersion,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        providers.push(httpProvider(readHttpCredentials(config)));
        const settings = new IntegrationSettings(knex, providers);
        await settings.init();
        const requireOperator = createRequireOperator(httpAuth);
        // Admin API: integration settings, for the settings operators only.
        httpRouter.use(
          createAdminRouter({
            settings,
            requireSettingsOperator: createRequireSettingsOperator(
              requireOperator,
              config.getOptionalStringArray('capy.settingsOperators'),
            ),
          }),
        );
        const ranchEnabled =
          config.getOptionalBoolean('capy.modules.ranch.enabled') ?? true;
        const specsEnabled =
          config.getOptionalBoolean('capy.modules.specs.enabled') ?? true;
        const modules = [
          { name: 'Core', version },
          ...(ranchEnabled ? [{ name: 'Ranch', version: ranchVersion }] : []),
          ...(specsEnabled ? [{ name: 'Specs', version: specsVersion }] : []),
        ];
        httpRouter.use(
          express.Router().get('/about', (_req, res) => {
            res.set('Cache-Control', 'no-store').json({ modules, connectors });
          }),
        );
        const mountSpecs = async (ranch?: RanchGoals) => {
          if (!specsEnabled) return;
          const adapters = new Map<string, SpecProviderRegistration>();
          const grants =
            config.getOptionalConfigArray('capy.modules.specs.sources') ?? [];
          for (const grant of grants) {
            const host = grant.getString('host');
            if (adapters.has(host)) continue;
            for (const connector of providers) {
              const provider = connector.createSpecs?.(host, async id =>
                settings
                  .read()
                  .items.find(
                    item =>
                      item.enabled &&
                      item.kind === 'connection' &&
                      item.provider === connector.descriptor.id &&
                      item.id === id,
                  ),
              );
              if (!provider) continue;
              if (adapters.has(host))
                throw new Error(`Duplicate Specs connector for ${host}`);
              adapters.set(host, { provider });
            }
            if (!adapters.has(host))
              throw new Error(`Missing Capy Specs connector for ${host}`);
          }
          const specs = await createSpecsRouter({
            database,
            config,
            httpAuth,
            auth,
            catalog,
            actions: actionsRegistry,
            ranch,
            providers: adapters,
          });
          httpRouter.use(express.Router().use('/specs', specs));
        };
        if (!ranchEnabled) {
          await mountSpecs();
          return;
        }
        await startRanch({
          actionsRegistry,
          auth,
          config,
          discovery,
          httpAuth,
          httpRouter,
          knex,
          lifecycle,
          logger,
          registry,
          requireOperator,
          scheduler,
          settings,
          skipMigrations: database.migrations?.skip,
          onGoalsReady: mountSpecs,
        });
      },
    });
  },
});

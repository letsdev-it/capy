import {
  createFrontendModule,
  configApiRef,
} from '@backstage/frontend-plugin-api';
import catalogPlugin, {
  CatalogIndexPage,
} from '@backstage/plugin-catalog/alpha';
import {
  EntityCardBlueprint,
  EntityContentBlueprint,
} from '@backstage/plugin-catalog-react/alpha';
import type { Entity } from '@backstage/catalog-model';
import { ranchEnabled } from './ranchEnabled';

const CAPY_API_VERSION = 'fabric.io/v1alpha1';

const isCapyEntity = (entity: Entity) =>
  entity.apiVersion === CAPY_API_VERSION &&
  ['AgentHost', 'AgentHerd'].includes(entity.kind);

const capySpecCard = EntityCardBlueprint.makeWithOverrides({
  name: 'capy-spec',
  factory(originalFactory, { apis, config }) {
    const enabled = ranchEnabled(apis.get(configApiRef));
    return originalFactory(
      {
        type: 'content',
        filter: entity => enabled && isCapyEntity(entity),
        loader: () => import('./CapySpecCard').then(m => <m.CapySpecCard />),
      },
      { config: enabled ? config : { ...config, filter: undefined } },
    );
  },
});

const ranchEntityContent = (name: string, kind: string) =>
  EntityContentBlueprint.makeWithOverrides({
    name,
    factory(originalFactory, { apis, config }) {
      const enabled = ranchEnabled(apis.get(configApiRef));
      return originalFactory(
        {
          path: '/capies',
          title: 'Capies',
          filter: entity =>
            enabled && isCapyEntity(entity) && entity.kind === kind,
          loader: () =>
            import('./CatalogCapies').then(m => <m.CatalogCapies />),
        },
        { config: enabled ? config : { ...config, filter: undefined } },
      );
    },
  });

// The catalog index page has no config for table columns, so swap in the same
// page component with a columns function. Path and route stay as they were.
const catalogIndexPage = catalogPlugin.getExtension('page:catalog').override({
  factory(originalFactory, { apis }) {
    if (!ranchEnabled(apis.get(configApiRef))) return originalFactory();
    return originalFactory({
      params: {
        loader: () =>
          import('./CapyCatalogColumns').then(m => (
            <CatalogIndexPage columns={m.capyCatalogColumns} />
          )),
      },
    });
  },
});

export const capyCatalogModule = createFrontendModule({
  pluginId: 'catalog',
  extensions: [
    capySpecCard,
    ranchEntityContent('capies', 'AgentHerd'),
    ranchEntityContent('host-capies', 'AgentHost'),
  ],
});

// Opt in separately so installing Capy preserves the host's catalog layout.
export const capyCatalogColumnsModule = createFrontendModule({
  pluginId: 'catalog',
  extensions: [catalogIndexPage],
});

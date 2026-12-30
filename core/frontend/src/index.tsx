import {
  configApiRef,
  type ConfigApi,
  createFrontendPlugin,
  createRouteRef,
  PageBlueprint,
} from '@backstage/frontend-plugin-api';
import DashboardIcon from '@material-ui/icons/Dashboard';
import { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import { ranchEnabled } from '@letsdev-it/capy-ranch';

export {
  capyCatalogModule,
  capyCatalogColumnsModule,
} from '@letsdev-it/capy-ranch';

const specsEnabled = (config?: ConfigApi) =>
  config?.getOptionalBoolean('capy.modules.specs.enabled') ?? true;

const specs = EntityContentBlueprint.makeWithOverrides({
  name: 'specs',
  factory(originalFactory, { apis, config }) {
    const appConfig = apis.get(configApiRef);
    const enabled = specsEnabled(appConfig);
    return originalFactory(
      {
        path: '/specs',
        title: 'Specs',
        filter: entity =>
          enabled &&
          ['domain', 'system', 'component'].includes(
            entity.kind.toLowerCase(),
          ) &&
          Boolean(
            entity.metadata.annotations?.['backstage.io/techdocs-ref'] ||
              entity.metadata.annotations?.['backstage.io/techdocs-entity'],
          ),
        loader: () =>
          import('@letsdev-it/capy-specs').then(m => (
            <m.ThemedSpecsPage ranchEnabled={ranchEnabled(appConfig)} />
          )),
      },
      { config: enabled ? config : { ...config, filter: undefined } },
    );
  },
});

const rootRouteRef = createRouteRef();

const capyPage = PageBlueprint.makeWithOverrides({
  factory(originalFactory, { apis }) {
    const config = apis.get(configApiRef);
    return originalFactory({
      path: '/capy',
      routeRef: rootRouteRef,
      noHeader: true,
      title: 'Capy',
      icon: <DashboardIcon fontSize="inherit" />,
      loader: () =>
        import('./CapyPage').then(m => (
          <m.CapyPage ranchEnabled={ranchEnabled(config)} />
        )),
    });
  },
});

export default createFrontendPlugin({
  pluginId: 'capy',
  routes: { root: rootRouteRef },
  extensions: [capyPage, specs],
});

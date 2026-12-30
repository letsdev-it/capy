import {
  coreServices,
  createBackendModule,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { ServiceUnavailableError } from '@backstage/errors';
import type { HostSnapshot } from '@letsdev-it/capy-ranch-core';
import {
  getCompoundEntityRef,
  RELATION_DEPENDENCY_OF,
  RELATION_DEPENDS_ON,
} from '@backstage/catalog-model';
import {
  CatalogProcessor,
  catalogProcessingExtensionPoint,
  EntityProvider,
  EntityProviderConnection,
  processingResult,
} from '@backstage/plugin-catalog-node';
import {
  CAPY_API_VERSION,
  HERD_KIND,
  hostEntities,
  herdSpecSchema,
  HOST_KIND,
  hostSpecSchema,
  locationOf,
} from './capyModel';
import { capyRegistryServiceRef } from './registry';

/** Validates AgentHost/AgentHerd and links each herd to its host. */
export const capyProcessor: CatalogProcessor = {
  getProcessorName: () => 'CapyProcessor',
  async validateEntityKind({ apiVersion, kind, spec }) {
    if (apiVersion !== CAPY_API_VERSION) return false;
    if (kind !== HOST_KIND && kind !== HERD_KIND) return false;
    const schema = kind === HOST_KIND ? hostSpecSchema : herdSpecSchema;
    const parsed = schema.safeParse(spec);
    if (!parsed.success) {
      throw new Error(`Invalid ${kind}: ${parsed.error.message}`);
    }
    return true;
  },
  async postProcessEntity(entity, _location, emit) {
    if (entity.apiVersion === CAPY_API_VERSION && entity.kind === HERD_KIND) {
      const herd = getCompoundEntityRef(entity);
      const host = {
        kind: HOST_KIND,
        namespace: herd.namespace,
        name: String(entity.spec?.host),
      };
      emit(
        processingResult.relation({
          source: herd,
          type: RELATION_DEPENDS_ON,
          target: host,
        }),
      );
      emit(
        processingResult.relation({
          source: host,
          type: RELATION_DEPENDENCY_OF,
          target: herd,
        }),
      );
    }
    return entity;
  },
};

/**
 * Publishes the hosts and herds of Capy Core as catalog entities.
 * Core is the source of truth; this is its projection. Uses delta mutations only:
 * entities persist in the catalog across restarts and are never removed by
 * the provider, so withdrawn herds stay until an administrator deletes them.
 */
export class CapyEntityProvider implements EntityProvider {
  private connection?: EntityProviderConnection;

  constructor(private readonly logger: LoggerService) {}

  getProviderName() {
    return 'capy-registration';
  }

  async connect(connection: EntityProviderConnection) {
    this.connection = connection;
  }

  async register(host: string, snapshot: HostSnapshot) {
    if (!this.connection) {
      throw new ServiceUnavailableError('Catalog is not connected yet');
    }
    const { entities, active, withdrawn } = hostEntities(snapshot);
    await this.connection.applyMutation({
      type: 'delta',
      added: entities.map(entity => ({
        entity,
        locationKey: locationOf(host),
      })),
      removed: [],
    });
    this.logger.info(
      `Registered host ${host} with ${active} herd(s)${
        withdrawn ? `, ${withdrawn} withdrawn` : ''
      }`,
    );
  }
}

export const catalogModuleCapy = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'capy',
  register(env) {
    env.registerInit({
      deps: {
        config: coreServices.rootConfig,
        catalogProcessing: catalogProcessingExtensionPoint,
        logger: coreServices.logger,
        registry: capyRegistryServiceRef,
      },
      async init({ catalogProcessing, logger, registry, config }) {
        if (config.getOptionalBoolean('capy.modules.ranch.enabled') === false)
          return;
        const provider = new CapyEntityProvider(logger);
        catalogProcessing.addProcessor(capyProcessor);
        catalogProcessing.addEntityProvider(provider);
        registry.attach((host, snapshot) => provider.register(host, snapshot));
      },
    });
  },
});

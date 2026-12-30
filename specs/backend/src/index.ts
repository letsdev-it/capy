import { version } from '../package.json';
import type {
  AuthService,
  DatabaseService,
  HttpAuthService,
} from '@backstage/backend-plugin-api';
import type { ActionsRegistryService } from '@backstage/backend-plugin-api/alpha';
import type { Config } from '@backstage/config';
import { InputError, NotAllowedError } from '@backstage/errors';
import type { CatalogService } from '@backstage/plugin-catalog-node';
import {
  makeLinks,
  type PlanningRequest,
  type Provider,
} from '@letsdev-it/capy-specs-core';
import { operations } from './operations';
import {
  allowReleaseReporter,
  migrateReleases,
  registerReleases,
} from './releaseRouter';
import {
  access,
  canonical,
  resolveSource,
  type Grant,
  type SourceResolver,
} from './sources';

export type { SourceResolver, Grant } from './sources';
export type {
  Source,
  Provider,
  Snapshot,
  Proposal,
  Pull,
  Commit,
} from '@letsdev-it/capy-specs-core';

export type SpecProviderRegistration = {
  provider: Provider;
  resolver?: SourceResolver;
};

export type SpecsRouterOptions = {
  config: Config;
  httpAuth: HttpAuthService;
  database: DatabaseService;
  auth: AuthService;
  catalog: CatalogService;
  actions?: ActionsRegistryService;
  providers: ReadonlyMap<string, SpecProviderRegistration>;
  ranch?: {
    plan(body: PlanningRequest, user: string): Promise<{ goalId: string }>;
    checkGoal(id: string): Promise<void>;
  };
};

export async function createSpecsRouter({
  config,
  httpAuth,
  database,
  auth,
  catalog,
  actions,
  providers,
  ranch,
}: SpecsRouterOptions): Promise<import('express').Router> {
  const ranchEnabled = Boolean(ranch);
  const grants =
    config.getOptional<Grant[]>('capy.modules.specs.sources') ?? [];
  const knex = await database.getClient();
  const links = await makeLinks(knex);
  await migrateReleases(knex);
  const router = operations(
    actions,
    httpAuth,
    credentials => {
      if (!auth.isPrincipal(credentials, 'user'))
        throw new NotAllowedError('Sign in to use Capy Specs');
      const user = credentials.principal.userEntityRef;
      if (user === 'user:default/guest')
        throw new NotAllowedError('A named account is required for Capy Specs');
      return {
        user,
        links,
        async resolve(ref) {
          const { grant, writable, canPlan } = access(grants, ref, user);
          const source = await resolveSource(
            grant,
            id => catalog.getEntityByRef(id, { credentials }),
            providers.get(grant.host)?.resolver,
          );
          return {
            entityRef: canonical(ref),
            source,
            writable,
            canPlan: ranchEnabled && canPlan,
            related: grant.related,
            workflow: grant.workflow,
          };
        },
        provider(source) {
          const registration = providers.get(source.host);
          if (!registration)
            throw new InputError(
              `Missing Capy Specs provider for ${source.host}`,
            );
          return registration.provider;
        },
        async plan(body) {
          if (!ranch) throw new InputError('Ranch is disabled');
          return ranch.plan(body, user);
        },
      };
    },
    ranchEnabled,
  );
  registerReleases(router, {
    knex,
    async operator(req) {
      const { principal } = await httpAuth.credentials(req, {
        allow: ['user'],
      });
      const user = principal.userEntityRef;
      if (
        user === 'user:default/guest' ||
        !config
          .getOptionalStringArray('capy.modules.specs.releaseOperators')
          ?.includes(user)
      )
        throw new NotAllowedError('Release operator access required');
      return user;
    },
    async confirmOperator(req) {
      const { principal } = await httpAuth.credentials(req, {
        allow: ['service'],
      });
      return allowReleaseReporter(
        principal.subject,
        config.getOptionalStringArray('capy.modules.specs.releaseReporters'),
      );
    },
    async checkGoal(_req, id) {
      // The release router verifies the signed-in operator before this lookup.
      if (!ranch)
        throw new InputError('Ranch is required to link a release to a goal');
      await ranch.checkGoal(id);
    },
  });
  return router;
}

export const specsVersion: string = version;

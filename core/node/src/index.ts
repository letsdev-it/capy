import { createExtensionPoint } from '@backstage/backend-plugin-api';
import type {
  IntegrationProvider as CoreIntegrationProvider,
  Item,
} from '@letsdev-it/capy-core';
import type { Provider as SpecsProvider } from '@letsdev-it/capy-specs-core';

/**
 * The integration contracts live in Capy Core. Provider modules keep
 * importing them from here.
 */
export {
  GITHUB_APP_ROLES,
  GithubAppError,
  ROLE_PERMISSIONS,
  ROLE_SCOPE,
  fullCommitId,
  githubRepo,
} from '@letsdev-it/capy-core';
export type {
  Access,
  Connections,
  Field,
  GithubAppRole,
  GithubPermissions,
  GitCredentials,
  GitDevBranches as DevBranches,
  GitDevCheck as DevCheck,
  GitReader,
  GitWriter,
  GitReviewSnapshot as ReviewSnapshot,
  GitRuntime,
  InstallationToken,
  Item,
  Kind,
  GoalSource,
  Provider,
  SourceItem,
  SourceRuntime,
} from '@letsdev-it/capy-core';

/** Shared connectors may expose documentation operations to the Specs module. */
export interface IntegrationProvider extends CoreIntegrationProvider {
  /** Release of the installed connector, independent of the settings schema version. */
  packageVersion?: string;
  createSpecs?(
    host: string,
    resolveConnection: (id: string) => Promise<Item | undefined>,
  ): SpecsProvider | undefined;
}

export const capyIntegrationsExtensionPoint = createExtensionPoint<{
  register(provider: IntegrationProvider): void;
}>({ id: 'capy.integrations' });

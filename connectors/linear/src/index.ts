import { version as packageVersion } from '../package.json';
import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import type { Config } from '@backstage/config';
import {
  capyIntegrationsExtensionPoint,
  githubRepo,
  type Connections,
  type IntegrationProvider,
  type Item,
} from '@letsdev-it/capy-node';
import { LinearConnection } from './linear';
import { LinearSource } from './source';
import { readLinearCredentials } from './config';

const providerId = 'linear';

export function createLinearProvider(config: Config): IntegrationProvider {
  const configuredCredentials = readLinearCredentials(config);
  const credentials = new Map(configuredCredentials.map(c => [c.id, c.auth]));
  const descriptor = {
    id: providerId,
    title: 'Linear',
    version: 1,
    credentials: [...credentials.keys()].map(id => ({ id, label: id })),
    fields: {
      connection: [
        {
          key: 'credential',
          label: 'Credential',
          type: 'credential' as const,
          required: true,
        },
      ],
      source: [
        {
          key: 'connection',
          label: 'Connection',
          type: 'connection' as const,
          required: true,
        },
        {
          key: 'teams',
          label: 'Teams',
          type: 'list' as const,
          required: true,
          help: 'Their keys, e.g. WEB, as in WEB-12',
        },
        {
          key: 'label',
          label: 'Label',
          type: 'text' as const,
          required: true,
          default: 'capy-goal',
          help: 'Every open issue with it becomes a goal, also those that have it already',
        },
        {
          key: 'workflow',
          label: 'Who divides the goals',
          type: 'planning' as const,
          required: true,
        },
        {
          key: 'repository',
          label: 'Repository',
          type: 'text' as const,
          help: 'owner/name, for issues without a label that names one',
        },
        {
          key: 'baseBranch',
          label: 'Base branch',
          type: 'text' as const,
          help: 'Of that repository, for reading and for pull requests; main when empty',
        },
        {
          key: 'startedStatus',
          label: 'Status when Capy works on it',
          type: 'text' as const,
          help: '“In Progress” when empty',
        },
        {
          key: 'doneStatus',
          label: 'Status when it is done',
          type: 'text' as const,
          help: '“Done” when empty',
        },
      ],
    },
  };
  const authOf = (connection: Item | undefined) => {
    const id = connection?.config.credential;
    const auth = typeof id === 'string' ? credentials.get(id) : undefined;
    if (!auth) throw new Error('Linear credential was not found');
    return auth;
  };
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() : '';
  const validateSource = (item: Item, connections: Connections) => {
    const { connection, teams, repository } = item.config;
    const known = connections.get(text(connection));
    if (known?.kind !== 'connection' || known.provider !== providerId)
      throw new Error('Select a Linear connection');
    if (
      !Array.isArray(teams) ||
      !teams.length ||
      teams.some(t => !/^[A-Za-z0-9]+$/.test(text(t)))
    )
      throw new Error('Name the keys of the teams, e.g. WEB');
    if (!text(item.config.label) || !text(item.config.workflow))
      throw new Error('A label and a workflow are needed');
    if (text(repository) && !githubRepo(text(repository)))
      throw new Error('The repository has to be owner/name');
    const branch = text(item.config.baseBranch);
    if (branch && (!text(repository) || !/^[\w][\w./-]*$/.test(branch)))
      throw new Error('The branch has to belong to a repository');
  };
  const provider: IntegrationProvider = {
    packageVersion,
    descriptor,
    seed: [],
    validate(item, connections) {
      if (item.provider !== providerId)
        throw new Error('Item provider must be linear');
      if (!item.id.trim() || !item.name.trim())
        throw new Error('Item id and name are required');
      if (item.kind === 'source') {
        validateSource(item, connections);
        return;
      }
      if (item.kind !== 'connection')
        throw new Error(
          'Linear provider supports connections and sources only',
        );
      if (Object.keys(item.config).some(k => k !== 'credential'))
        throw new Error('Unknown Linear connection setting');
      const credential = item.config.credential;
      if (typeof credential !== 'string' || !credentials.has(credential))
        throw new Error('Select a configured Linear credential');
    },
    async test(connection) {
      if (
        connection.kind !== 'connection' ||
        connection.provider !== providerId
      )
        throw new Error('Expected a Linear connection');
      const credentialId = connection.config.credential;
      const auth =
        typeof credentialId === 'string'
          ? credentials.get(credentialId)
          : undefined;
      if (!auth) throw new Error('Linear credential was not found');
      await new LinearConnection(auth).testConnection();
    },
    createSource(item, connections) {
      validateSource(item, connections);
      const connection = connections.get(text(item.config.connection));
      return {
        id: item.id,
        name: item.name,
        provider: providerId,
        workflow: text(item.config.workflow),
        repo: githubRepo(text(item.config.repository)) ?? null,
        baseBranch: text(item.config.baseBranch) || null,
        source: new LinearSource(new LinearConnection(authOf(connection)), {
          teams: (item.config.teams as string[]).map(text),
          label: text(item.config.label),
          statuses: {
            started: text(item.config.startedStatus) || undefined,
            done: text(item.config.doneStatus) || undefined,
          },
        }),
      };
    },
  };
  return provider;
}

export default createBackendModule({
  pluginId: 'capy',
  moduleId: 'linear',
  register(env) {
    env.registerInit({
      deps: {
        providers: capyIntegrationsExtensionPoint,
        config: coreServices.rootConfig,
      },
      init: async ({ providers, config }) =>
        providers.register(createLinearProvider(config)),
    });
  },
});

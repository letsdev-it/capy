import type { RootConfigService } from '@backstage/backend-plugin-api';
import type { IntegrationProvider, Item } from '@letsdev-it/capy-node';

/**
 * Connections for HTTP requests of workflows. Settings hold the address;
 * the secret comes from the configuration, with the only origin it may go to,
 * so nobody can send it elsewhere by changing the address.
 */

type Credential = {
  id: string;
  origin: string;
  header: string;
  value: string;
};

const KEY = 'capy.credentials.http';
const TEST_LIMIT_MS = 10_000;

export function readHttpCredentials(config: RootConfigService): Credential[] {
  const seen = new Set<string>();
  return (config.getOptionalConfigArray(KEY) ?? []).map((entry, i) => {
    const path = `${KEY}[${i}]`;
    const id = entry.getString('id');
    if (seen.has(id)) throw new Error(`${path}.id: ${id} is listed twice`);
    seen.add(id);
    const origin = entry.getString('origin');
    if (originOf(origin) !== origin)
      throw new Error(`${path}.origin must be like https://api.example.com`);
    const header = entry.getOptionalString('header') ?? 'authorization';
    const scheme =
      entry.getOptionalString('scheme') ??
      (header.toLowerCase() === 'authorization' ? 'Bearer' : '');
    const token = entry.getString('token');
    return { id, origin, header, value: scheme ? `${scheme} ${token}` : token };
  });
}

function originOf(address: string): string | undefined {
  try {
    const url = new URL(address);
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function httpProvider(credentials: Credential[]): IntegrationProvider {
  const credentialOf = ({ config }: Item) =>
    credentials.find(c => c.id === config.credential);
  const connect = (item: Item) => {
    const credential = credentialOf(item);
    return {
      baseUrl: String(item.config.baseUrl),
      headers: credential ? { [credential.header]: credential.value } : {},
    };
  };
  return {
    descriptor: {
      id: 'http',
      title: 'HTTP',
      version: 1,
      credentials: credentials.map(({ id, origin }) => ({
        id,
        label: `${id} (${origin})`,
      })),
      fields: {
        connection: [
          {
            key: 'baseUrl',
            label: 'Base URL',
            type: 'text',
            required: true,
            help: 'Requests of workflows only add a path to it.',
          },
          {
            key: 'credential',
            label: 'Credential',
            type: 'credential',
            help: `From ${KEY}; goes only to its own origin.`,
          },
        ],
      },
    },
    seed: [],
    validate(item) {
      const { baseUrl } = item.config;
      const origin =
        typeof baseUrl === 'string' ? originOf(baseUrl) : undefined;
      if (!origin) throw new Error('Not an HTTP address');
      const url = new URL(String(baseUrl));
      if (url.username || url.password || url.search || url.hash)
        throw new Error('Only the address and a path');
      const credential = credentialOf(item);
      if (credential && credential.origin !== origin)
        throw new Error('The credential belongs to another address');
    },
    async test(item) {
      const { baseUrl, headers } = connect(item);
      const response = await fetch(baseUrl, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(TEST_LIMIT_MS),
      });
      await response.body?.cancel();
      // Any other answer shows that somebody is there.
      if ([401, 403].includes(response.status))
        throw new Error('The credential was refused');
    },
    createHttp: connect,
  };
}

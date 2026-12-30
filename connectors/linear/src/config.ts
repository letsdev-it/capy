import { type Config } from '@backstage/config';
import { LinearError } from './linear';

export type LinearAuthConfig =
  | {
      /** Static token (mode A). */
      token: string;
      tokenType: 'oauth' | 'apiKey';
      url: string;
    }
  | {
      /** OAuth client_credentials app actor token (mode B). */
      clientId: string;
      clientSecret: string;
      scopes: string[];
      tokenUrl: string;
      url: string;
    };

/** Auth entries are supplied to integration providers, never exposed in UI items. */
export type LinearCredential = { id: string; auth: LinearAuthConfig };

const DEFAULT_URL = 'https://api.linear.app/graphql';
const DEFAULT_TOKEN_URL = 'https://api.linear.app/oauth/token';
const DEFAULT_SCOPES = ['read', 'write'];

const fail = (message: string): never => {
  throw new LinearError(message, 'config');
};

export function readLinearCredentials(config: Config): LinearCredential[] {
  const entries =
    config.getOptionalConfigArray('capy.credentials.linear') ?? [];
  const ids = new Set<string>();
  return entries.map((entry, i) => {
    const path = `capy.credentials.linear[${i}]`;
    const id = requiredText(entry, path, 'id');
    if (ids.has(id)) fail(`${path}.id: credential ${id} is listed twice`);
    ids.add(id);
    return { id, auth: readAuth(entry, path, true) };
  });
}

function readAuth(
  linear: Config,
  linearPath: string,
  withId = false,
): LinearAuthConfig {
  only(linear, linearPath, [
    ...(withId ? ['id'] : []),
    'token',
    'tokenType',
    'clientId',
    'clientSecret',
    'scopes',
    'tokenUrl',
    'url',
  ]);
  const httpsUrl = (key: string, fallback: string) => {
    const value = text(linear, linearPath, key) ?? fallback;
    try {
      if (new URL(value).protocol !== 'https:') throw new Error('not https');
    } catch {
      fail(`${linearPath}.${key} must be an https URL`);
    }
    return value;
  };
  const url = httpsUrl('url', DEFAULT_URL);
  const hasStatic = linear.has('token') || linear.has('tokenType');
  const hasClient =
    linear.has('clientId') ||
    linear.has('clientSecret') ||
    linear.has('scopes') ||
    linear.has('tokenUrl');
  if (hasStatic && hasClient) {
    fail(
      `${linearPath}: use either token (+ tokenType) or clientId + clientSecret, not both`,
    );
  }
  if (!hasStatic && !hasClient) {
    fail(
      `${linearPath}: set either token or clientId + clientSecret to authenticate`,
    );
  }
  let linearAuth: LinearAuthConfig;
  if (hasClient) {
    const rawScopes: unknown = linear.getOptional('scopes');
    let scopes = DEFAULT_SCOPES;
    if (rawScopes !== undefined) {
      const list = Array.isArray(rawScopes) ? rawScopes : [rawScopes];
      if (
        !list.length ||
        list.some(
          v => typeof v !== 'string' || !v.trim() || /[\s,]/.test(v.trim()),
        )
      ) {
        fail(
          `${linearPath}.scopes must be a non-empty list of scope names without commas or spaces`,
        );
      }
      scopes = (list as string[]).map(v => v.trim());
    }
    linearAuth = {
      clientId: requiredText(linear, linearPath, 'clientId'),
      clientSecret: requiredText(linear, linearPath, 'clientSecret'),
      scopes,
      tokenUrl: httpsUrl('tokenUrl', DEFAULT_TOKEN_URL),
      url,
    };
  } else {
    const tokenType = text(linear, linearPath, 'tokenType') ?? 'oauth';
    if (tokenType !== 'oauth' && tokenType !== 'apiKey') {
      fail(`${linearPath}.tokenType must be oauth or apiKey`);
    }
    linearAuth = {
      token: requiredText(linear, linearPath, 'token'),
      tokenType: tokenType as 'oauth' | 'apiKey',
      url,
    };
  }

  return linearAuth;
}

function only(config: Config, path: string, allowed: string[]) {
  for (const key of config.keys()) {
    if (!allowed.includes(key)) {
      fail(
        `Unknown setting ${path}.${key}; expected one of ${allowed.join(', ')}`,
      );
    }
  }
}

function text(config: Config, path: string, key: string) {
  const value = config.getOptional(key);
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    fail(`${path}.${key} must be a non-empty string`);
  }
  return (value as string).trim();
}

function requiredText(config: Config, path: string, key: string) {
  return text(config, path, key) ?? fail(`${path}.${key} is required`);
}

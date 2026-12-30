import { z } from 'zod/v3';
import { choice } from './base';
import { type Action, type ActionResult, registerAction } from './actions';

/**
 * Sends a request to another system and gives its answer. A connection
 * of Settings says where to and with which secrets. The workflow adds only the
 * path and the body, as a variable may hold what a Capy wrote.
 */

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

const config = z
  .object({
    /** The id of a connection in Settings. */
    connection: z.string().min(1),
    method: z.enum(METHODS),
    path: z.string().regex(/^\/(?!\/)/, 'has to begin with one slash'),
    /** JSON; every text in it may have variables. */
    body: z.unknown().optional(),
    /** Whether it may be sent again when nobody knows what came of it. */
    repeat_safe: z.boolean().optional(),
  })
  .strict()
  .refine(c => c.method !== 'GET' || c.body === undefined, {
    message: 'a GET request has no body',
  });
type Config = z.infer<typeof config>;
type Request = Pick<Config, 'connection' | 'method' | 'path' | 'body'>;

/** Every text of a JSON value, or the value with other texts. */
const texts = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object'
    ? Object.values(value).flatMap(texts)
    : [];
};
const mapTexts = (value: unknown, change: (t: string) => unknown): unknown => {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map(v => mapTexts(v, change));
  return value && typeof value === 'object'
    ? Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, mapTexts(v, change)]),
      )
    : value;
};

const MAX_BODY = 64 * 1024;

async function readBody(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader && size < MAX_BODY) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader?.cancel();
  const text = Buffer.concat(chunks).subarray(0, MAX_BODY).toString('utf8');
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The address, or undefined when the path would leave the connection. */
export function addressOf(baseUrl: string, path: string): URL | undefined {
  const [plain] = path.split(/[?#]/);
  let segments: string[];
  try {
    segments = plain.split('/').map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (
    /[\\\s]/.test(path) ||
    path.startsWith('//') ||
    segments.some(s => s === '.' || s === '..')
  )
    return undefined;
  const base = new URL(baseUrl);
  const url = new URL(base.origin + base.pathname.replace(/\/+$/, '') + path);
  return url.origin === base.origin ? url : undefined;
}

/** Errors from before anything was sent. */
const NOT_SENT = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
];

function codeOf(error: unknown): string | undefined {
  const { cause, code } = error as { cause?: any; code?: string };
  return cause?.code ?? cause?.errors?.[0]?.code ?? code;
}

const httpRequest: Action<Config, Request> = {
  type: 'http_request',
  version: 1,
  title: 'HTTP request',
  description: 'Sends a request through a connection and gives the answer.',
  config,
  fields: [
    {
      kind: 'source',
      key: 'connection',
      label: 'Connection',
      source: 'http_connections',
      help: 'Connections are added in Settings',
    },
    choice(
      'method',
      'Method',
      Object.fromEntries(METHODS.map(method => [method, method])),
    ),
    { kind: 'text', key: 'path', label: 'Path', variables: true },
    {
      kind: 'json',
      key: 'body',
      label: 'Body',
      help: 'JSON; its texts may have variables',
      optional: true,
    },
    {
      kind: 'flag',
      key: 'repeat_safe',
      label: 'Safe to send again when the outcome is not known',
    },
  ],
  initial: { connection: '', method: 'GET', path: '/' },
  describe: ({ connection, method, path, body }, show) => [
    { label: 'Request', value: `${method} ${show(path)}` },
    { label: 'Connection', value: connection },
    ...(body === undefined
      ? []
      : [{ label: 'Body', value: show(JSON.stringify(body, null, 2)) }]),
  ],
  templates: ({ path, body }) => [path, ...texts(body)],
  outputs: [{ id: 'done', label: '' }],
  variables: { status: 'number', body: 'json' },
  save: (_previous, { status, body }) => ({ status, body }),
  target: ({ connection }) => connection,
  repeatable: ({ method, repeat_safe: safe }) => safe ?? method === 'GET',
  prepare: ({ connection, method, path, body }, fill) => ({
    connection,
    method,
    path: fill.text(path, encodeURIComponent),
    ...(body === undefined
      ? {}
      : { body: mapTexts(body, text => fill.value(text)) }),
  }),
  run: async (request, { key, signal, connection, fetch }) => {
    const target = connection(request.connection);
    if (!target) {
      return {
        kind: 'failed',
        reason: `There is no enabled HTTP connection ${request.connection}`,
      };
    }
    const url = addressOf(target.baseUrl, request.path);
    if (!url) {
      return {
        kind: 'failed',
        reason: `The path ${request.path} leaves the connection`,
      };
    }
    let status: number;
    let body: unknown;
    try {
      const response = await fetch(url, {
        method: request.method,
        // Secrets last, so nothing here can replace them.
        headers: {
          accept: 'application/json, text/*;q=0.9, */*;q=0.1',
          'idempotency-key': key,
          ...(request.body === undefined
            ? {}
            : { 'content-type': 'application/json' }),
          ...target.headers,
        },
        ...(request.body === undefined
          ? {}
          : { body: JSON.stringify(request.body) }),
        // Another address would get the secrets as well.
        redirect: 'manual',
        signal,
      });
      status = response.status;
      body = await readBody(response);
    } catch (error) {
      const code = codeOf(error);
      if (code && NOT_SENT.includes(code))
        return {
          kind: 'failed',
          reason: `No connection: ${code}`,
          retry: true,
        };
      return {
        kind: 'unknown',
        reason: signal.aborted
          ? 'There was no answer in time'
          : `The connection broke${code ? `: ${code}` : ''}`,
      };
    }
    return judge(status, body);
  },
  show: ({ status }) => (status ? `Status ${status}` : ''),
};

/** What an answer says about whether the request was carried out. */
function judge(status: number, body: unknown): ActionResult {
  const output = { status, body };
  if (status >= 200 && status < 300) return { kind: 'done', output };
  const reason = `The answer was ${status}`;
  if (status >= 500) return { kind: 'unknown', reason };
  return {
    kind: 'failed',
    reason,
    retry: status === 408 || status === 429,
    output,
  };
}

registerAction(httpRequest);

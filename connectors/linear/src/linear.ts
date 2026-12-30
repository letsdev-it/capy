import { z } from 'zod/v3';
import type { LinearAuthConfig } from './config';

/*
 * Linear API facts this connection relies on:
 * - GraphQL over HTTPS; an OAuth token goes in `Authorization: Bearer <t>`, a
 *   personal API key as `Authorization: <key>`.
 * - App actor tokens: `POST /oauth/token` (form-encoded `grant_type=
 *   client_credentials`, `scope` comma-separated, `client_id`, `client_secret`)
 *   returns `{ access_token, token_type, expires_in (~30 days), scope }` with no
 *   refresh token. Renewal means requesting a new token; the token is fetched
 *   lazily, cached in memory, renewed when under an hour is left, and a GraphQL
 *   401 drops it and retries the query once. The secret and tokens never reach
 *   logs or error messages.
 * - Rate limiting arrives as HTTP 429 or as a GraphQL error with
 *   `extensions.code = RATELIMITED`.
 */

export type LinearErrorCategory =
  | 'request'
  | 'status'
  | 'response'
  | 'rate_limited'
  | 'config';

/** A failed Linear request or invalid Linear configuration. */
export class LinearError extends Error {
  name = 'LinearError';
  constructor(message: string, readonly category: LinearErrorCategory) {
    super(message);
  }
}

const envelope = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        message: z.string(),
        extensions: z
          .object({ code: z.string().optional() })
          .passthrough()
          .optional(),
      }),
    )
    .optional(),
});

type Request = typeof fetch;

const REFRESH_MARGIN_MS = 60 * 60 * 1000;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().positive(),
});
const tokenErrorSchema = z
  .object({
    error: z.string().optional(),
    error_description: z.string().optional(),
  })
  .passthrough();

type ClientCredentials = Extract<LinearAuthConfig, { clientId: string }>;

/** Supplies the Authorization header value; owns the client_credentials token. */
class TokenProvider {
  private cached?: { header: string; expiresAt: number };
  private inflight?: Promise<string>;

  constructor(
    private readonly auth: LinearAuthConfig,
    private readonly request: Request,
    private readonly now: () => number,
  ) {}

  async header(): Promise<string> {
    const auth = this.auth;
    if (!('clientId' in auth)) {
      return auth.tokenType === 'oauth' ? `Bearer ${auth.token}` : auth.token;
    }
    if (this.cached && this.cached.expiresAt - this.now() > REFRESH_MARGIN_MS) {
      return this.cached.header;
    }
    return this.refresh(auth);
  }

  /** Whether a 401 can be answered by fetching a new token. */
  get renewable() {
    return 'clientId' in this.auth;
  }

  invalidate() {
    this.cached = undefined;
  }

  private refresh(auth: ClientCredentials) {
    this.inflight ??= this.fetchToken(auth).finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async fetchToken(auth: ClientCredentials): Promise<string> {
    let response: Response;
    try {
      response = await this.request(auth.tokenUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          scope: auth.scopes.join(','),
          client_id: auth.clientId,
          client_secret: auth.clientSecret,
        }).toString(),
      });
    } catch (error) {
      throw new LinearError(
        `Linear token request failed: ${(error as Error)?.name ?? 'error'}`,
        'request',
      );
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (response.status !== 200) {
      const detail = tokenErrorSchema.safeParse(body);
      const text = detail.success
        ? [detail.data.error, detail.data.error_description]
            .filter(Boolean)
            .join(': ')
        : '';
      throw new LinearError(
        `Linear token endpoint returned HTTP ${response.status}${
          text ? `: ${text.split(auth.clientSecret).join('***')}` : ''
        }`,
        'status',
      );
    }
    const parsed = tokenSchema.safeParse(body);
    if (!parsed.success) {
      throw new LinearError(
        'Linear token endpoint returned an unexpected response',
        'response',
      );
    }
    const header = `Bearer ${parsed.data.access_token}`;
    this.cached = {
      header,
      expiresAt: this.now() + parsed.data.expires_in * 1000,
    };
    return header;
  }
}

/** A connection to Linear: owns the token and runs GraphQL requests. */
export class LinearConnection {
  private readonly tokens: TokenProvider;

  constructor(
    private readonly auth: LinearAuthConfig,
    private readonly request: Request = fetch,
    now: () => number = Date.now,
  ) {
    this.tokens = new TokenProvider(auth, request, now);
  }

  async testConnection() {
    await this.graphql(
      'query CapyConnection { viewer { id } }',
      {},
      z.object({ viewer: z.object({ id: z.string().min(1) }) }),
    );
  }

  async graphql<T>(
    query: string,
    variables: Record<string, unknown>,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    let response = await this.send(query, variables);
    if (response.status === 401 && this.tokens.renewable) {
      // The token may have been revoked or expired early: renew once.
      this.tokens.invalidate();
      response = await this.send(query, variables);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const parsed = envelope.safeParse(body);
    const rateLimited =
      response.status === 429 ||
      (parsed.success &&
        !!parsed.data.errors?.some(e => e.extensions?.code === 'RATELIMITED'));
    if (rateLimited) {
      throw new LinearError('Linear rate limit reached', 'rate_limited');
    }
    if (response.status !== 200) {
      throw new LinearError(
        `Linear returned HTTP ${response.status}`,
        'status',
      );
    }
    if (!parsed.success) {
      throw new LinearError(
        'Linear returned an unexpected response',
        'response',
      );
    }
    if (parsed.data.errors?.length) {
      throw new LinearError(
        `Linear returned errors: ${parsed.data.errors
          .map(e => e.message)
          .join('; ')}`,
        'response',
      );
    }
    const data = schema.safeParse(parsed.data.data);
    if (!data.success) {
      throw new LinearError(
        'Linear returned an unexpected response',
        'response',
      );
    }
    return data.data;
  }

  private async send(query: string, variables: Record<string, unknown>) {
    const authorization = await this.tokens.header();
    try {
      return await this.request(this.auth.url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: authorization,
        },
        body: JSON.stringify({ query, variables }),
      });
    } catch (error) {
      throw new LinearError(
        `Linear request failed: ${(error as Error)?.name ?? 'error'}`,
        'request',
      );
    }
  }
}

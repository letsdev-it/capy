import type { LinearAuthConfig } from './config';
import { LinearConnection, LinearError } from './linear';

const defaultAuth: LinearAuthConfig = {
  token: 'tok',
  tokenType: 'oauth',
  url: 'https://linear.test/gql',
};
const viewer = { data: { viewer: { id: 'app' } } };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function reader(responses: Array<unknown | Response>, auth = defaultAuth) {
  const calls: Array<{ url: string; init: any; body: any }> = [];
  const queue = [...responses];
  const fetchFn = jest.fn(async (url: any, init: any) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = queue.shift();
    return next instanceof Response ? next : json(next);
  });
  return { reader: new LinearConnection(auth, fetchFn as any), calls };
}

describe('LinearConnection transport', () => {
  it('maps HTTP 500 to status', async () => {
    const { reader: r } = reader([json({}, 500)]);
    await expect(r.testConnection()).rejects.toMatchObject({
      name: 'LinearError',
      category: 'status',
    });
  });

  it('maps HTTP 429 and RATELIMITED to rate_limited', async () => {
    await expect(
      reader([json({}, 429)]).reader.testConnection(),
    ).rejects.toMatchObject({ category: 'rate_limited' });
    await expect(
      reader([
        json(
          {
            errors: [
              { message: 'slow down', extensions: { code: 'RATELIMITED' } },
            ],
          },
          400,
        ),
      ]).reader.testConnection(),
    ).rejects.toMatchObject({ category: 'rate_limited' });
  });

  it('maps GraphQL errors and schema mismatches to response', async () => {
    await expect(
      reader([
        json({ errors: [{ message: 'bad filter' }] }),
      ]).reader.testConnection(),
    ).rejects.toMatchObject({ category: 'response' });
    await expect(
      reader([
        json({ data: { issues: { nodes: [{ id: 1 }] } } }),
      ]).reader.testConnection(),
    ).rejects.toMatchObject({ category: 'response' });
  });

  it('maps a failed fetch to request without leaking the token', async () => {
    const r = new LinearConnection(defaultAuth, (async () => {
      throw new TypeError('boom tok');
    }) as any);
    const error = await r.testConnection().catch(e => e);
    expect(error).toBeInstanceOf(LinearError);
    expect(error.category).toBe('request');
    expect(error.message).not.toContain('tok');
  });

  it('sends Bearer for oauth and the bare key for apiKey', async () => {
    const oauth = reader([viewer]);
    await oauth.reader.testConnection();
    expect(oauth.calls[0].init.headers.Authorization).toBe('Bearer tok');
    expect(oauth.calls[0].url).toBe('https://linear.test/gql');
    const key = reader([viewer], {
      token: 'lin_api_x',
      tokenType: 'apiKey',
      url: 'https://linear.test/gql',
    });
    await key.reader.testConnection();
    expect(key.calls[0].init.headers.Authorization).toBe('lin_api_x');
  });
});

describe('LinearConnection client credentials', () => {
  const SECRET = 'super-secret-value';
  const hour = 60 * 60 * 1000;
  const creds = (): LinearAuthConfig => ({
    clientId: 'cid',
    clientSecret: SECRET,
    scopes: ['read', 'write'],
    tokenUrl: 'https://linear.test/token',
    url: 'https://linear.test/gql',
  });
  const tokenBody = (access_token: string, expires_in = 30 * 24 * 3600) => ({
    access_token,
    token_type: 'Bearer',
    expires_in,
    scope: 'read write',
  });

  function setup(
    tokens: Array<unknown | Response | (() => Promise<Response>)>,
    graphql: Array<unknown | Response>,
  ) {
    const clock = { t: 1_000_000 };
    const tokenCalls: Array<{ init: any }> = [];
    const gqlCalls: Array<{ init: any }> = [];
    const tokenQueue = [...tokens];
    const gqlQueue = [...graphql];
    const fetchFn = jest.fn(async (url: any, init: any) => {
      const isToken = url === 'https://linear.test/token';
      (isToken ? tokenCalls : gqlCalls).push({ init });
      const next = (isToken ? tokenQueue : gqlQueue).shift();
      if (typeof next === 'function') return next();
      return next instanceof Response ? next : json(next);
    });
    const r = new LinearConnection(creds(), fetchFn as any, () => clock.t);
    return { r, clock, tokenCalls, gqlCalls };
  }

  it('requests a form-encoded token lazily and sends it as Bearer', async () => {
    const { r, tokenCalls, gqlCalls } = setup([tokenBody('t1')], [viewer]);
    expect(tokenCalls).toHaveLength(0);
    await r.testConnection();
    expect(tokenCalls).toHaveLength(1);
    const { init } = tokenCalls[0];
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.headers['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    const form = new URLSearchParams(init.body);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('scope')).toBe('read,write');
    expect(form.get('client_id')).toBe('cid');
    expect(form.get('client_secret')).toBe(SECRET);
    expect(gqlCalls[0].init.headers.Authorization).toBe('Bearer t1');
  });

  it('reuses the token across queries', async () => {
    const { r, tokenCalls } = setup([tokenBody('t1')], [viewer, viewer]);
    await r.testConnection();
    await r.testConnection();
    expect(tokenCalls).toHaveLength(1);
  });

  it('renews when less than an hour remains', async () => {
    const { r, clock, tokenCalls, gqlCalls } = setup(
      [tokenBody('t1', 3 * 3600), tokenBody('t2')],
      [viewer, viewer, viewer],
    );
    await r.testConnection();
    clock.t += 2 * hour - 1000; // 1h + 1s left
    await r.testConnection();
    expect(tokenCalls).toHaveLength(1);
    clock.t += 2000; // under 1h left
    await r.testConnection();
    expect(tokenCalls).toHaveLength(2);
    expect(gqlCalls.map(c => c.init.headers.Authorization)).toEqual([
      'Bearer t1',
      'Bearer t1',
      'Bearer t2',
    ]);
  });

  it('on 401 fetches a new token and retries once', async () => {
    const { r, tokenCalls, gqlCalls } = setup(
      [tokenBody('t1'), tokenBody('t2')],
      [json({}, 401), viewer],
    );
    await r.testConnection();
    expect(tokenCalls).toHaveLength(2);
    expect(gqlCalls.map(c => c.init.headers.Authorization)).toEqual([
      'Bearer t1',
      'Bearer t2',
    ]);
  });

  it('fails with status when the retry is also 401', async () => {
    const { r, tokenCalls, gqlCalls } = setup(
      [tokenBody('t1'), tokenBody('t2')],
      [json({}, 401), json({}, 401), viewer],
    );
    await expect(r.testConnection()).rejects.toMatchObject({
      category: 'status',
    });
    expect(tokenCalls).toHaveLength(2);
    expect(gqlCalls).toHaveLength(2);
  });

  it('does not retry a 401 for a static token', async () => {
    const { reader: r, calls } = reader([json({}, 401), viewer]);
    await expect(r.testConnection()).rejects.toMatchObject({
      category: 'status',
    });
    expect(calls).toHaveLength(1);
  });

  it('shares one in-flight token request between concurrent queries', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { r, tokenCalls } = setup(
      [
        async () => {
          await gate;
          return json(tokenBody('t1'));
        },
      ],
      [viewer, viewer],
    );
    const both = Promise.all([r.testConnection(), r.testConnection()]);
    await new Promise(resolve => setTimeout(resolve, 0));
    release();
    await both;
    expect(tokenCalls).toHaveLength(1);
  });

  it('maps a token endpoint 400 to status without the secret', async () => {
    const { r } = setup(
      [
        json(
          {
            error: 'invalid_client',
            error_description: `Client does not support the client_credentials grant type (${SECRET})`,
          },
          400,
        ),
      ],
      [],
    );
    const error = await r.testConnection().catch(e => e);
    expect(error).toBeInstanceOf(LinearError);
    expect(error.category).toBe('status');
    expect(error.message).toContain('invalid_client');
    expect(error.message).toContain('does not support the client_credentials');
    expect(error.message).not.toContain(SECRET);
  });

  it('maps token transport failures and bad bodies', async () => {
    const down = new LinearConnection(creds(), (async () => {
      throw new TypeError(`boom ${SECRET}`);
    }) as any);
    const error = await down.testConnection().catch(e => e);
    expect(error.category).toBe('request');
    expect(error.message).not.toContain(SECRET);
    await expect(
      setup([{ access_token: 'x' }], []).r.testConnection(),
    ).rejects.toMatchObject({ category: 'response' });
  });

  it('retries the token request after a failure', async () => {
    const { r, tokenCalls } = setup([json({}, 500), tokenBody('t1')], [viewer]);
    await expect(r.testConnection()).rejects.toMatchObject({
      category: 'status',
    });
    await r.testConnection();
    expect(tokenCalls).toHaveLength(2);
  });
});

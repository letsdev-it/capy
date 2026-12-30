import { ConfigReader } from '@backstage/config';
import { readLinearCredentials } from './config';

const read = (linear: unknown) =>
  readLinearCredentials(
    new ConfigReader({ capy: { credentials: { linear } } } as any),
  );

describe('readLinearCredentials', () => {
  it('returns nothing without credentials', () => {
    expect(readLinearCredentials(new ConfigReader({}))).toEqual([]);
  });

  it('reads a static token with defaults', () => {
    expect(read([{ id: 'a', token: 'secret-token' }])).toEqual([
      {
        id: 'a',
        auth: {
          token: 'secret-token',
          tokenType: 'oauth',
          url: 'https://api.linear.app/graphql',
        },
      },
    ]);
  });

  it('reads client credentials with default and custom scopes', () => {
    const creds = { clientId: 'cid', clientSecret: 'csecret' };
    const [a, b] = read([
      { id: 'a', ...creds },
      {
        id: 'b',
        ...creds,
        scopes: ['read'],
        tokenUrl: 'https://auth.test/token',
        url: 'https://api.test/graphql',
      },
    ]);
    expect(a.auth).toEqual({
      ...creds,
      scopes: ['read', 'write'],
      tokenUrl: 'https://api.linear.app/oauth/token',
      url: 'https://api.linear.app/graphql',
    });
    expect(b.auth).toEqual({
      ...creds,
      scopes: ['read'],
      tokenUrl: 'https://auth.test/token',
      url: 'https://api.test/graphql',
    });
  });

  it.each([
    [
      [
        { id: 'a', token: 't' },
        { id: 'a', token: 't' },
      ],
      'credential a is listed twice',
    ],
    [[{ id: 'a', token: 't', extra: 1 }], 'Unknown setting'],
    [[{ id: 'a', token: 't', tokenType: 'basic' }], 'tokenType'],
    [[{ id: 'a' }], 'set either token or'],
    [
      [{ id: 'a', token: 't', clientId: 'i', clientSecret: 's' }],
      'use either token',
    ],
    [[{ id: 'a', tokenType: 'apiKey' }], 'token is required'],
    [[{ id: 'a', clientId: 'i' }], 'clientSecret is required'],
    [[{ id: 'a', clientSecret: 's' }], 'clientId is required'],
    [[{ id: 'a', clientId: 'i', clientSecret: 's', scopes: [] }], 'scopes'],
    [
      [{ id: 'a', clientId: 'i', clientSecret: 's', scopes: ['a,b'] }],
      'scopes',
    ],
    [
      [{ id: 'a', clientId: 'i', clientSecret: 's', tokenUrl: 'http://x' }],
      'tokenUrl must be an https URL',
    ],
    [[{ id: 'a', token: 't', url: 'http://x' }], 'url must be an https URL'],
  ])('rejects invalid config %#', (linear, message) => {
    expect(() => read(linear)).toThrow(message);
  });
});

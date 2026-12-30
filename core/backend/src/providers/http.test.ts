import { mockServices } from '@backstage/backend-test-utils';
import type { Item } from '@letsdev-it/capy-node';
import { httpProvider, readHttpCredentials } from './http';

const read = (http: object[]) =>
  readHttpCredentials(
    mockServices.rootConfig({
      data: { capy: { credentials: { http } } } as any,
    }),
  );
const ci = { id: 'ci', origin: 'https://ci.example', token: 'secret' };
const item = (config: object): Item => ({
  id: 'x',
  name: 'X',
  kind: 'connection',
  provider: 'http',
  enabled: true,
  version: 1,
  config: config as Item['config'],
});

describe('HTTP connections', () => {
  it('sends the token as the configuration says', () => {
    const provider = httpProvider(
      read([ci, { ...ci, id: 'key', header: 'x-api-key' }]),
    );
    const headers = (credential?: string) =>
      provider.createHttp!(
        item({ baseUrl: 'https://ci.example/v1', credential }),
      );
    expect(headers('ci')).toEqual({
      baseUrl: 'https://ci.example/v1',
      headers: { authorization: 'Bearer secret' },
    });
    expect(headers('key').headers).toEqual({ 'x-api-key': 'secret' });
    expect(headers().headers).toEqual({});
    expect(JSON.stringify(provider.descriptor)).not.toContain('secret');
  });

  it('lets a credential go only to its own origin', () => {
    const { validate } = httpProvider(read([ci]));
    const check = (baseUrl: unknown, credential?: string) => () =>
      validate(item({ baseUrl, credential }), new Map());
    expect(check('https://ci.example/v1', 'ci')).not.toThrow();
    expect(check('https://evil.example', 'ci')).toThrow('another address');
    expect(check('http://ci.example', 'ci')).toThrow('another address');
    expect(check('ftp://ci.example')).toThrow('Not an HTTP address');
    expect(check('https://me:pw@ci.example')).toThrow('Only the address');
    expect(check('https://ci.example?x=1')).toThrow('Only the address');
  });

  it.each([
    [[ci, ci], 'listed twice'],
    [[{ ...ci, origin: 'https://ci.example/path' }], 'origin must be'],
    [[{ id: 'ci', origin: ci.origin }], 'token'],
  ])('refuses a wrong configuration %#', (http, message) => {
    expect(() => read(http)).toThrow(message);
  });
});

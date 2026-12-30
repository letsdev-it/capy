import { ConfigReader } from '@backstage/config';
import { createLinearProvider } from './index';

const root = new ConfigReader({
  capy: { credentials: { linear: [{ id: 'cred', token: 'secret' }] } },
});
const connection = (id = 'conn', credential = 'cred') => ({
  id,
  name: id,
  kind: 'connection' as const,
  provider: 'linear',
  enabled: true,
  version: 1,
  config: { credential },
});
describe('Linear integration provider', () => {
  it('keeps credential material in closure and exposes only connection reference fields', () => {
    const provider = createLinearProvider(root);
    expect(provider.descriptor.id).toBe('linear');
    expect(provider.descriptor.fields.connection?.map(f => f.key)).toEqual([
      'credential',
    ]);
    expect(JSON.stringify(provider.descriptor)).not.toContain('secret');
    expect(provider.seed).toEqual([]);
    expect(() => provider.validate(connection(), new Map())).not.toThrow();
  });

  it('has nothing to do with Git or a board of its own', () => {
    const provider = createLinearProvider(root);
    expect(
      (provider.descriptor.fields as Record<string, unknown>).board,
    ).toBeUndefined();
    expect(() =>
      provider.validate({ ...connection(), kind: 'git' as any }, new Map()),
    ).toThrow('connections and sources only');
    expect('createBoard' in provider).toBe(false);
  });

  it('rejects unknown credential ids and unsupported connection settings', () => {
    const provider = createLinearProvider(root);
    expect(() =>
      provider.validate(connection('conn', 'missing'), new Map()),
    ).toThrow('configured Linear credential');
    expect(() =>
      provider.validate(
        { ...connection(), config: { credential: 'cred', token: 'secret' } },
        new Map(),
      ),
    ).toThrow('Unknown Linear connection setting');
  });
});

it('tests a credential with a viewer query without sending a board query', async () => {
  const spy = jest
    .spyOn(global, 'fetch')
    .mockResolvedValue(Response.json({ data: { viewer: { id: 'app' } } }));
  try {
    await createLinearProvider(root).test(connection());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]?.redirect).toBe('error');
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body)).query).toContain(
      'viewer',
    );
  } finally {
    spy.mockRestore();
  }
});

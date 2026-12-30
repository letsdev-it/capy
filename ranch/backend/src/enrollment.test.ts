import { TestDatabases } from '@backstage/backend-test-utils';
import {
  AuthenticationError,
  ConflictError,
  InputError,
} from '@backstage/errors';
import { EnrollmentStore, hashCredential } from './enrollment';

jest.setTimeout(60_000);

describe('EnrollmentStore', () => {
  const databases = TestDatabases.create({ ids: ['SQLITE_3'] });

  async function createStore() {
    const db = await databases.init('SQLITE_3');
    const store = new EnrollmentStore(db);
    await store.migrate();
    return { store, db };
  }

  it('issues a short-lived token and persists only hashed secrets', async () => {
    const { store, db } = await createStore();
    const before = Date.now();
    const { token, expiresAt } = await store.issue();
    expect(token).toMatch(/^capy_reg_/);
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(before + 600_000);
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(Date.now() + 600_000);
    const [issued] = await db('capy_enrollment_tokens').select();
    expect(issued.token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(issued)).not.toContain(token);

    const { credential } = await store.exchange(token, 'Runner-1');
    expect(credential).toMatch(/^capy_host_/);
    const [host] = await db('capy_host_credentials').select();
    expect(host.credential_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(host)).not.toContain(credential);
    await expect(store.exchange(token, 'other')).rejects.toBeInstanceOf(
      AuthenticationError,
    );
    expect(await store.authenticate(token)).toBeUndefined();
    expect(await store.authenticate(credential)).toBe('runner-1');
    expect(await store.authenticateHash(hashCredential(credential))).toBe(
      'runner-1',
    );

    const restarted = new EnrollmentStore(db);
    await restarted.migrate();
    expect(await restarted.authenticate(credential)).toBe('runner-1');
    expect(await restarted.list()).toEqual([
      { host: 'runner-1', revoked: false },
    ]);
  });

  it('rejects invalid and expired tokens and invalid host names', async () => {
    const { store, db } = await createStore();
    const { token } = await store.issue();
    await expect(store.exchange('invalid', 'runner')).rejects.toBeInstanceOf(
      AuthenticationError,
    );
    await expect(store.exchange(token, 'bad/name')).rejects.toBeInstanceOf(
      InputError,
    );
    await db('capy_enrollment_tokens').update({ expires_at: Date.now() - 1 });
    await expect(store.exchange(token, 'runner')).rejects.toBeInstanceOf(
      AuthenticationError,
    );
    expect(await store.list()).toEqual([]);
  });

  it('rejects active replacement and permits re-enrollment after revocation', async () => {
    const { store } = await createStore();
    const first = await store.issue();
    const second = await store.issue();
    const { credential } = await store.exchange(first.token, 'runner');
    await expect(store.exchange(second.token, 'RUNNER')).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(await store.authenticate(credential)).toBe('runner');
    expect(await store.revoke('RUNNER')).toBe(true);
    expect(await store.revoke('runner')).toBe(false);
    expect(await store.hasHost('runner')).toBe(true);
    expect(await store.list()).toEqual([{ host: 'runner', revoked: true }]);
    expect(await store.authenticate(credential)).toBeUndefined();
    expect(
      await store.authenticateHash(hashCredential(credential)),
    ).toBeUndefined();
    const replacement = await store.exchange(second.token, 'runner');
    expect(await store.authenticate(replacement.credential)).toBe('runner');
    expect(await store.authenticate(credential)).toBeUndefined();
  });

  it('atomically handles competing exchanges for both tokens and hosts', async () => {
    const { store } = await createStore();
    const first = await store.issue();
    const results = await Promise.allSettled([
      store.exchange(first.token, 'runner-a'),
      store.exchange(first.token, 'runner-b'),
    ]);
    expect(
      results.filter(result => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(await store.list()).toHaveLength(1);
    const second = await store.issue();
    const third = await store.issue();
    const competing = await Promise.allSettled([
      store.exchange(second.token, 'runner-c'),
      store.exchange(third.token, 'runner-c'),
    ]);
    expect(
      competing.filter(result => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(await store.list()).toHaveLength(2);
  });
});

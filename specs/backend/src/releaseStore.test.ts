import { TestDatabases } from '@backstage/backend-test-utils';
import type express from 'express';
import { allowReleaseReporter, requireReleaseReporter } from './releaseRouter';
import {
  confirmationSchema,
  declarationSchema,
  migrateReleases,
  ReleaseStore,
} from './releaseStore';

const revision = 'a'.repeat(40);
const otherRevision = 'b'.repeat(40);
const release = declarationSchema.parse({
  releaseId: 'shop-2026-01',
  goalId: 'goal-1',
  environment: 'staging',
  artifacts: [
    { id: 'api', repo: 'acme/shop', revision },
    { id: 'docs', repo: 'acme/docs', revision: otherRevision },
  ],
});
const deployed = confirmationSchema.parse({
  eventId: 'ci:1',
  artifactId: 'api',
  revision,
  outcome: 'deployed',
  occurredAt: '2026-01-01T10:00:00Z',
  evidenceUrl: 'https://ci.example.com/jobs/1',
});

describe('release evidence', () => {
  const databases = TestDatabases.create({ ids: ['SQLITE_3'] });
  let db: Awaited<ReturnType<typeof databases.init>>;
  let store: ReleaseStore;
  beforeEach(async () => {
    db = await databases.init('SQLITE_3');
    await migrateReleases(db);
    store = new ReleaseStore(db);
  });

  it('records partial deployment, failure, recovery, and rollback', async () => {
    const declaration = await store.declare(release, 'user:default/ada');
    expect(declaration.release.status).toBe('pending');
    const api = await store.confirm(release.releaseId, deployed, 'external:ci');
    expect(api.release.status).toBe('partial');

    const failed = {
      ...deployed,
      eventId: 'ci:2',
      artifactId: 'docs',
      revision: otherRevision,
      outcome: 'failed' as const,
    };
    expect(
      (await store.confirm(release.releaseId, failed, 'external:ci')).release
        .status,
    ).toBe('partial');
    const recovered = {
      ...failed,
      eventId: 'ci:3',
      occurredAt: '2026-01-01T11:00:00.000Z',
      outcome: 'deployed' as const,
    };
    expect(
      (await store.confirm(release.releaseId, recovered, 'external:ci')).release
        .status,
    ).toBe('deployed');
    const rollback = {
      ...recovered,
      eventId: 'ci:4',
      occurredAt: '2026-01-01T12:00:00.000Z',
      outcome: 'rolled_back' as const,
    };
    const reverted = await store.confirm(
      release.releaseId,
      rollback,
      'external:ci',
    );
    expect(reverted.release.status).toBe('partial');
    expect(reverted.release.artifacts[1]).toMatchObject({
      status: 'rolled_back',
      confirmation: {
        reporter: 'external:ci',
        evidenceUrl: rollback.evidenceUrl,
      },
    });
    const checkGoal = jest.fn().mockResolvedValue(undefined);
    await expect(
      new ReleaseStore(db).get(release.releaseId, checkGoal),
    ).resolves.toEqual(reverted.release);
    expect(checkGoal).toHaveBeenCalledWith('goal-1');
  });

  it('replays identical input and ignores older evidence when deriving current status', async () => {
    expect((await store.declare(release, 'user:default/ada')).created).toBe(
      true,
    );
    expect((await store.declare(release, 'user:default/ada')).created).toBe(
      false,
    );
    await expect(
      store.declare({ ...release, goalId: 'different' }, 'user:default/ada'),
    ).rejects.toMatchObject({ name: 'ConflictError' });
    expect(
      (await store.confirm(release.releaseId, deployed, 'external:ci')).created,
    ).toBe(true);
    expect(
      (await store.confirm(release.releaseId, deployed, 'external:ci')).created,
    ).toBe(false);
    await expect(
      store.confirm(
        release.releaseId,
        { ...deployed, outcome: 'failed' },
        'external:ci',
      ),
    ).rejects.toMatchObject({ name: 'ConflictError' });
    await expect(
      store.confirm(
        release.releaseId,
        { ...deployed, eventId: 'other', revision: otherRevision },
        'external:ci',
      ),
    ).rejects.toMatchObject({ name: 'InputError' });
    const older = await store.confirm(
      release.releaseId,
      {
        ...deployed,
        eventId: 'ci:0',
        occurredAt: '2026-01-01T09:00:00.000Z',
        outcome: 'failed',
      },
      'external:ci',
    );
    expect(older.release.artifacts[0].status).toBe('deployed');
    expect(
      confirmationSchema.safeParse({ ...deployed, evidenceUrl: 'invalid' })
        .success,
    ).toBe(false);
  });

  it('requires release reporting to be enabled and propagates denials from the allowlist', async () => {
    const req = {} as express.Request;
    await expect(requireReleaseReporter(req, undefined)).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
    const authorize = jest.fn(async () =>
      allowReleaseReporter('external:unknown', ['external:ci']),
    );
    await expect(requireReleaseReporter(req, authorize)).rejects.toThrow(
      'Release reporter access required',
    );
    expect(authorize).toHaveBeenCalledWith(req);
    expect(allowReleaseReporter('external:ci', ['external:ci'])).toBe(
      'external:ci',
    );
  });
});

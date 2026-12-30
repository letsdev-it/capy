import { ConflictError, InputError, NotFoundError } from '@backstage/errors';
import type { Knex } from 'knex';
import { z } from 'zod/v3';

const identifier = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const revision = z
  .string()
  .regex(/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/)
  .transform(value => value.toLowerCase());

export const releaseIdSchema = identifier;
export const declarationSchema = z
  .object({
    releaseId: identifier,
    goalId: z.string().min(1).max(128),
    environment: identifier,
    artifacts: z
      .array(
        z
          .object({
            id: identifier,
            repo: z.string().min(1).max(255),
            revision,
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict()
  .refine(
    declaration =>
      new Set(declaration.artifacts.map(artifact => artifact.id)).size ===
      declaration.artifacts.length,
    'Artifact IDs must be unique within the release',
  );

export const confirmationSchema = z
  .object({
    eventId: identifier,
    artifactId: identifier,
    revision,
    outcome: z.enum(['deployed', 'failed', 'rolled_back']),
    occurredAt: z
      .string()
      .datetime({ offset: true })
      .transform(value => new Date(value).toISOString()),
    evidenceUrl: z
      .string()
      .max(2048)
      .url()
      .refine(value => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password;
      }, 'Provide an HTTPS evidence URL without credentials'),
  })
  .strict();

type Declaration = z.output<typeof declarationSchema>;
type Confirmation = z.output<typeof confirmationSchema>;
type Evidence = Confirmation & { reporter: string };

type ReleaseRow = {
  id: string;
  declaration: string;
  declared_by: string;
};

type ConfirmationRow = {
  release_id: string;
  event_id: string;
  artifact_id: string;
  occurred_at: string;
  evidence: string;
};

const releases = 'specs_releases';
const confirmations = 'specs_release_confirmations';

export async function migrateReleases(knex: Knex): Promise<void> {
  const name = '0001_releases';
  await knex.migrate.latest({
    tableName: 'specs_releases_migrations',
    migrationSource: {
      getMigrations: async () => [name],
      getMigrationName: () => name,
      getMigration: async () => ({
        async up(db: Knex) {
          await db.schema.createTable(releases, table => {
            table.string('id', 128).primary();
            table.text('declaration').notNullable();
            table.text('declared_by').notNullable();
          });
          await db.schema.createTable(confirmations, table => {
            table.increments('sequence');
            table
              .string('release_id', 128)
              .references('id')
              .inTable(releases)
              .notNullable();
            table.string('event_id', 128).notNullable();
            table.string('artifact_id', 128).notNullable();
            table.string('occurred_at', 24).notNullable();
            table.text('evidence').notNullable();
            table.unique(['release_id', 'event_id']);
            table.index(['release_id', 'occurred_at', 'sequence']);
          });
        },
        async down(db: Knex) {
          await db.schema.dropTable(confirmations);
          await db.schema.dropTable(releases);
        },
      }),
    },
  });
}

export class ReleaseStore {
  constructor(private readonly db: Knex) {}

  async declare(declaration: Declaration, actor: string) {
    const { releaseId } = declaration;
    const encoded = JSON.stringify({
      ...declaration,
      artifacts: [...declaration.artifacts].sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    });
    const inserted = await this.db<ReleaseRow>(releases)
      .insert({ id: releaseId, declaration: encoded, declared_by: actor })
      .onConflict('id')
      .ignore()
      .returning('id');
    const stored = await this.release(releaseId);
    if (stored.row.declaration !== encoded) {
      throw new ConflictError(
        'Release ID already identifies a different declaration',
      );
    }
    return { created: inserted.length > 0, release: await this.status(stored) };
  }

  private async release(releaseId: string) {
    const row = await this.db<ReleaseRow>(releases)
      .where({ id: releaseId })
      .first();
    if (!row) throw new NotFoundError('Release not found');
    return { row, declaration: JSON.parse(row.declaration) as Declaration };
  }

  private async status({
    row,
    declaration,
  }: Awaited<ReturnType<ReleaseStore['release']>>) {
    const events = await this.db<ConfirmationRow>(confirmations)
      .where({ release_id: row.id })
      .select('artifact_id', 'evidence')
      .orderBy([{ column: 'occurred_at' }, { column: 'sequence' }]);
    const latest = new Map(
      events.map(event => [
        event.artifact_id,
        JSON.parse(event.evidence) as Evidence,
      ]),
    );
    const artifacts = declaration.artifacts.map(artifact => {
      const confirmation = latest.get(artifact.id);
      return {
        ...artifact,
        status: confirmation?.outcome ?? 'pending',
        confirmation: confirmation ?? null,
      };
    });
    const deployed = artifacts.filter(
      artifact => artifact.status === 'deployed',
    ).length;
    let status: 'pending' | 'partial' | 'deployed' | 'failed' | 'rolled_back' =
      'pending';
    if (deployed === artifacts.length) status = 'deployed';
    else if (deployed > 0) status = 'partial';
    else if (artifacts.some(artifact => artifact.status === 'rolled_back'))
      status = 'rolled_back';
    else if (artifacts.some(artifact => artifact.status === 'failed'))
      status = 'failed';

    return { ...declaration, declaredBy: row.declared_by, artifacts, status };
  }

  async get(releaseId: string, checkGoal: (goalId: string) => Promise<void>) {
    const stored = await this.release(releaseId);
    await checkGoal(stored.declaration.goalId);
    return this.status(stored);
  }

  async confirm(
    releaseId: string,
    confirmation: Confirmation,
    reporter: string,
  ) {
    const stored = await this.release(releaseId);
    const artifact = stored.declaration.artifacts.find(
      item => item.id === confirmation.artifactId,
    );
    if (!artifact || artifact.revision !== confirmation.revision) {
      throw new InputError(
        'Confirmation must identify an artifact and its declared revision',
      );
    }
    const key = { release_id: releaseId, event_id: confirmation.eventId };
    const evidence = JSON.stringify({ ...confirmation, reporter });
    const inserted = await this.db<ConfirmationRow>(confirmations)
      .insert({
        ...key,
        artifact_id: confirmation.artifactId,
        occurred_at: confirmation.occurredAt,
        evidence,
      })
      .onConflict(['release_id', 'event_id'])
      .ignore()
      .returning('event_id');
    if (!inserted.length) {
      const previous = await this.db<ConfirmationRow>(confirmations)
        .where(key)
        .first();
      if (previous?.evidence !== evidence) {
        throw new ConflictError(
          'Event ID already identifies a different confirmation',
        );
      }
    }
    return { created: inserted.length > 0, release: await this.status(stored) };
  }
}

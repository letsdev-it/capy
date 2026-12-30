import { createHash, randomBytes } from 'crypto';
import {
  AuthenticationError,
  ConflictError,
  InputError,
} from '@backstage/errors';
import { Knex } from 'knex';
import { isHostName } from './capyModel';

const TOKENS = 'capy_enrollment_tokens';
const HOSTS = 'capy_host_credentials';
const TOKEN_LIFETIME_MS = 10 * 60 * 1000;

export const hashCredential = (secret: string): string =>
  createHash('sha256').update(secret).digest('hex');

const secret = (prefix: string) =>
  `${prefix}${randomBytes(32).toString('base64url')}`;

export class EnrollmentStore {
  constructor(private readonly db: Knex) {}

  async migrate(): Promise<void> {
    if (!(await this.db.schema.hasTable(TOKENS))) {
      await this.db.schema.createTable(TOKENS, t => {
        t.string('token_hash', 64).primary();
        t.bigInteger('expires_at').notNullable();
      });
    }
    if (!(await this.db.schema.hasTable(HOSTS))) {
      await this.db.schema.createTable(HOSTS, t => {
        t.string('host', 63).primary();
        t.string('credential_hash', 64).notNullable();
        t.boolean('revoked').notNullable().defaultTo(false);
      });
    }
    await this.db.raw(
      `CREATE UNIQUE INDEX IF NOT EXISTS capy_host_credential_hash ON ${HOSTS} (credential_hash)`,
    );
  }

  async issue(): Promise<{ token: string; expiresAt: string }> {
    const token = secret('capy_reg_');
    const expiresAt = Date.now() + TOKEN_LIFETIME_MS;
    await this.db(TOKENS).where('expires_at', '<=', Date.now()).delete();
    await this.db(TOKENS).insert({
      token_hash: hashCredential(token),
      expires_at: expiresAt,
    });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  async exchange(token: string, host: string): Promise<{ credential: string }> {
    if (!isHostName(host)) throw new InputError('Invalid host name');
    if (
      typeof token !== 'string' ||
      !/^capy_reg_[A-Za-z0-9_-]{43}$/.test(token)
    ) {
      throw new AuthenticationError('Invalid or expired enrollment token');
    }
    const name = host.toLowerCase();
    const credential = secret('capy_host_');
    const credentialHash = hashCredential(credential);
    await this.db.transaction(async tx => {
      const consumed = await tx(TOKENS)
        .where({ token_hash: hashCredential(token) })
        .where('expires_at', '>', Date.now())
        .delete();
      if (!consumed) {
        throw new AuthenticationError('Invalid or expired enrollment token');
      }

      // Insert a new host or reactivate an explicitly revoked one. Both the
      // token consumption and this conditional update roll back on failure.
      const bound = await tx(HOSTS)
        .insert({ host: name, credential_hash: credentialHash, revoked: false })
        .onConflict('host')
        .merge({ credential_hash: credentialHash, revoked: false })
        .where(`${HOSTS}.revoked`, true)
        .returning('host');
      if (!bound.length) throw new ConflictError('Host is already enrolled');
    });
    return { credential };
  }

  async authenticate(credential: string): Promise<string | undefined> {
    if (
      typeof credential !== 'string' ||
      !/^capy_host_[A-Za-z0-9_-]{43}$/.test(credential)
    ) {
      return undefined;
    }
    return this.authenticateHash(hashCredential(credential));
  }

  async authenticateHash(digest: string): Promise<string | undefined> {
    if (!/^[a-f0-9]{64}$/.test(digest)) return undefined;
    const row = await this.db(HOSTS)
      .where({ credential_hash: digest, revoked: false })
      .first('host');
    return row?.host;
  }

  async revoke(host: string): Promise<boolean> {
    const updated = await this.db(HOSTS)
      .where({ host: host.toLowerCase(), revoked: false })
      .update({ revoked: true });
    return updated > 0;
  }

  async hasHost(host: string): Promise<boolean> {
    const row = await this.db(HOSTS)
      .where({ host: host.toLowerCase() })
      .first('host');
    return !!row;
  }

  async list(): Promise<Array<{ host: string; revoked: boolean }>> {
    const rows = await this.db(HOSTS).select('host', 'revoked').orderBy('host');
    return rows.map(row => ({ host: row.host, revoked: !!row.revoked }));
  }
}

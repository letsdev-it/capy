import { isDeepStrictEqual } from 'node:util';
import type { Knex } from 'knex';
import { z } from 'zod/v3';
import { ConflictError, InputError } from '../errors';
import type {
  GitRuntime,
  HttpConnection,
  IntegrationProvider,
  Item,
  SourceRuntime,
} from '../integrations';
import { readSettingsRecord } from '../store/read';
import { ensureSettingsRecord, saveSettingsRecord } from '../store/write';

const itemSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    provider: z.string().min(1),
    kind: z.enum(['connection', 'git', 'source']),
    version: z.number().int().positive(),
    enabled: z.boolean(),
    config: z.record(z.unknown()),
  })
  .strict();
const schema = z
  .object({
    revision: z.number().int().nonnegative(),
    items: z.array(itemSchema),
  })
  .strict();
type Snapshot = z.infer<typeof schema>;
export type Runtime = {
  git: GitRuntime[];
  /** The connections actions may use, by id. */
  http: ReadonlyMap<string, HttpConnection>;
  /** Boards that bring goals. */
  sources: SourceRuntime[];
};

function parse(input: unknown): Snapshot {
  const result = schema.safeParse(input);
  if (!result.success) throw new InputError('Invalid integration settings');
  const ids = new Set<string>();
  for (const item of result.data.items) {
    if (ids.has(item.id))
      throw new InputError('Integration IDs must be unique');
    ids.add(item.id);
  }
  return result.data;
}

/**
 * Integration settings. One revision covers the entire graph, so
 * references cannot be half-written. The tables are created by the Core
 * migrations: run `migrate` before `init`.
 */
export class IntegrationSettings {
  private snapshot: Snapshot = { revision: 0, items: [] };
  private warnings: string[] = [];
  private readonly providers = new Map<string, IntegrationProvider>();
  private runtime: Runtime = { git: [], http: new Map(), sources: [] };

  constructor(private readonly db: Knex, providers: IntegrationProvider[]) {
    for (const provider of providers) {
      const { id, credentials } = provider.descriptor;
      if (this.providers.has(id))
        throw new Error(`Duplicate integration provider: ${id}`);
      if (new Set(credentials.map(c => c.id)).size !== credentials.length)
        throw new Error(`Duplicate credential ID for ${id}`);
      this.providers.set(id, provider);
    }
  }

  async init() {
    await ensureSettingsRecord(this.db);
    const row = (await readSettingsRecord(this.db))!;
    const snapshot = parse({ revision: row.revision, items: row.items });
    const imported = [...row.imported];
    // Import each legacy source once, even when a provider is installed later.
    // Providers without items to import do not consume the import.
    for (const [id, p] of this.providers) {
      if (!p.seed.length || imported.includes(id)) continue;
      imported.push(id);
      const seed: Item[] = JSON.parse(JSON.stringify(p.seed));
      for (const item of seed) {
        if (item.provider !== id) throw new Error('Invalid migration provider');
        if (snapshot.items.some(i => i.id === item.id))
          throw new Error(`Legacy integration ID already used: ${item.id}`);
        snapshot.items.push(item);
      }
    }
    const next = parse(snapshot);
    const prepared = this.prepare(next.items, true);
    if (imported.length !== row.imported.length) {
      next.revision++;
      await this.persist(row.revision, next, imported);
    }
    this.snapshot = next;
    this.runtime = prepared.runtime;
    this.warnings = prepared.warnings;
  }

  private async persist(previous: number, next: Snapshot, imported?: string[]) {
    const saved = await saveSettingsRecord(this.db, previous, {
      revision: next.revision,
      items: next.items,
      imported,
    });
    if (!saved)
      throw new ConflictError('Settings have changed. Refresh and retry.');
  }
  get active() {
    return this.runtime;
  }
  read() {
    return {
      ...this.snapshot,
      providers: Array.from(this.providers.values(), p => p.descriptor),
      warnings: this.warnings,
    };
  }

  private validate(item: Item, connections: Map<string, Item>) {
    const provider = this.providers.get(item.provider);
    const fields = provider?.descriptor.fields[item.kind];
    if (!provider || !fields || item.version !== provider.descriptor.version)
      throw new InputError(
        'Unsupported provider, capability or settings version',
      );
    if (Object.keys(item.config).some(key => !fields.some(f => f.key === key)))
      throw new InputError('Unknown configuration field');
    for (const field of fields) {
      const value = item.config[field.key];
      if (value === undefined || value === '') {
        if (field.required) throw new InputError(`${field.label} is required`);
        continue;
      }
      if (
        field.type === 'credential' &&
        !provider.descriptor.credentials.some(c => c.id === value)
      )
        throw new InputError('Credential is unavailable for this provider');
      if (field.type === 'connection') {
        const ref =
          typeof value === 'string' ? connections.get(value) : undefined;
        if (!ref || ref.provider !== item.provider)
          throw new InputError(
            'Select a connection from the same provider. Remove references before deleting a connection.',
          );
        if (item.enabled && !ref.enabled)
          throw new InputError(
            'Enable the referenced connection first or disable its integrations.',
          );
        if (
          field.role &&
          !provider.descriptor.credentials.some(
            c => c.id === ref.config.credential && c.role === field.role,
          )
        )
          throw new InputError(`Select a credential for ${field.role}`);
      }
    }
    try {
      provider.validate(item, connections);
    } catch (e) {
      if (e instanceof InputError) throw e;
      throw new InputError(`Invalid ${item.kind} configuration`);
    }
    return provider;
  }

  private prepare(items: Item[], startup = false) {
    const connections = new Map<string, Item>();
    const http = new Map<string, HttpConnection>();
    const runtime: Runtime = { git: [], http, sources: [] };
    const warnings: string[] = [];
    const previous = new Map(this.snapshot.items.map(i => [i.id, i]));
    // Connections are checked before their consumers, independent of display order.
    for (const item of [
      ...items.filter(i => i.kind === 'connection'),
      ...items.filter(i => i.kind !== 'connection'),
    ]) {
      const old = previous.get(item.id);
      if (old && (old.kind !== item.kind || old.provider !== item.provider))
        throw new InputError(
          'Changing integration type or provider is not supported',
        );
      try {
        const p = this.validate(item, connections);
        if (item.kind === 'connection') connections.set(item.id, item);
        if (!item.enabled) continue;
        if (item.kind === 'connection' && p.createHttp)
          http.set(item.id, p.createHttp(item));
        if (item.kind === 'source') {
          if (!p.createSource)
            throw new InputError('Sources are not supported');
          runtime.sources.push(p.createSource(item, connections));
        }
        if (item.kind === 'git') {
          if (!p.createGit) throw new InputError('Git is not supported');
          const git = p.createGit(item, connections);
          const repos = new Set(git.repositories.map(r => r.toLowerCase()));
          if (
            runtime.git.some(
              g =>
                !g.repositories.length ||
                !repos.size ||
                g.repositories.some(r => repos.has(r.toLowerCase())),
            )
          )
            throw new InputError(
              'Enabled Git integrations must have non-overlapping repositories.',
            );
          runtime.git.push(git);
        }
      } catch (e) {
        if (
          !startup &&
          !(
            isDeepStrictEqual(old, item) &&
            this.warnings.some(w => w.startsWith(`[${item.id}] `))
          )
        ) {
          if (e instanceof InputError) throw e;
          throw new InputError(`Unable to configure ${item.kind}`);
        }
        warnings.push(
          `[${item.id}] Unavailable. Check the provider, credentials and references.`,
        );
      }
    }
    return { runtime, warnings };
  }

  async test(input: unknown) {
    const item = parse({ revision: 0, items: [input] }).items[0];
    if (item.kind !== 'connection')
      throw new InputError('Select a connection to test');
    const provider = this.validate(item, new Map());
    try {
      await provider.test(item);
    } catch {
      throw new InputError(
        'Connection test failed. Check credentials and provider availability.',
      );
    }
    return { ok: true };
  }

  async save(input: unknown) {
    const next = parse(input);
    if (next.revision !== this.snapshot.revision)
      throw new ConflictError('Settings have changed. Refresh and retry.');
    const { runtime, warnings } = this.prepare(next.items);
    const check = new Set<string>();
    for (const item of next.items) {
      if (!item.enabled) continue;
      const previous = this.snapshot.items.find(i => i.id === item.id);
      if (item.kind === 'connection') {
        if (
          !previous?.enabled ||
          !isDeepStrictEqual(previous.config, item.config)
        )
          check.add(item.id);
      } else {
        const fields =
          this.providers.get(item.provider)?.descriptor.fields[item.kind] ?? [];
        for (const field of fields) {
          const ref = item.config[field.key];
          if (
            field.type === 'connection' &&
            typeof ref === 'string' &&
            (!previous?.enabled || previous.config[field.key] !== ref)
          )
            check.add(ref);
        }
      }
    }
    await Promise.all(
      next.items.filter(i => check.has(i.id)).map(i => this.test(i)),
    );
    const revision = next.revision++;
    await this.persist(revision, next);
    this.snapshot = next;
    this.runtime = runtime;
    this.warnings = warnings;
    return this.read();
  }
}

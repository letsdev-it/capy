import {
  parseEntityRef,
  stringifyEntityRef,
  type Entity,
} from '@backstage/catalog-model';
import { InputError, NotAllowedError, NotFoundError } from '@backstage/errors';
import { safePath, type Source } from '@letsdev-it/capy-specs-core';
import { posix } from 'node:path';

export type Grant = {
  entityRef: string;
  host: string;
  repo: string;
  directory: string;
  branch?: string;
  connection?: string;
  readers?: string[];
  writers?: string[];
  planners?: string[];
  related?: string[];
  workflow?: string;
};

export function canonical(ref: string) {
  try {
    return stringifyEntityRef(parseEntityRef(ref));
  } catch {
    throw new InputError('Invalid catalog entity reference');
  }
}
export function access(grants: Grant[], ref: string, user: string) {
  const grant = grants.find(g => canonical(g.entityRef) === canonical(ref));
  if (!grant)
    throw new NotFoundError('No Capy Specs source configured for this entity');
  const writable = grant.writers?.includes(user) ?? false;
  const canPlan = grant.planners?.includes(user) ?? false;
  if (!writable && !canPlan && !grant.readers?.includes(user))
    throw new NotAllowedError('No access to this specification');
  return { grant, writable, canPlan };
}

// A catalog change must never redirect an installation token to another host
// or turn write access to one component into write access to another.
export type SourceResolver = (entity: Entity, grant: Grant) => Promise<Source>;
export async function resolveSource(
  grant: Grant,
  load: (ref: string) => Promise<Entity | undefined>,
  resolve?: SourceResolver,
): Promise<Source> {
  let ref = canonical(grant.entityRef);
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(ref) || seen.size >= 8)
      throw new InputError('Circular or excessively deep TechDocs reference');
    seen.add(ref);
    const entity = await load(ref);
    if (!entity) throw new NotFoundError('Catalog entity not found');
    const a = entity.metadata.annotations ?? {};
    if (a['backstage.io/techdocs-entity']) {
      ref = canonical(a['backstage.io/techdocs-entity']);
      continue;
    }
    const tech = a['backstage.io/techdocs-ref'];
    if (!tech) throw new NotFoundError('Missing backstage.io/techdocs-ref');
    if (resolve) {
      const resolved = await resolve(entity, grant);
      if (
        resolved.host !== grant.host ||
        resolved.repo !== grant.repo ||
        resolved.directory !== grant.directory ||
        (grant.branch && grant.branch !== resolved.branch)
      ) {
        throw new NotAllowedError(
          'Provider returned a source outside its grant',
        );
      }
      return {
        host: resolved.host,
        repo: resolved.repo,
        branch: resolved.branch,
        directory: resolved.directory,
        ...(grant.connection === undefined
          ? {}
          : { connection: grant.connection }),
      };
    }
    const loc = tech.startsWith('url:')
      ? tech
      : a['backstage.io/managed-by-location'];
    if (
      !loc?.startsWith('url:') ||
      (!tech.startsWith('dir:') && !tech.startsWith('url:'))
    )
      throw new InputError(
        'A Git URL for TechDocs or its catalog descriptor is required',
      );
    const url = new URL(loc.slice(4));
    const [owner, repo, kind, ...tail] = decodeURIComponent(url.pathname)
      .slice(1)
      .split('/');
    if (
      url.protocol !== 'https:' ||
      url.host !== grant.host ||
      url.username ||
      url.password ||
      `${owner}/${repo}` !== grant.repo ||
      !safePath(grant.repo) ||
      !safePath(grant.directory)
    )
      throw new NotAllowedError(
        'TechDocs repository does not match the configured source',
      );
    const branch = grant.branch ?? tail[0] ?? '';
    const prefix = branch.split('/');
    if (
      kind &&
      (!['tree', 'blob'].includes(kind) ||
        !branch ||
        prefix.some((p, i) => p !== tail[i]))
    )
      throw new InputError('Unexpected catalog URL or branch');
    const location = tail.slice(prefix.length).join('/');
    // Backstage also emits /tree/<branch>/<descriptor> for catalog files.
    // A dir: reference is relative to that file's parent directory.
    const base =
      kind === 'blob' || tech.startsWith('dir:')
        ? posix.dirname(location)
        : location;
    const relative = tech.startsWith('dir:') ? tech.slice(4) : '.';
    const docs = a['capy.dev/docs-dir'] ?? 'docs';
    const directory = posix.join(base, relative, docs).replace(/\/$/, '');
    if (
      directory !== grant.directory ||
      [relative, docs].some(p => posix.isAbsolute(p))
    )
      throw new NotAllowedError(
        'TechDocs path does not match its configured directory',
      );
    return {
      host: grant.host,
      repo: grant.repo,
      branch,
      directory,
      ...(grant.connection === undefined
        ? {}
        : { connection: grant.connection }),
    };
  }
}

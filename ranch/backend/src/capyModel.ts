import { Entity } from '@backstage/catalog-model';
import {
  herdProfile,
  type Host,
  type HostSnapshot,
  type Herd,
} from '@letsdev-it/capy-ranch-core';
import { z } from 'zod/v3';

/** Catalog model of Capy and the runner registration payload. */
export const CAPY_API_VERSION = 'fabric.io/v1alpha1';
export const HOST_KIND = 'AgentHost';
export const HERD_KIND = 'AgentHerd';
export const WITHDRAWN_ANNOTATION = 'fabric.io/withdrawn-at';
export const HOST_TYPES = ['workstation', 'server'] as const;

const name = z
  .string()
  .max(63)
  .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i, 'invalid name');

const uniqueNames = (min = 0) =>
  z
    .array(z.string().trim().min(1))
    .min(min)
    .refine(list => new Set(list).size === list.length, 'must be unique');

/** Published host fields. Unknown fields (e.g. credentials) are dropped. */
export const hostSpecSchema = z.object({
  type: z.enum(HOST_TYPES),
  os: z.string().trim().min(1),
  gui: z.boolean(),
  capabilities: uniqueNames(),
  tags: uniqueNames().optional(),
});

/** Published herd fields, shared by every Capy of the herd. */
export const herdConfigSchema = z
  .object({
    tool: z.string().trim().min(1),
    model: z.string().trim().min(1).optional(),
    capabilities: uniqueNames().optional(),
    tags: uniqueNames().optional(),
    skills: uniqueNames().optional(),
    maxCapies: z.number().int().min(1),
    maxConcurrency: z.number().int().min(1),
  })
  .refine(h => h.maxConcurrency <= h.maxCapies, {
    message: 'maxConcurrency must not exceed maxCapies',
  });

const role = z.string().trim().min(1);

export const herdSpecSchema = z
  .object({
    host: name,
    role,
    roles: z.never().optional(),
    capabilities: uniqueNames(),
    ownTags: uniqueNames().optional(),
    inheritedTags: uniqueNames().optional(),
  })
  .and(herdConfigSchema);

export const registrationSchema = z.object({
  host: hostSpecSchema.and(z.object({ description: z.string().optional() })),
  herds: z
    .array(
      z
        .object({
          name,
          enabled: z.boolean().optional(),
          description: z.string().optional(),
          role,
          roles: z.never().optional(),
        })
        .and(herdConfigSchema)
        .transform(({ tags, capabilities, ...entry }) => ({
          ...entry,
          tags: tags ?? capabilities ?? [],
        })),
    )
    .refine(
      herds => new Set(herds.map(h => h.name)).size === herds.length,
      'herd names must be unique',
    ),
});

export type Registration = z.infer<typeof registrationSchema>;

export const isHostName = (value: string) => name.safeParse(value).success;

export const locationOf = (host: string) => `capy-runner:${host}`;

function managedBy(host: string) {
  return {
    'backstage.io/managed-by-location': locationOf(host),
    'backstage.io/managed-by-origin-location': locationOf(host),
  };
}

export function hostEntity(
  host: string,
  reg: { host: Registration['host'] },
): Entity {
  const { description, ...spec } = reg.host;
  return {
    apiVersion: CAPY_API_VERSION,
    kind: HOST_KIND,
    metadata: {
      name: host,
      namespace: 'default',
      ...(description ? { description } : {}),
      annotations: managedBy(host),
    },
    spec,
  };
}

/** A herd; a withdrawn one carries the withdrawn annotation. */
export function herdEntity(herd: Herd, host?: Host): Entity {
  return {
    apiVersion: CAPY_API_VERSION,
    kind: HERD_KIND,
    metadata: {
      name: herd.name,
      namespace: 'default',
      ...(herd.description ? { description: herd.description } : {}),
      annotations: {
        ...managedBy(herd.host),
        ...(herd.withdrawnAt
          ? { [WITHDRAWN_ANNOTATION]: herd.withdrawnAt.toISOString() }
          : {}),
      },
    },
    spec: {
      host: herd.host,
      tool: herd.tool,
      ...(herd.model ? { model: herd.model } : {}),
      ...herdProfile(herd, host),
      role: herd.role,
      ...(herd.skills ? { skills: herd.skills } : {}),
      maxCapies: herd.maxCapies,
      maxConcurrency: herd.maxConcurrency,
    },
  };
}

/**
 * The catalog entities of a host: the host, its active herds in the order of
 * the registration, then the withdrawn ones (a projection of Core).
 */
export function hostEntities(snapshot: HostSnapshot): {
  entities: Entity[];
  active: number;
  withdrawn: number;
} {
  const order = snapshot.host.registration.herds.map(h => h.name);
  const active = snapshot.herds
    .filter(h => !h.withdrawnAt)
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const withdrawn = snapshot.herds.filter(h => h.withdrawnAt);
  return {
    entities: [
      hostEntity(snapshot.host.name, snapshot.host.registration),
      ...active.map(herd => herdEntity(herd, snapshot.host)),
      ...withdrawn.map(herd => herdEntity(herd, snapshot.host)),
    ],
    active: active.length,
    withdrawn: withdrawn.length,
  };
}

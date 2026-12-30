/**
 * Hosts and their herds: liveness and withdrawal. Pure rules;
 * persistence is in `store`, orchestration in `application`.
 */

/** Registration of a host as the runner reports it. Structural copy. */
export type HostRegistration = {
  host: {
    type: 'workstation' | 'server';
    os: string;
    gui: boolean;
    capabilities: string[];
    tags?: string[];
    description?: string;
  };
  herds: Array<{
    name: string;
    /** Runner preference for new assignments; omitted means enabled. */
    enabled?: boolean;
    description?: string;
    tool: string;
    model?: string;
    tags: string[];
    role: string;
    skills?: string[];
    maxCapies: number;
    maxConcurrency: number;
  }>;
};

export type Host = {
  enabled: boolean;
  name: string;
  registration: HostRegistration;
  /** Time of the latest registration. */
  registeredAt: Date;
  lastHeartbeatAt: Date | null;
};

export type Herd = {
  enabled: boolean;
  name: string;
  host: string;
  /** Free text and skills of the herd, kept for the catalog projection. */
  description?: string;
  skills?: string[];
  tool: string;
  model: string | null;
  tags: string[];
  role: string;
  maxCapies: number;
  maxConcurrency: number;
  /** A herd missing from a full registration stays, marked withdrawn. */
  withdrawnAt: Date | null;
};

export type HerdConflict = { herd: string; host: string };

export type RegisterHostResult =
  | { ok: true; herds: Herd[] }
  | { ok: false; conflicts: HerdConflict[] };

/**
 * Applies a full registration of `host` to the herds known so far. A herd name
 * belongs to one host: when another host owns a reported name the registration
 * is refused. Otherwise returns the herds to upsert: the reported ones
 * (active again, if they were withdrawn) and the host's herds missing from
 * the registration, marked withdrawn (keeping an earlier withdrawal time).
 */
export function registerHost(
  currentHerds: readonly Herd[],
  host: string,
  registration: HostRegistration,
  now: Date,
): RegisterHostResult {
  const byName = new Map(currentHerds.map(h => [h.name, h]));
  const conflicts = registration.herds
    .map(h => byName.get(h.name))
    .filter((h): h is Herd => !!h && h.host !== host)
    .map(h => ({ herd: h.name, host: h.host }));
  if (conflicts.length) return { ok: false, conflicts };

  const reported = new Set(registration.herds.map(h => h.name));
  const active: Herd[] = registration.herds.map(h => ({
    name: h.name,
    enabled: byName.get(h.name)?.enabled ?? true,
    host,
    ...(h.description ? { description: h.description } : {}),
    ...(h.skills ? { skills: [...h.skills] } : {}),
    tool: h.tool,
    model: h.model ?? null,
    tags: [...h.tags],
    role: h.role,
    maxCapies: h.maxCapies,
    maxConcurrency: h.maxConcurrency,
    withdrawnAt: null,
  }));
  const withdrawn: Herd[] = currentHerds
    .filter(h => h.host === host && !reported.has(h.name))
    .map(h => ({ ...h, withdrawnAt: h.withdrawnAt ?? now }));
  return { ok: true, herds: [...active, ...withdrawn] };
}

/** A host is online when it has reported and the last heartbeat is recent. */
export function isHostOnline(
  host: Pick<Host, 'lastHeartbeatAt'>,
  timeoutMs: number,
  now: Date,
): boolean {
  return (
    !!host.lastHeartbeatAt &&
    now.getTime() - host.lastHeartbeatAt.getTime() <= timeoutMs
  );
}

/** Configured role for new assignments, independent of temporary dispatch switches. */
export function assignableRole(herd: Pick<Herd, 'role' | 'withdrawnAt'>) {
  return herd.withdrawnAt ? null : herd.role;
}

/** Whether the runner accepts new assignments for this registered herd. */
export function runnerEnabled(host: Host, herd: Herd): boolean {
  const reported = host.registration.herds.find(h => h.name === herd.name);
  return !herd.withdrawnAt && !!reported && reported.enabled !== false;
}

/** Inherited facts and labels are derived from the current host, never persisted on a herd. */
export function herdProfile(herd: Herd, host?: Host) {
  const source = host?.name === herd.host ? host.registration.host : undefined;
  const ownTags = [...new Set(herd.tags)];
  const inheritedTags = [...new Set(source?.tags ?? [])];
  return {
    capabilities: [...new Set(source?.capabilities ?? [])],
    ownTags,
    inheritedTags,
    tags: [...new Set([...inheritedTags, ...ownTags])],
  };
}

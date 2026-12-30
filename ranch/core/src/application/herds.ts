import type { Knex } from 'knex';
import {
  Herd,
  Host,
  HerdConflict,
  HostRegistration,
  isHostOnline,
  registerHost,
} from '../domain';
import {
  readHerd,
  readHerds,
  readHerdsOfHost,
  readHost,
  readHosts,
} from '../store/read';
import { saveHeartbeat, saveRegistration, saveEnabled } from '../store/write';
import type { ForemanInbox } from './foremanInbox';

/** What the catalog projection publishes: the host and all its herds. */
export type HostSnapshot = { host: Host; herds: Herd[] };

export type RegisterResult =
  | { ok: true; snapshot: HostSnapshot }
  | { ok: false; conflicts: HerdConflict[] };

/**
 * State of hosts and herds: limits and liveness. Core is the
 * source of truth; the catalog of Backstage only shows a projection.
 *
 * Writes (registration, heartbeat time) go through the queue of the Ranch Foreman
 * inbox (`inbox.run`), so they are ordered with board commands and two
 * registrations never interleave. Reads go straight to `store/read`.
 */
export class Herds {
  constructor(
    private readonly knex: Knex,
    private readonly inbox: ForemanInbox,
  ) {}

  /**
   * Stores a full registration of a host. Refused when a herd name already
   * belongs to another host. Herds of the host missing from the registration
   * are kept as withdrawn; a reported withdrawn herd becomes active again.
   */
  register(
    host: string,
    registration: HostRegistration,
    now: Date = new Date(),
  ): Promise<RegisterResult> {
    return this.inbox.run(async () => {
      const result = registerHost(
        await readHerds(this.knex),
        host,
        registration,
        now,
      );
      if (!result.ok) return result;
      await saveRegistration(this.knex, host, registration, result.herds, now);
      const stored = (await readHost(this.knex, host))!;
      return {
        ok: true as const,
        snapshot: {
          host: stored,
          herds: await readHerdsOfHost(this.knex, host),
        },
      };
    });
  }

  /** Records a heartbeat of a registered host; unknown hosts are ignored. */
  recordHeartbeat(host: string, now: Date = new Date()): Promise<void> {
    return this.inbox.run(() => saveHeartbeat(this.knex, host, now));
  }

  /** Operator preference, independent of registration and heartbeat. */
  setEnabled(
    kind: 'host' | 'herd',
    name: string,
    enabled: boolean,
  ): Promise<boolean> {
    return this.inbox.run(() => saveEnabled(this.knex, kind, name, enabled));
  }

  host(name: string): Promise<Host | undefined> {
    return readHost(this.knex, name);
  }

  hosts(): Promise<Host[]> {
    return readHosts(this.knex);
  }

  /** All herds, withdrawn ones included. */
  allHerds(): Promise<Herd[]> {
    return readHerds(this.knex);
  }

  /** The herds of a host, withdrawn ones included. */
  ofHost(host: string): Promise<Herd[]> {
    return readHerdsOfHost(this.knex, host);
  }

  herd(name: string): Promise<Herd | undefined> {
    return readHerd(this.knex, name);
  }

  /** Hosts that have reported before but not within `timeoutMs`. */
  async offlineHosts(
    timeoutMs: number,
    now: Date = new Date(),
  ): Promise<string[]> {
    return (await readHosts(this.knex))
      .filter(h => h.lastHeartbeatAt && !isHostOnline(h, timeoutMs, now))
      .map(h => h.name);
  }
}

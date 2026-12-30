import { useEffect, useState } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import type { HerdsData, Herd, Host } from './herdTypes';

const POLL_MS = 15_000;
/** Rows of the catalog table ask at the same time; one request serves them. */
const SHARE_MS = 5_000;

let shared:
  | { at: number; fetchApi: unknown; data: Promise<HerdsData> }
  | undefined;

function loadHerds(
  fetchApi: typeof fetch,
  baseUrl: Promise<string>,
): Promise<HerdsData> {
  if (
    shared &&
    shared.fetchApi === fetchApi &&
    Date.now() - shared.at < SHARE_MS
  ) {
    return shared.data;
  }
  const data = (async () => {
    const res = await fetchApi(`${await baseUrl}/herds`);
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as HerdsData;
  })();
  shared = { at: Date.now(), fetchApi, data };
  data.catch(() => {
    if (shared?.data === data) shared = undefined;
  });
  return data;
}

export type RuntimeStatus =
  | { kind: 'AgentHost'; host: Host }
  | { kind: 'AgentHerd'; herd: Herd; host?: Host };

/**
 * Runtime state of a host or herd in the catalog from `GET /herds`: online or
 * offline for a host, withdrawn or the state of its host for a herd. Undefined
 * until loaded, or when Core does not know the entity.
 */
export function useRuntimeStatus(
  kind: string,
  name: string,
): { status?: RuntimeStatus; error?: Error } {
  const discovery = useApi(discoveryApiRef);
  const { fetch: fetchApi } = useApi(fetchApiRef);
  const key = `${kind}:${name.toLowerCase()}`;
  const [result, setResult] = useState<{
    key: string;
    status?: RuntimeStatus;
    error?: Error;
  }>();

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const herds = await loadHerds(fetchApi, discovery.getBaseUrl('capy'));
        if (!live) return;
        const same = (value: string) =>
          value.toLowerCase() === name.toLowerCase();
        if (kind === 'AgentHost') {
          const host = herds.hosts.find(h => same(h.name));
          setResult({ key, status: host && { kind, host } });
        } else if (kind === 'AgentHerd') {
          const herd = herds.herds.find(h => same(h.name));
          setResult({
            key,
            status: herd && {
              kind,
              herd,
              host: herds.hosts.find(h => h.name === herd.host),
            },
          });
        }
      } catch (error) {
        if (live) setResult({ key, error: error as Error });
      }
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [kind, name, key, discovery, fetchApi]);

  return result?.key === key ? result : {};
}

/** The state to show for a status: online, offline or withdrawn. */
export function runtimeState(
  status: RuntimeStatus,
): 'online' | 'offline' | 'withdrawn' {
  if (status.kind === 'AgentHost')
    return status.host.online ? 'online' : 'offline';
  if (status.herd.withdrawnAt) return 'withdrawn';
  return status.host?.online ? 'online' : 'offline';
}

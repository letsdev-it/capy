import { useState } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';

/** Switches new assignments of a host or a herd. */
export function useSetEnabled(reload: () => Promise<void>) {
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const setEnabled = async (
    kind: 'hosts' | 'herds',
    name: string,
    enabled: boolean,
  ) => {
    setSaving(true);
    setError(undefined);
    try {
      const base = await discovery.getBaseUrl('capy');
      const res = await fetch(`${base}/${kind}/${encodeURIComponent(name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      await reload();
    } catch (e) {
      setError(`Could not update ${name} (${(e as Error).message}).`);
    } finally {
      setSaving(false);
    }
  };
  return { saving, error, setEnabled };
}

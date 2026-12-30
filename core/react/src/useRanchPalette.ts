import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import { useEffect, useState } from 'react';
import { paletteName, type RanchPalette } from './palette';

export function useRanchPalette() {
  const discovery = useApi(discoveryApiRef);
  const api = useApi(fetchApiRef);
  const [saved, setSaved] = useState<RanchPalette>('backstage');
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let current = true;
    async function load() {
      const base = await discovery.getBaseUrl('user-settings');
      const response = await api.fetch(`${base}/buckets/capy/keys/palette`);
      if (response.status === 404) return;
      if (!response.ok) throw new Error(response.statusText);
      const setting = await response.json();
      if (current) setSaved(paletteName(setting?.value) ?? 'backstage');
    }
    load()
      .catch(() => {
        if (current) setMessage('Could not load your palette.');
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [api, discovery]);

  async function save(value: RanchPalette) {
    setBusy(true);
    setMessage('');
    try {
      const base = await discovery.getBaseUrl('user-settings');
      const response = await api.fetch(`${base}/buckets/capy/keys/palette`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value }),
      });
      if (!response.ok) throw new Error(response.statusText);
      setSaved(value);
      setMessage('Palette saved to your account.');
    } catch {
      setMessage('Could not save your palette. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return { saved, busy, message, save };
}

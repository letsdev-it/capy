import { useCallback } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import Alert from '@material-ui/lab/Alert';

type PostResult = {
  ok: boolean;
  stale: boolean;
  messages: string[];
  /** What the backend answered, when it accepted the request. */
  data?: any;
};

/** Sends a body to the backend, or only asks when there is none. */
export function usePost() {
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  return useCallback(
    async (path: string, body?: unknown): Promise<PostResult> => {
      try {
        const base = await discovery.getBaseUrl('capy');
        const res = await (body === undefined
          ? fetch(`${base}${path}`)
          : fetch(`${base}${path}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }));
        const data = await res.json?.().catch(() => ({}));
        if (res.ok) return { ok: true, stale: false, messages: [], data };
        const rejections: { code: string; message: string }[] =
          data?.rejections ?? [];
        const messages = rejections.map(r => `${r.code}: ${r.message}`);
        if (res.status === 409 && data?.error === 'stale_version')
          return {
            ok: false,
            stale: true,
            messages: messages.length
              ? messages
              : [
                  'Someone changed this meanwhile. The view was refreshed — please check and try again.',
                ],
          };
        return {
          ok: false,
          stale: res.status === 409,
          messages: messages.length
            ? messages
            : [
                // Errors of the host are objects with a message.
                data?.error?.message ??
                  data?.error ??
                  `${res.status} ${res.statusText}`,
              ],
        };
      } catch (e) {
        return { ok: false, stale: false, messages: [(e as Error).message] };
      }
    },
    [discovery, fetch],
  );
}

export function Errors({ messages }: { messages: string[] }) {
  return messages.length ? (
    <>
      {messages.map(m => (
        <Alert key={m} severity="error" style={{ marginTop: 8 }}>
          {m}
        </Alert>
      ))}
    </>
  ) : null;
}

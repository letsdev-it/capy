import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useState,
} from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';

export const RefreshContext = createContext<{
  tick: number;
  report?: (status: string) => void;
  /** Reads everything on the page again. */
  refresh?: () => void;
}>({ tick: 0 });
const POLL_MS = 15_000;

/** GETs a capy backend path now and every POLL_MS; `reload` asks again at once. */
export function useCapyData<T>(path: string | undefined) {
  const { tick, report } = useContext(RefreshContext);
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const [state, setState] = useState<{ value?: T; error?: Error }>({});

  const load = useCallback(async () => {
    if (!path) return;
    try {
      const base = await discovery.getBaseUrl('capy');
      const res = await fetch(`${base}${path}`);
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      setState({ value: (await res.json()) as T });
    } catch (error) {
      setState(s => ({ ...s, error: error as Error }));
    }
  }, [discovery, fetch, path]);

  useEffect(() => {
    const connection = state.value ? 'Online' : 'Connecting';
    if (
      path &&
      [
        '/overview',
        '/capies',
        '/herds',
        '/board',
        '/board/inbox',
        '/workflows',
      ].includes(path)
    )
      report?.(state.error ? 'Unavailable' : connection);
  }, [report, path, state]);
  useEffect(() => {
    if (!path) return undefined;
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load, path, tick]);

  return { ...state, reload: load };
}

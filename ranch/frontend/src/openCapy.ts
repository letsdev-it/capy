import { useSearchParams } from 'react-router-dom';
import type { CapyRow } from './herdTypes';

/** The Capy whose session is open, kept in the URL so it can be linked. */
export function useOpenCapy() {
  const [params, setParams] = useSearchParams();
  const open = (id?: string) => {
    const next = new URLSearchParams(params);
    if (id) next.set('capyId', id);
    else next.delete('capyId');
    setParams(next, { replace: true });
  };
  return [params.get('capyId'), open] as const;
}

export function matchesCapy(row: CapyRow, query: string) {
  const q = query.trim().toLowerCase();
  return (
    !q ||
    [
      row.name,
      row.capyId,
      row.host,
      row.herd,
      row.status,
      row.waitingFor,
      row.taskId,
      row.taskTitle,
      row.role,
    ].some(value => value?.toLowerCase().includes(q))
  );
}

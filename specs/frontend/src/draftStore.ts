import type { Push } from './api';

export type Edit = {
  base: string;
  content: string;
  revision: string;
  restore?: boolean;
};
export type LocalDraft = {
  title: string;
  edits: Record<string, Edit>;
  pending?: Push;
};
export function emptyDraft(): LocalDraft {
  return { title: '', edits: {} };
}
export function readDraft(key: string): LocalDraft {
  const raw = localStorage.getItem(key);
  if (!raw) return emptyDraft();
  const value = JSON.parse(raw);
  if (
    typeof value.title !== 'string' ||
    !value.edits ||
    typeof value.edits !== 'object' ||
    Object.values(value.edits).some(
      (edit: any) =>
        typeof edit?.base !== 'string' ||
        typeof edit?.revision !== 'string' ||
        typeof edit?.content !== 'string',
    )
  )
    throw new Error('Invalid local draft');
  return value;
}
export function persist(key: string, draft: LocalDraft) {
  if (!draft.pending && !draft.title && !Object.keys(draft.edits).length)
    localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(draft));
}

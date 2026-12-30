import { useCallback, useEffect, useRef, useState } from 'react';
import { usePost } from '../boardApi';
import type { BlockKind, Check, Work } from './types';

const SAVE_AFTER_MS = 500;
/** Changes that come faster, such as letters, are undone together. */
const ONE_CHANGE_MS = 700;
const MOST_STEPS = 100;

export type Saving = 'saved' | 'saving' | 'conflict' | 'failed';

/**
 * A draft on the screen. Every change is stored a moment later, also with
 * problems, and the backend answers with all it can tell about it.
 */
export function useDraft(id: string) {
  const call = usePost();
  const [work, setWork] = useState<Work>();
  const [check, setCheck] = useState<Check>();
  const [kinds, setKinds] = useState<BlockKind[]>();
  const [base, setBase] = useState<number | null>(null);
  /** Whether there is a draft, and not only a version to begin one with. */
  const [exists, setExists] = useState(false);
  const [saving, setSaving] = useState<Saving>('saved');
  const [messages, setMessages] = useState<string[]>([]);
  /** How far people can go back and forth, and how often they did. */
  const [history, setHistory] = useState({ undo: 0, redo: 0, turn: 0 });
  const steps = useRef<{ past: Work[]; future: Work[]; at: number }>({
    past: [],
    future: [],
    at: 0,
  });
  const now = useRef<{
    work?: Work;
    revision: number;
    dirty: boolean;
    timer?: ReturnType<typeof setTimeout>;
    sent?: Promise<boolean>;
    gone: boolean;
  }>({ revision: 0, dirty: false, gone: false });

  const open = useCallback(async () => {
    const [draft, blocks] = await Promise.all([
      call(`/workflows/${id}/draft`),
      call('/workflows/blocks'),
    ]);
    const problem = [draft, blocks].find(r => !r.ok);
    if (problem) {
      setMessages(problem.messages);
      setSaving('failed');
      return;
    }
    const { data } = draft;
    const read = { draft: data.draft, layout: data.layout };
    Object.assign(now.current, {
      work: read,
      revision: data.revision,
      dirty: false,
    });
    steps.current = { past: [], future: [], at: 0 };
    setHistory(h => ({ undo: 0, redo: 0, turn: h.turn + 1 }));
    setWork(read);
    setCheck(data.check);
    setBase(data.base);
    setExists(data.revision > 0);
    setKinds(blocks.data.blocks);
    setMessages([]);
    setSaving('saved');
  }, [call, id]);
  useEffect(() => {
    open();
  }, [open]);

  /** Stores what is not stored yet; false when that did not work. */
  const save = useCallback((): Promise<boolean> => {
    const state = now.current;
    clearTimeout(state.timer);
    const send = async (): Promise<boolean> => {
      // One at a time, as each begins from the revision of the one before.
      while (state.dirty) {
        state.dirty = false;
        if (!state.gone) setSaving('saving');
        const r = await call(`/workflows/${id}/draft`, {
          ...state.work,
          revision: state.revision,
        });
        if (!r.ok) {
          state.dirty = true;
          if (!state.gone) {
            setSaving(r.stale ? 'conflict' : 'failed');
            setMessages(r.messages);
          }
          return false;
        }
        state.revision = r.data.revision;
        if (!state.gone) {
          setCheck(r.data.check);
          setExists(true);
          setMessages([]);
        }
      }
      if (!state.gone) setSaving('saved');
      return true;
    };
    state.sent ??= send().finally(() => {
      state.sent = undefined;
    });
    return state.sent;
  }, [call, id]);

  const put = useCallback(
    (next: Work) => {
      const state = now.current;
      state.work = next;
      state.dirty = true;
      setWork(state.work);
      setSaving(s => (s === 'conflict' ? s : 'saving'));
      clearTimeout(state.timer);
      state.timer = setTimeout(save, SAVE_AFTER_MS);
    },
    [save],
  );

  const update = useCallback(
    (next: (work: Work) => Work) => {
      const before = now.current.work;
      if (!before) return;
      const { past, at } = steps.current;
      const time = Date.now();
      const isMore = past.length > 0 && time - at < ONE_CHANGE_MS;
      steps.current = {
        past: isMore ? past : [...past, before].slice(-MOST_STEPS),
        future: [],
        at: time,
      };
      setHistory(h => ({ ...h, undo: steps.current.past.length, redo: 0 }));
      put(next(before));
    },
    [put],
  );

  /** Goes one change back, or forth again; it is stored like any other. */
  const go = useCallback(
    (direction: 'undo' | 'redo') => {
      const { past, future } = steps.current;
      const current = now.current.work;
      const to = direction === 'undo' ? past.at(-1) : future.at(-1);
      if (!to || !current) return;
      // The next change is one of its own, however soon it comes.
      steps.current =
        direction === 'undo'
          ? { past: past.slice(0, -1), future: [...future, current], at: 0 }
          : { past: [...past, current], future: future.slice(0, -1), at: 0 };
      setHistory(h => ({
        undo: steps.current.past.length,
        redo: steps.current.future.length,
        turn: h.turn + 1,
      }));
      put(to);
    },
    [put],
  );

  // What was changed last is stored also when the editor is closed at once.
  useEffect(() => {
    const state = now.current;
    state.gone = false;
    return () => {
      state.gone = true;
      if (state.dirty) save();
    };
  }, [save]);

  /** Forgets the draft; the published version stays. */
  const discard = async () => {
    const state = now.current;
    clearTimeout(state.timer);
    await state.sent;
    const r = state.revision
      ? await call(`/workflows/${id}/discard`, { revision: state.revision })
      : { ok: true, messages: [] };
    if (r.ok) state.dirty = false;
    else setMessages(r.messages);
    return r.ok;
  };

  const publish = async (): Promise<
    { version: number; created: boolean } | undefined
  > => {
    if (!(await save())) return undefined;
    const r = await call(`/workflows/${id}/publish`, {
      revision: now.current.revision,
    });
    if (!r.ok) {
      setMessages(r.messages);
      if (r.stale) setSaving('conflict');
      return undefined;
    }
    return r.data;
  };

  /** What is stored now, with the last changes; undefined if that failed. */
  const stored = async () =>
    (await save()) ? now.current.revision : undefined;

  return {
    stored,
    work,
    check,
    kinds,
    base,
    exists,
    saving,
    messages,
    update,
    history,
    go,
    save,
    open,
    discard,
    publish,
  };
}

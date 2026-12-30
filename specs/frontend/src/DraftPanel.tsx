import ExpandLess from '@material-ui/icons/ExpandLess';
import ExpandMore from '@material-ui/icons/ExpandMore';
import CompareArrows from '@material-ui/icons/CompareArrows';
import { createPortal } from 'react-dom';
import Refresh from '@material-ui/icons/Refresh';
import CloudUploadOutlined from '@material-ui/icons/CloudUploadOutlined';
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
} from '@material-ui/core';
import { Progress } from '@backstage/core-components';
import { createTwoFilesPatch } from 'diff';
import type { Pull, Source, SpecsApi, Push } from './api';
import { SpecsApiError } from './api';
import { DocumentSurface } from './DocumentEditor';
import { ConflictDialog } from './ConflictDialog';
import { merge } from './merge';
import { asError, SpecsError, useRead, useStyles } from './ui';
import {
  emptyDraft,
  persist,
  readDraft,
  type Edit,
  type LocalDraft,
} from './draftStore';

type Props = {
  slot?: HTMLDivElement | null;
  api: SpecsApi;
  source: Source;
  selected?: Pull;
  path: string;
  select: (path: string) => void;
  switchTo: (draft?: Pull, file?: string) => void;
  onPull: (pull: Pull) => void;
  onDirty: (dirty: boolean) => void;
  onFiles: (paths: string[]) => void;
};
type Conflict = { path: string; edit: Edit; remote?: string; revision: string };
function load(key: string) {
  try {
    return { data: readDraft(key), failed: false };
  } catch {
    return { data: emptyDraft(), failed: true };
  }
}
export function DraftPanel({
  slot,
  api,
  source,
  selected,
  path,
  select,
  switchTo,
  onPull,
  onDirty,
  onFiles,
}: Props) {
  const classes = useStyles();
  const number = selected?.number;
  const key = `capy-specs:v1:${source.storageKey}:${number ?? 'new'}`;
  const [initial] = useState(() => load(key));
  const [data, setData] = useState(initial.data);
  const [otherTab, setOtherTab] = useState(false);
  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key === key || event.key === null) setOtherTab(true);
    }
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [key]);
  const [failed, setFailed] = useState(initial.failed);
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState<Conflict>();
  const [preview, setPreview] = useState(false);
  const [version, setVersion] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [newer, setNewer] = useState(false);
  const [drafts, setDrafts] = useState<Pull[]>([]);
  const [pollError, setPollError] = useState<Error>();
  const [disconnected, setDisconnected] = useState(false);
  const paths = Object.keys(data.edits);
  const hasChanges = paths.length > 0;
  const edit = data.edits[path];
  const locked = busy || !!data.pending;
  const title = data.title || selected?.title || '';
  const signal = () => new AbortController().signal;
  const fetchDoc = useCallback(
    (s: AbortSignal) =>
      path && source.files.includes(path)
        ? api.document(path, source.revision, s, number)
        : Promise.resolve({ content: '' }),
    [api, path, source, number],
  );
  const doc = useRead(fetchDoc);
  useEffect(() => {
    const names = Object.keys(data.edits);
    onDirty(names.length > 0);
    onFiles(names);
  }, [data.edits, onDirty, onFiles]);
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (!document.hidden) {
          const result = await api.drafts(ctrl.signal);
          if (ctrl.signal.aborted) return;
          setDrafts(result.pulls);
          const current = result.pulls.find(p => p.number === number);
          setDisconnected(!!number && !current);
          if (number)
            setNewer(!!current && current.revision !== source.revision);
          else if (refresh || hasChanges) {
            const latest = await api.source(ctrl.signal);
            if (!ctrl.signal.aborted)
              setNewer(latest.revision !== source.revision);
          }
          setPollError(undefined);
        }
      } catch (e) {
        if (!ctrl.signal.aborted) setPollError(asError(e));
      }
      if (!ctrl.signal.aborted) timer = setTimeout(poll, 60000);
    }
    poll();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [api, number, source.revision, refresh, hasChanges]);
  function save(next: LocalDraft) {
    setData(next);
    try {
      if (initial.failed || otherTab) throw new Error();
      persist(key, next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  function update(value: string) {
    if (locked) return;
    const edits = { ...data.edits };
    const next = {
      ...(edit ?? {
        base: doc.value?.content ?? '',
        revision: source.revision,
      }),
      content: value,
    };
    if (next.base === value && !next.restore) delete edits[path];
    else edits[path] = next;
    save({ ...data, edits });
    setNotice('');
  }
  function resolve(value?: string) {
    if (!conflict) return;
    const edits = { ...data.edits };
    if (value === undefined || value === conflict.remote)
      delete edits[conflict.path];
    else
      edits[conflict.path] = {
        base: conflict.remote ?? '',
        content: value,
        revision: conflict.revision,
        restore: conflict.remote === undefined,
      };
    save({ ...data, edits });
    setVersion(v => v + 1);
    setConflict(undefined);
    setPreview(false);
    if (!Object.keys(edits).length) switchTo(selected, path);
    setNotice('Decision saved locally. Push checks Git again.');
  }
  async function push(compareOnly = false) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice('');
    let pending = data.pending;
    try {
      if (!pending) {
        const latest = await api.source(signal(), number);
        const files: Push['files'] = [];
        const edits = { ...data.edits };
        for (const file of paths) {
          const entry = data.edits[file];
          let remote: string | undefined;
          if (latest.files.includes(file)) {
            remote =
              entry.revision === latest.revision && !entry.restore
                ? entry.base
                : (await api.document(file, latest.revision, signal(), number))
                    .content;
          }
          const parts =
            remote === undefined
              ? []
              : merge(entry.base, entry.content, remote);
          if (
            (remote === undefined && !entry.restore) ||
            (entry.restore && remote !== undefined) ||
            parts.some(p => 'local' in p)
          ) {
            setConflict({
              path: file,
              edit: entry,
              remote,
              revision: latest.revision,
            });
            return;
          }
          const content =
            remote === undefined
              ? entry.content
              : parts.map(p => ('text' in p ? p.text : '')).join('');
          if (content === remote) {
            delete edits[file];
            continue;
          }
          edits[file] = {
            content,
            base: remote ?? '',
            revision: latest.revision,
            restore: remote === undefined,
          };
          files.push({
            path: file,
            content,
            ...(remote === undefined ? { restore: true } : {}),
          });
        }
        if (!files.length || compareOnly) {
          save({ ...data, edits });
          if (!files.length && latest.revision !== source.revision)
            switchTo(selected, path);
          setVersion(v => v + 1);
          setPreview(!!files.length);
          setNotice(
            files.length
              ? 'Merged locally. Review changes before pushing.'
              : 'No changes left to push.',
          );
          return;
        }
        pending = {
          number,
          revision: latest.revision,
          title: title.trim(),
          files,
          requestId: crypto.randomUUID(),
        };
        save({ ...data, pending });
      }
      const result = await api.push(pending);
      save(emptyDraft());
      onPull(result);
      switchTo(result, path);
    } catch (e) {
      if (
        e instanceof SpecsApiError &&
        [400, 404, 409, 413].includes(e.status)
      ) {
        save({ ...data, pending: undefined });
        if (e.status === 409) setNewer(true);
      }
      setError(asError(e));
    } finally {
      setBusy(false);
    }
  }
  async function ready() {
    setBusy(true);
    setError(undefined);
    try {
      const pull = await api.ready(number!, source.revision);
      onPull(pull);
      switchTo(undefined, path);
    } catch (e) {
      setError(asError(e));
    } finally {
      setBusy(false);
    }
  }
  const all =
    selected && !drafts.some(p => p.number === number)
      ? [selected, ...drafts]
      : drafts;
  const controls = (
    <div className={classes.controls}>
      <div className={classes.controlHead}>Working draft</div>
      <div className={classes.tools}>
        <select
          aria-label="Working draft"
          disabled={busy || failed || otherTab}
          value={number ?? ''}
          onChange={event =>
            switchTo(
              drafts.find(p => p.number === Number(event.target.value)),
              path,
            )
          }
        >
          <option value="">
            New draft · {number ? 'base branch' : source.branch}
          </option>
          {all.map(p => (
            <option key={p.number} value={p.number}>
              #{p.number} · {p.title}
            </option>
          ))}
        </select>
        <Button
          aria-label="Refresh drafts"
          title="Refresh drafts"
          disabled={busy}
          onClick={() => setRefresh(r => r + 1)}
        >
          <Refresh fontSize="small" />
        </Button>
        {selected && <a href={selected.url}>#{number}</a>}
      </div>
    </div>
  );
  return (
    <>
      {slot ? createPortal(controls, slot) : controls}
      {pollError && <SpecsError error={pollError} />}
      {disconnected && (
        <div role="alert">
          This draft is no longer open. Your local edits are retained.
        </div>
      )}
      {otherTab && (
        <div role="alert">
          This draft changed in another tab. Local autosave paused. Copy your
          edits before reloading.
        </div>
      )}
      {failed && !otherTab && (
        <div role="alert">
          Local storage is unavailable or invalid. Copy your edits before
          leaving.
        </div>
      )}
      {notice && <div role="status">{notice}</div>}
      {(newer ||
        paths.some(p => data.edits[p].revision !== source.revision)) && (
        <div className={classes.tools}>
          Newer version in Git
          {paths.length ? (
            <Button disabled={locked} onClick={() => push(true)}>
              Compare changes
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => switchTo(selected, path)}>
              Reload version
            </Button>
          )}
        </div>
      )}
      {discard && (
        <Dialog open onClose={() => setDiscard(false)}>
          <DialogTitle>Discard all local edits in this draft?</DialogTitle>
          <DialogActions>
            <Button onClick={() => setDiscard(false)}>Cancel</Button>
            <Button
              onClick={() => {
                save(emptyDraft());
                setVersion(v => v + 1);
                setPreview(false);
                setDiscard(false);
                if (newer) switchTo(selected, path);
              }}
            >
              Discard
            </Button>
          </DialogActions>
        </Dialog>
      )}
      {!edit && doc.error && (
        <>
          <SpecsError error={doc.error} />
          <Button
            disabled={failed || locked}
            onClick={() => switchTo(selected, path)}
          >
            Reload version
          </Button>
        </>
      )}
      {!edit && !doc.value && !doc.error && <Progress />}
      {path && (edit || doc.value) && (
        <DocumentSurface
          key={`${path}:${version}`}
          revision={edit?.revision ?? source.revision}
          navigation={{ files: source.files, select, setDirty: onDirty }}
          canWrite
          path={path}
          busy={locked}
          draft={edit?.content ?? doc.value!.content}
          update={update}
        />
      )}
      <footer className={classes.changeBar}>
        <div className={classes.changeLine}>
          <button
            type="button"
            aria-expanded={preview}
            aria-label="Diff and commit"
            onClick={() => setPreview(!preview)}
          >
            <CompareArrows fontSize="small" />
            Diff &amp; commit
            <span
              className={classes.badge}
              data-state={paths.length ? 'draft' : 'clean'}
            >
              {paths.length ? `${paths.length} modified` : 'No changes'}
            </span>
            {paths.length > 0 && (
              <small>{failed || otherTab ? 'Unsaved' : 'Saved locally'}</small>
            )}
            <span className={classes.expandHint}>
              {preview ? <ExpandMore /> : <ExpandLess />}
            </span>
          </button>
          {selected && !disconnected && !paths.length && (
            <Button disabled={otherTab || locked || newer} onClick={ready}>
              Submit for review
            </Button>
          )}
        </div>
        {preview && (
          <div className={classes.changes}>
            <div className={classes.commitRow}>
              <TextField
                id="capy-specs-draft-title"
                label={
                  selected ? 'Commit message' : 'Commit message & draft title'
                }
                size="small"
                variant="outlined"
                value={data.title}
                placeholder={selected?.title}
                disabled={locked}
                inputProps={{ maxLength: 255 }}
                onChange={e => save({ ...data, title: e.target.value })}
              />
              {paths.length > 0 && (
                <Button disabled={locked} onClick={() => setDiscard(true)}>
                  Discard changes
                </Button>
              )}
              <Button
                className={classes.push}
                startIcon={<CloudUploadOutlined />}
                variant="contained"
                disabled={
                  otherTab ||
                  busy ||
                  !paths.length ||
                  !title.trim() ||
                  disconnected
                }
                onClick={() => push()}
              >
                {data.pending && !busy ? 'Retry push' : 'Commit & push'}
              </Button>
            </div>
            {paths.length === 0 && <small>No local changes to compare.</small>}
            {paths.map(file => (
              <div key={file}>
                <Button
                  onClick={() => {
                    select(file);
                    setPreview(false);
                  }}
                >
                  {file}
                </Button>
                <pre className={classes.diff}>
                  {createTwoFilesPatch(
                    file,
                    file,
                    data.edits[file].base,
                    data.edits[file].content,
                  )
                    .split('\n')
                    .map((line, i) => (
                      <span
                        key={i}
                        className={
                          { '+': classes.added, '-': classes.removed }[line[0]]
                        }
                      >
                        {line}
                        {'\n'}
                      </span>
                    ))}
                </pre>
              </div>
            ))}
          </div>
        )}
        {error && <SpecsError error={error} />}
        {data.pending && !busy && (
          <div role="alert">
            Push was interrupted. Retry with the same request or check GitHub
            before editing.{' '}
            <Button onClick={() => save({ ...data, pending: undefined })}>
              Resume editing
            </Button>
          </div>
        )}
        {busy && <Progress />}
      </footer>
      {conflict &&
        (conflict.remote === undefined || conflict.edit.restore ? (
          <Dialog open onClose={() => setConflict(undefined)}>
            <DialogTitle>
              {conflict.path} ·{' '}
              {conflict.remote === undefined
                ? 'Deleted in Git'
                : 'Recreated in Git'}
            </DialogTitle>
            <DialogContent>
              Choose which version to keep.
              <pre className={classes.diff}>{conflict.edit.content}</pre>
              {conflict.remote !== undefined && (
                <pre className={classes.diff}>{conflict.remote}</pre>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setConflict(undefined)}>Cancel</Button>
              <Button onClick={() => resolve()}>Keep Git version</Button>
              <Button onClick={() => resolve(conflict.edit.content)}>
                Keep my version
              </Button>
            </DialogActions>
          </Dialog>
        ) : (
          <ConflictDialog
            path={conflict.path}
            base={conflict.edit.base}
            local={conflict.edit.content}
            remote={conflict.remote}
            onCancel={() => setConflict(undefined)}
            onResolve={resolve}
          />
        ))}
    </>
  );
}

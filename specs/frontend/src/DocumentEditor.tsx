import { Reader, type Navigation } from './Reader';
import { VisualEditor } from './VisualEditor';
import Visibility from '@material-ui/icons/Visibility';
import Subject from '@material-ui/icons/Subject';
import EditOutlined from '@material-ui/icons/EditOutlined';
import { useCallback, useId, useMemo, useState } from 'react';
import {
  Button,
  FormHelperText,
  TextField,
  Typography,
} from '@material-ui/core';
import { Progress } from '@backstage/core-components';
import { createTwoFilesPatch } from 'diff';
import { SpecsApiError } from './api';
import type { Pull, Source, SpecsApi } from './api';
import { asError, SpecsError, useRead, useRequestId, useStyles } from './ui';

export function DocumentEditor({
  path,
  initialRevision,
  canWrite,
  api,
  onPull,
  navigation,
  onSourceRefresh,
}: {
  path: string;
  initialRevision: string;
  canWrite: boolean;
  api: SpecsApi;
  onPull: (pull: Pull) => void;
  navigation: Navigation;
  onSourceRefresh: (source: Source) => void;
}) {
  const [revision] = useState(initialRevision);
  const load = useCallback(
    (signal: AbortSignal) => api.document(path, revision, signal),
    [api, path, revision],
  );
  const { value, error } = useRead(load);
  return (
    <>
      {error && <SpecsError error={error} />}
      {!value && !error && <Progress />}
      {value && (
        <Editor
          navigation={navigation}
          path={path}
          revision={revision}
          content={value.content}
          canWrite={canWrite}
          api={api}
          onPull={onPull}
          onSourceRefresh={onSourceRefresh}
        />
      )}
    </>
  );
}

function Editor({
  path,
  revision,
  content,
  canWrite,
  api,
  onPull,
  navigation,
  onSourceRefresh,
}: {
  path: string;
  revision: string;
  content: string;
  canWrite: boolean;
  api: SpecsApi;
  onPull: (pull: Pull) => void;
  navigation: Navigation;
  onSourceRefresh: (source: Source) => void;
}) {
  const classes = useStyles();
  const id = useId();
  const requestId = useRequestId();
  const [base, setBase] = useState({ revision, content });
  const [draft, setDraft] = useState(content);
  const [title, setTitle] = useState('');
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<Error>();
  const [created, setCreated] = useState<Pull>();
  const changed = draft !== base.content;
  const patch = useMemo(
    () =>
      preview && changed
        ? createTwoFilesPatch(`a/${path}`, `b/${path}`, base.content, draft)
        : '',
    [base.content, changed, draft, path, preview],
  );

  async function createPull() {
    if (busy || stale || !canWrite || !changed || !preview || !title.trim())
      return;
    setError(undefined);
    setBusy(true);
    try {
      const proposal = {
        path,
        revision: base.revision,
        content: draft,
        title: title.trim(),
      };
      const pull = await api.propose({
        ...proposal,
        requestId: requestId(proposal),
      });
      setCreated(pull);
      setPreview(false);
      navigation.setDirty(false);
      onPull(pull);
    } catch (e) {
      setError(asError(e));
      if (e instanceof SpecsApiError && e.status === 409) setStale(true);
    } finally {
      setBusy(false);
    }
  }

  async function reloadBase() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const signal = new AbortController().signal;
      const latest: Source = await api.source(signal);
      const document = await api.document(path, latest.revision, signal);
      setBase({ revision: latest.revision, content: document.content });
      navigation.setDirty(draft !== document.content);
      onSourceRefresh(latest);
      setStale(false);
      setPreview(false);
    } catch (e) {
      setError(asError(e));
    } finally {
      setBusy(false);
    }
  }

  function update(value: string) {
    setDraft(value);
    navigation.setDirty(value !== base.content);
    setPreview(false);
    setCreated(undefined);
  }
  return (
    <>
      <DocumentSurface
        path={path}
        navigation={navigation}
        draft={draft}
        revision={base.revision}
        canWrite={canWrite}
        busy={busy}
        update={update}
      />
      <div className={classes.draft}>
        {canWrite && (
          <>
            <TextField
              id={`${id}-pull-title`}
              label="Pull request title"
              variant="outlined"
              size="small"
              inputProps={{ maxLength: 255 }}
              value={title}
              disabled={busy}
              onChange={event => {
                setTitle(event.target.value);
                setCreated(undefined);
              }}
            />
            <div className={classes.row}>
              <Button
                className={classes.button}
                variant="outlined"
                disabled={busy || !changed || stale}
                aria-expanded={preview}
                onClick={() => setPreview(!preview)}
              >
                {preview ? 'Hide diff' : 'Preview diff'}
              </Button>
              <Button
                className={classes.button}
                color="primary"
                variant="contained"
                disabled={
                  busy || !changed || !title.trim() || !preview || stale
                }
                onClick={createPull}
              >
                Create pull request
              </Button>
            </div>
            {patch && (
              <pre className={classes.diff} aria-label="Proposed diff">
                {patch.split('\n').map((line, index) => (
                  <span
                    key={index}
                    className={
                      { '+': classes.added, '-': classes.removed }[line[0]]
                    }
                  >
                    {line}
                    {'\n'}
                  </span>
                ))}
              </pre>
            )}
            {created && (
              <Typography role="status" variant="body2">
                Pull request <a href={created.url}>#{created.number}</a>{' '}
                created.
              </Typography>
            )}
            {error && <SpecsError error={error} />}
            {stale && (
              <div>
                <FormHelperText>
                  Load the latest revision and review your draft against it
                  before creating the pull request.
                </FormHelperText>
                <Button
                  className={classes.button}
                  disabled={busy}
                  onClick={reloadBase}
                >
                  Load latest revision
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

export function DocumentSurface({
  path,
  navigation,
  draft,
  revision,
  canWrite,
  busy,
  update,
}: {
  path: string;
  navigation: Navigation;
  draft: string;
  revision: string;
  canWrite: boolean;
  busy: boolean;
  update: (value: string) => void;
}) {
  const classes = useStyles();
  const id = useId();
  const [mode, setMode] = useState<'visual' | 'raw' | 'preview'>(
    canWrite ? 'visual' : 'preview',
  );
  const [local, setLocal] = useState(false);
  const editing = mode === 'raw';

  return (
    <>
      <div
        className={classes.tools}
        data-writing={mode !== 'preview' && (canWrite || local)}
      >
        <strong className={classes.filename} title={path}>
          {path.split('/').pop()}
        </strong>
        <Button
          size="small"
          startIcon={<Visibility />}
          aria-pressed={mode === 'preview'}
          onClick={() => setMode('preview')}
        >
          Preview
        </Button>
        <Button
          size="small"
          startIcon={<EditOutlined />}
          aria-pressed={mode === 'visual'}
          onClick={() => {
            if (!canWrite) setLocal(true);
            setMode('visual');
          }}
        >
          {canWrite || local ? 'Visual' : 'Edit local copy'}
        </Button>
        <Button
          size="small"
          startIcon={<Subject />}
          aria-pressed={editing}
          onClick={() => setMode('raw')}
        >
          Raw
        </Button>
        {local && <small>Local draft only · Lost on reload</small>}
        <code title={revision}>{revision.slice(0, 10)}</code>
      </div>
      {!editing &&
        (mode === 'visual' ? (
          <VisualEditor value={draft} onChange={update} busy={busy} />
        ) : (
          <Reader path={path} text={draft} navigation={navigation} />
        ))}
      <div className={classes.draft}>
        <div hidden={!editing}>
          <TextField
            id={`${id}-markdown`}
            label="Markdown"
            variant="outlined"
            fullWidth
            multiline
            value={draft}
            InputProps={{
              readOnly: (!canWrite && !local) || busy,
              className: classes.editor,
            }}
            onChange={event => update(event.target.value)}
          />
        </div>
      </div>
    </>
  );
}

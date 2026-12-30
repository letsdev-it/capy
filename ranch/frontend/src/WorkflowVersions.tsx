import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Close from '@material-ui/icons/Close';
import { Errors, usePost } from './boardApi';
import { Empty } from '@letsdev-it/capy-react';
import { formatWhen } from './format';
import { Tag } from './RoleTag';
import type { WorkflowVersion } from './workflowTypes';

const WorkflowGraph = lazy(() => import('./WorkflowGraph'));

const useStyles = makeStyles(theme => ({
  paper: { height: '86vh' },
  head: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(1.5, 1.5, 1.5, 2.5),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  grow: { flex: 1 },
  body: {
    display: 'grid',
    gridTemplateColumns: '240px minmax(0, 1fr)',
    flex: 1,
    minHeight: 0,
  },
  list: {
    overflow: 'auto',
    padding: theme.spacing(1, 0),
    borderRight: `1px solid ${theme.palette.divider}`,
  },
  item: {
    display: 'block',
    width: '100%',
    padding: theme.spacing(1, 2),
    font: 'inherit',
    fontSize: 13,
    textAlign: 'left',
    color: theme.palette.text.primary,
    background: 'none',
    border: 0,
    borderLeft: '2px solid transparent',
    cursor: 'pointer',
    '&:hover': { background: theme.palette.action.hover },
    '&[aria-current="true"]': {
      background: theme.palette.action.selected,
      borderLeftColor: theme.palette.primary.main,
    },
  },
  name: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    fontWeight: 600,
  },
  about: { fontSize: 12, color: theme.palette.text.secondary },
  picked: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
  },
  bar: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(1, 2),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  problems: {
    maxHeight: 140,
    overflow: 'auto',
    padding: theme.spacing(1, 2),
    fontSize: 13,
    borderBottom: `1px solid ${theme.palette.divider}`,
    '& ul': { margin: 0, paddingLeft: theme.spacing(2.5) },
  },
  drawing: { flex: 1, minHeight: 0 },
}));

/** `user:default/anna` → `anna`. */
const nameOf = (user: string) => user.slice(user.lastIndexOf('/') + 1);

/**
 * Earlier versions of a workflow: to look at, to begin a draft with, or
 * to be the current one again.
 */
export function WorkflowVersions({
  id,
  title,
  hasDraft,
  draftRevision,
  close,
  cloned,
  changed,
}: {
  id: string;
  title: string;
  hasDraft: boolean;
  /** The draft a clone replaces; undefined when it could not be stored. */
  draftRevision: () => Promise<number | undefined>;
  close: () => void;
  cloned: () => void;
  changed: () => void;
}) {
  const c = useStyles();
  const call = usePost();
  const [versions, setVersions] = useState<WorkflowVersion[]>();
  const [picked, setPicked] = useState<number>();
  const [asked, setAsked] = useState<'clone' | 'current' | null>(null);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const load = useCallback(async () => {
    const r = await call(`/workflows/${id}/versions`);
    setMessages(r.messages);
    if (r.ok) setVersions(r.data.versions);
  }, [call, id]);
  useEffect(() => {
    load();
  }, [load]);

  const version =
    versions?.find(v => v.version === picked) ??
    versions?.find(v => v.current) ??
    versions?.[0];
  const number = version?.version;
  const clone = async () => {
    setBusy(true);
    const revision = await draftRevision();
    const r =
      revision === undefined
        ? { ok: false, messages: ['The draft could not be stored first.'] }
        : await call(`/workflows/${id}/clone`, { version: number, revision });
    setBusy(false);
    setAsked(null);
    setMessages(r.messages);
    if (r.ok) cloned();
  };
  const makeCurrent = async () => {
    setBusy(true);
    const r = await call(`/workflows/${id}/current`, { version: number });
    setBusy(false);
    setAsked(null);
    if (r.ok) {
      changed();
      await load();
    } else setMessages(r.messages);
  };

  return (
    <Dialog
      open
      onClose={close}
      fullWidth
      maxWidth="lg"
      classes={{ paper: c.paper }}
      aria-label={`Versions of ${title}`}
    >
      <div className={c.head}>
        <Typography component="h2" variant="subtitle1" className={c.grow}>
          Versions of {title}
        </Typography>
        <IconButton size="small" aria-label="Close versions" onClick={close}>
          <Close fontSize="small" />
        </IconButton>
      </div>
      <Errors messages={messages} />
      {version && (
        <div className={c.body}>
          <nav className={c.list} aria-label="Versions">
            {versions!.map(v => (
              <button
                key={v.version}
                type="button"
                className={c.item}
                aria-current={v === version}
                onClick={() => setPicked(v.version)}
              >
                <span className={c.name}>
                  Version {v.version}
                  {v.current && <Tag>current</Tag>}
                </span>
                <span className={c.about}>
                  {v.publishedBy
                    ? `${nameOf(v.publishedBy)} · ${formatWhen(v.createdAt!)}`
                    : 'Came with Capy'}
                  {v.openRuns > 0 && ` · ${v.openRuns} running`}
                </span>
              </button>
            ))}
          </nav>
          <div className={c.picked}>
            <div className={c.bar}>
              <Typography variant="body2" className={c.grow}>
                {version.canClone
                  ? ''
                  : 'Too old for the editor, so it cannot begin a draft.'}
              </Typography>
              <Button
                size="small"
                disabled={version.current || version.problems.length > 0}
                onClick={() => setAsked('current')}
              >
                Make current
              </Button>
              <Button
                size="small"
                color="primary"
                variant="contained"
                disabled={!version.canClone || busy}
                onClick={() => (hasDraft ? setAsked('clone') : clone())}
              >
                Clone as draft
              </Button>
            </div>
            {version.problems.length > 0 && (
              <div className={c.problems} role="status">
                It cannot be the current version, as Capy has changed since:
                <ul>
                  {version.problems.map(({ block, message }) => (
                    <li key={`${block}/${message}`}>
                      {block && (
                        <strong>
                          {version.view?.blocks.find(b => b.id === block)
                            ?.title ?? block}
                          :{' '}
                        </strong>
                      )}
                      {message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {version.view ? (
              <div className={c.drawing}>
                <Suspense fallback={null}>
                  <WorkflowGraph
                    key={number}
                    workflow={version.view}
                    surface="paper"
                    height="100%"
                    framed={false}
                  />
                </Suspense>
              </div>
            ) : (
              <Empty>
                It has blocks that are not there any more, so it cannot be
                drawn. Clone it to repair it in the editor.
              </Empty>
            )}
          </div>
        </div>
      )}
      <Dialog open={!!asked} onClose={() => setAsked(null)} maxWidth="xs">
        <DialogTitle>
          {asked === 'clone'
            ? 'Replace the draft?'
            : `Make version ${number} current?`}
        </DialogTitle>
        <DialogContent>
          {asked === 'clone'
            ? `The present draft goes, and a new one begins from version ${number}. This cannot be undone.`
            : 'New tasks and restarts will follow it. Runs that go on keep the version they started with.'}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAsked(null)}>Cancel</Button>
          <Button
            color="primary"
            disabled={busy}
            onClick={asked === 'clone' ? clone : makeCurrent}
          >
            {asked === 'clone' ? 'Replace' : 'Confirm'}
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}

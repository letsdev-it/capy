import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Drawer,
  IconButton,
  TextField,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Close from '@material-ui/icons/Close';
import Alert from '@material-ui/lab/Alert';
import { Activity } from './Activity';
import { Errors, usePost } from './boardApi';
import type { Relation } from './boardData';
import type { BoardEvent, BoardRef } from './boardTypes';
import { StatusLabel } from '@letsdev-it/capy-react';
import { MONO } from '@letsdev-it/capy-react';
import { useCapyData } from './useCapyData';

export const useDetailsStyles = makeStyles(theme => ({
  paper: { width: 960, maxWidth: '100vw' },
  root: { display: 'flex', flexDirection: 'column', height: '100%' },
  head: {
    padding: theme.spacing(2, 3),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  headTop: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    fontSize: 12,
    color: theme.palette.text.secondary,
    marginRight: theme.spacing(-1),
  },
  crumb: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  title: {
    fontSize: 20,
    fontWeight: 600,
    lineHeight: 1.3,
    margin: theme.spacing(0.5, 0, 1),
    overflowWrap: 'anywhere',
  },
  body: {
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) 300px',
    [theme.breakpoints.down('sm')]: {
      display: 'block',
    },
  },
  single: { flex: 1, minHeight: 0, overflow: 'auto' },
  main: { padding: theme.spacing(0, 3, 3) },
  aside: {
    padding: theme.spacing(0, 2.5, 3),
    borderLeft: `1px solid ${theme.palette.divider}`,
    [theme.breakpoints.down('sm')]: {
      borderLeft: 0,
      padding: theme.spacing(0, 3, 3),
    },
  },
  section: { marginTop: theme.spacing(2.5) },
  heading: {
    fontSize: 13,
    fontWeight: 600,
    margin: theme.spacing(0, 0, 0.75),
  },
  text: {
    fontSize: 14,
    lineHeight: 1.55,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  small: { fontSize: 13, overflowWrap: 'anywhere' },
  goalStatus: { margin: theme.spacing(0.5, 0) },
  muted: { fontSize: 13, color: theme.palette.text.secondary },
  mono: { fontFamily: MONO, fontSize: 12, overflowWrap: 'anywhere' },
  list: { listStyle: 'none', margin: 0, padding: 0 },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.75, 0),
    fontSize: 13,
    '& + &': { borderTop: `1px solid ${theme.palette.divider}` },
  },
  grow: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' },
  prLine: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(0.5, 2),
    marginBottom: theme.spacing(1),
    fontSize: 13,
  },
  link: {
    color: theme.palette.primary.main,
    font: 'inherit',
    background: 'none',
    border: 0,
    padding: 0,
    textAlign: 'left',
    cursor: 'pointer',
    textDecoration: 'none',
    '&:hover': { textDecoration: 'underline' },
  },
  quote: {
    borderLeft: `2px solid ${theme.palette.divider}`,
    paddingLeft: theme.spacing(1.5),
    marginTop: theme.spacing(1),
  },
  actions: {
    display: 'flex',
    gap: theme.spacing(1),
    marginTop: theme.spacing(1.5),
  },
}));

export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const c = useDetailsStyles();
  return (
    <section className={c.section} aria-label={title}>
      <h3 className={c.heading}>{title}</h3>
      {children}
    </section>
  );
}

/** Address of a task or a goal, opened in its own tab. */
export const itemPath = ({ kind, id }: BoardRef) =>
  `/capy?tab=${
    kind === 'task' ? 'tasks' : 'goals'
  }&${kind}=${encodeURIComponent(id)}`;

/** Linked tasks or goals with their status. */
export function Relations({
  title,
  items,
}: {
  title: string;
  items: Relation[];
}) {
  const c = useDetailsStyles();
  if (!items.length) return null;
  return (
    <Section title={title}>
      <ul className={c.list}>
        {items.map(item => (
          <li key={`${item.kind}:${item.id}`} className={c.row}>
            <span className={c.grow}>
              <Link className={c.link} to={itemPath(item)}>
                {item.title}
              </Link>
            </span>
            {item.status && <StatusLabel status={item.status} />}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function Description({ text }: { text?: string | null }) {
  const c = useDetailsStyles();
  return (
    <Section title="Description">
      {text ? (
        <div className={c.text}>{text}</div>
      ) : (
        <div className={c.muted}>No description.</div>
      )}
    </Section>
  );
}

export function ActivitySection({ item }: { item: BoardRef }) {
  const c = useDetailsStyles();
  const { value, error } = useCapyData<{ events: BoardEvent[] }>(
    `/board/${item.kind}s/${item.id}/events`,
  );
  return (
    <Section title="Activity">
      {error && !value && (
        <Alert severity="warning">Could not load activity.</Alert>
      )}
      {value?.events.length === 0 && (
        <div className={c.muted}>No activity yet.</div>
      )}
      {value && <Activity events={value.events} />}
    </Section>
  );
}

/** The drawer the Tasks and Goals tabs open: a header, the content and a side column. */
export function DetailsDrawer({
  item,
  title,
  crumb,
  status,
  actions,
  aside,
  children,
  close,
}: {
  item: BoardRef;
  title: string;
  crumb?: ReactNode;
  status: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  close: () => void;
}) {
  const c = useDetailsStyles();
  return (
    <Drawer anchor="right" open onClose={close} classes={{ paper: c.paper }}>
      <div
        className={c.root}
        role="dialog"
        aria-label={item.kind === 'task' ? 'Task details' : 'Goal details'}
      >
        <header className={c.head}>
          <div className={c.headTop}>
            <span className={c.crumb}>
              {crumb}{' '}
              <span className={c.mono} title={item.id}>
                {item.id.slice(0, 8)}
              </span>
            </span>
            {actions}
            <IconButton
              aria-label={`Close ${item.kind}`}
              size="small"
              onClick={close}
            >
              <Close fontSize="small" />
            </IconButton>
          </div>
          <h2 className={c.title}>{title}</h2>
          {status}
        </header>
        <div className={aside ? c.body : c.single}>
          <div className={c.main}>{children}</div>
          {aside && <aside className={c.aside}>{aside}</aside>}
        </div>
      </div>
    </Drawer>
  );
}

const WITHDRAWALS = {
  canceled: {
    button: (kind: string) => `Cancel ${kind}`,
    text: (title: string) => `This cancels the task "${title}".`,
    confirm: 'Confirm cancel',
  },
  failed: {
    button: () => 'Mark as failed',
    text: (title: string) =>
      `This ends the task "${title}" without its result. Tasks that depend on it keep waiting.`,
    confirm: 'Confirm failure',
  },
};

/** Button that ends a task or a goal once the user confirms it. */
export function CancelButton({
  item,
  title,
  version,
  as = 'canceled',
  reload,
  done,
}: {
  item: BoardRef;
  title: string;
  version: number;
  /** Only a task can fail. */
  as?: keyof typeof WITHDRAWALS;
  reload: () => void;
  done: () => void;
}) {
  const post = usePost();
  const texts = WITHDRAWALS[as];
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const withdraw = async () => {
    setBusy(true);
    const result = await post('/board/withdraw', {
      item,
      version,
      as,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
    setBusy(false);
    setMessages(result.messages);
    if (result.ok || result.stale) reload();
    if (result.ok) done();
  };
  return (
    <>
      <Button
        size="small"
        onClick={() => {
          setMessages([]);
          setOpen(true);
        }}
      >
        {texts.button(item.kind)}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <DialogTitle>{texts.button(item.kind)}?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            {item.kind === 'goal'
              ? `This cancels the goal "${title}" and its unfinished tasks.`
              : texts.text(title)}
          </Typography>
          <TextField
            fullWidth
            variant="outlined"
            size="small"
            id={`${as}-reason`}
            label="Reason (optional)"
            value={reason}
            onChange={e => setReason(e.target.value)}
            style={{ marginTop: 16 }}
          />
          <Errors messages={messages} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Keep</Button>
          <Button color="secondary" disabled={busy} onClick={withdraw}>
            {texts.confirm}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

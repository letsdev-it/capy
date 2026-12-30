import { useContext, useState } from 'react';
import { Button, Tab, Tabs, Typography } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Alert from '@material-ui/lab/Alert';
import { Link, useSearchParams } from 'react-router-dom';
import { Errors, usePost } from './boardApi';
import { StatusLabel } from '@letsdev-it/capy-react';
import { useCenterStyles } from '@letsdev-it/capy-react';
import { itemPath } from './detailsUI';
import { formatAge, formatTimestamp } from './format';
import { humanize } from '@letsdev-it/capy-react';
import { RADIUS } from '@letsdev-it/capy-react';
import { RefreshContext, useCapyData } from './useCapyData';
import { TYPES } from './waiting';

/** The shape of `GET /board/inbox`: open items first, the newest on top. */
export type InboxItem = {
  id: string;
  taskId: string;
  title: string;
  goalTitle: string | null;
  repo: string | null;
  category: 'question' | 'review' | 'problem' | 'result';
  reason: string;
  detail: string | null;
  pullRequest: { number: number; url: string } | null;
  createdAt: string;
  open: boolean;
};

const CATEGORIES: [InboxItem['category'] | 'all', string][] = [
  ['all', 'All'],
  ['question', 'Questions'],
  ['review', 'Pull requests'],
  ['problem', 'Problems'],
  ['result', 'Results'],
];

const NAMES: Record<string, string> = {
  ...TYPES,
  done: 'Done',
  failed: 'Failed',
  source_changed: 'Changed there',
  source_gone: 'Taken back',
};

/** It asks for nothing that Capy could see, so people put it away. */
const canBeRead = (item: InboxItem) =>
  item.category === 'result' || item.reason.startsWith('source_');

const useStyles = makeStyles(theme => ({
  heading: { margin: theme.spacing(3, 0, 1), fontSize: 13, fontWeight: 600 },
  item: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: theme.spacing(1.5),
    padding: theme.spacing(1.5, 2),
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: RADIUS,
    background: theme.palette.background.paper,
    marginBottom: theme.spacing(1),
  },
  over: { background: 'transparent', opacity: 0.7 },
  kind: { flex: '0 0 116px' },
  main: { flex: 1, minWidth: 0, fontSize: 13 },
  title: {
    fontSize: 14,
    fontWeight: 600,
    color: theme.palette.text.primary,
    '&:hover': { color: theme.palette.primary.main },
  },
  detail: {
    marginTop: 4,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    display: '-webkit-box',
    '-webkit-line-clamp': 12,
    '-webkit-box-orient': 'vertical',
    overflow: 'hidden',
  },
  note: { fontSize: 12, color: theme.palette.text.secondary },
  link: { color: theme.palette.primary.main },
}));

const useInbox = (enabled = true) =>
  useCapyData<{ items: InboxItem[] }>(enabled ? '/board/inbox' : undefined);

const label = (name: string, count: number) =>
  count ? `${name} (${count})` : name;

/** How much waits for people, for the name of the tab. */
export const useOpenCount = (enabled = true) =>
  (useInbox(enabled).value?.items ?? []).filter(i => i.open).length;

function Item({ item, read }: { item: InboxItem; read?: () => void }) {
  const c = useStyles();
  const { reason, pullRequest: pr } = item;
  const failure = ['error', 'failed', 'block'].includes(reason);
  // A block of the workflow asks, though the task waits for a decision.
  const asks = item.category === 'question' && reason === 'decision';
  let status = item.category === 'result' ? reason : 'needs_human';
  if (failure) status = 'error';
  return (
    <li className={`${c.item} ${item.open ? '' : c.over}`}>
      <span className={c.kind}>
        <StatusLabel
          status={status}
          label={asks ? NAMES.question : NAMES[reason] ?? humanize(reason)}
        />
      </span>
      <div className={c.main}>
        <Link
          className={c.title}
          to={itemPath({ kind: 'task', id: item.taskId })}
          onClick={read}
        >
          {item.title}
        </Link>
        <div className={c.note}>
          {[item.goalTitle, item.repo].filter(Boolean).join(' · ')}
          {pr && (
            <>
              {' · '}
              <a
                className={c.link}
                href={pr.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                PR #{pr.number}
              </a>
            </>
          )}
        </div>
        {item.detail && <div className={c.detail}>{item.detail}</div>}
      </div>
      <span className={c.note} title={formatTimestamp(item.createdAt)}>
        {formatAge(item.createdAt)}
      </span>
      {read && (
        <Button size="small" onClick={read}>
          Mark as read
        </Button>
      )}
    </li>
  );
}

/**
 * Everything that people are told. Requests stay until the task is
 * helped, so nothing here can be put away by mistake; results until read.
 */
export function Inbox() {
  const c = useStyles();
  const center = useCenterStyles();
  const post = usePost();
  const { value, error, reload } = useInbox();
  // The tab shows the number as well.
  const { refresh = reload } = useContext(RefreshContext);
  const [messages, setMessages] = useState<string[]>([]);
  const [params, setParams] = useSearchParams();
  const picked =
    CATEGORIES.find(([id]) => id === params.get('category'))?.[0] ?? 'all';
  if (!value) {
    return error ? (
      <Alert severity="warning">
        Could not load the inbox ({error.message}).
      </Alert>
    ) : (
      <Typography color="textSecondary">Loading…</Typography>
    );
  }
  const read = async (ids: string[]) => {
    const r = await post('/board/inbox/read', { ids });
    setMessages(r.messages);
    refresh();
  };
  const of = (category: string) =>
    value.items.filter(i => category === 'all' || i.category === category);
  const shown = of(picked);
  const open = shown.filter(i => i.open);
  const over = shown.filter(i => !i.open);
  const results = open.filter(i => i.category === 'result');
  return (
    <>
      <div className={center.bar} style={{ marginBottom: 0 }}>
        <Tabs
          value={picked}
          onChange={(_, category) =>
            setParams(
              category === 'all'
                ? { tab: 'inbox' }
                : { tab: 'inbox', category },
            )
          }
          className={center.tabs}
          style={{ marginBottom: 0, borderBottom: 0 }}
          indicatorColor="primary"
          textColor="primary"
          aria-label="Inbox"
        >
          {CATEGORIES.map(([id, name]) => (
            <Tab
              key={id}
              value={id}
              label={label(name, of(id).filter(i => i.open).length)}
            />
          ))}
        </Tabs>
        {results.length > 1 && (
          <Button size="small" onClick={() => read(results.map(i => i.id))}>
            Mark all results as read
          </Button>
        )}
      </div>
      <Errors messages={messages} />
      {open.length ? (
        <ul style={{ listStyle: 'none', padding: 0 }} aria-label="Open">
          {open.map(item => (
            <Item
              key={item.id}
              item={item}
              read={canBeRead(item) ? () => read([item.id]) : undefined}
            />
          ))}
        </ul>
      ) : (
        <Typography color="textSecondary" style={{ marginTop: 24 }}>
          Nothing waits for you.
        </Typography>
      )}
      {over.length > 0 && (
        <>
          <Typography component="h2" className={c.heading}>
            Earlier
          </Typography>
          <ul style={{ listStyle: 'none', padding: 0 }} aria-label="Earlier">
            {over.map(item => (
              <Item key={item.id} item={item} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

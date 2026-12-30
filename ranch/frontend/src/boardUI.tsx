import { useState } from 'react';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Button,
  FormControlLabel,
  Switch,
  Typography,
} from '@material-ui/core';
import { makeStyles, useTheme } from '@material-ui/core/styles';
import Alert from '@material-ui/lab/Alert';
import type { BoardData } from './boardTypes';
import { statusTone } from '@letsdev-it/capy-react';
import { NewGoal } from './NewGoal';
import { MONO, RADIUS, toneColor } from '@letsdev-it/capy-react';
import { useCapyData } from './useCapyData';

export type Column<S extends string> = { title: string; statuses: S[] };

export const useBoardStyles = makeStyles(theme => ({
  bar: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.spacing(2),
    marginBottom: theme.spacing(2),
  },
  summary: {
    flex: 1,
    fontSize: 13,
    color: theme.palette.text.secondary,
  },
  columns: {
    display: 'flex',
    gap: theme.spacing(1),
    overflowX: 'auto',
    minHeight: 'calc(100vh - 220px)',
  },
  column: { flex: '1 1 250px', minWidth: 250 },
  // Keeps a few cards from stretching once the other columns are folded.
  narrow: { maxWidth: 420 },
  columnHead: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: theme.spacing(1),
    padding: theme.spacing(1, 0.25),
    borderTop: `2px solid ${theme.palette.divider}`,
    fontSize: 13,
    fontWeight: 600,
  },
  count: { color: theme.palette.text.secondary, fontWeight: 400 },
  // An empty column keeps its place in the flow without taking room from work.
  collapsed: {
    flex: '0 0 28px',
    borderTop: `2px solid ${theme.palette.divider}`,
    padding: theme.spacing(1, 0),
    display: 'flex',
    justifyContent: 'center',
    fontSize: 12,
    color: theme.palette.text.secondary,
    '& span': { writingMode: 'vertical-rl', whiteSpace: 'nowrap' },
  },
  card: {
    display: 'block',
    width: '100%',
    padding: 0,
    marginBottom: theme.spacing(1),
    textAlign: 'left',
    font: 'inherit',
    color: theme.palette.text.primary,
    background: theme.palette.background.paper,
    border: `1px solid var(--outline-border, ${theme.palette.divider})`,
    boxShadow: 'var(--capy-card-shadow, none)',
    borderRadius: RADIUS,
    cursor: 'pointer',
    '&:hover, &:focus-visible': {
      borderColor: theme.palette.primary.main,
      outline: 'none',
    },
  },
  cardBody: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 6,
    padding: theme.spacing(1.25, 1.5),
  },
  goal: {
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 12,
    color: theme.palette.text.secondary,
  },
  title: {
    fontSize: 14,
    fontWeight: 600,
    lineHeight: 1.35,
    overflowWrap: 'anywhere',
  },
  source: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '2px 10px',
    fontFamily: MONO,
    fontSize: 11,
    color: theme.palette.text.secondary,
    overflowWrap: 'anywhere',
  },
  note: { fontSize: 12, color: theme.palette.text.secondary },
  capy: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.75, 1.5),
    borderTop: `1px solid ${theme.palette.divider}`,
    fontSize: 12,
  },
  capyName: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  empty: {
    borderTop: `1px solid ${theme.palette.divider}`,
    padding: theme.spacing(6, 2),
    textAlign: 'center',
  },
}));

/** The open item is kept in the URL so links and browser history work. */
export function useOpenItem(kind: 'task' | 'goal') {
  const [params, setParams] = useSearchParams();
  // Links already posted by Capy may use the former name.
  const legacyGoal = kind === 'goal' && params.get('tab') === 'needs';
  const open = (id: string | null) =>
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (legacyGoal) {
        next.set('tab', 'goals');
        next.delete('need');
      }
      if (id) next.set(kind, id);
      else next.delete(kind);
      return next;
    });
  return [
    params.get(kind) ?? (legacyGoal ? params.get('need') : null),
    open,
  ] as const;
}

export function BoardCard({
  label,
  onOpen,
  children,
  footer,
}: {
  label: string;
  onOpen: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const c = useBoardStyles();
  return (
    <button className={c.card} onClick={onOpen} aria-label={label}>
      <div className={c.cardBody}>{children}</div>
      {footer}
    </button>
  );
}

function BoardColumn({
  title,
  status,
  cards,
  collapseEmpty,
}: {
  title: string;
  status: string;
  collapseEmpty: boolean;
  cards: ReactNode[];
}) {
  const c = useBoardStyles();
  const theme = useTheme();
  if (!cards.length && collapseEmpty)
    return (
      <div className={c.collapsed} role="region" aria-label={title}>
        <span>{title}</span>
      </div>
    );
  return (
    <div
      className={`${c.column} ${collapseEmpty ? c.narrow : ''}`}
      role="region"
      aria-label={title}
    >
      <div
        className={c.columnHead}
        style={{ borderTopColor: toneColor(theme, statusTone(status)) }}
      >
        <span>{title}</span>
        <span className={c.count}>{cards.length}</span>
      </div>
      {cards}
    </div>
  );
}

/** Columns by status with the toolbar; tasks and goals differ in the cards. */
export function StatusBoard<
  S extends string,
  T extends { id: string; status: S },
>({
  columns,
  canceled,
  select,
  summary,
  noun,
  emptyHint,
  collapseEmpty = false,
  canCreate = false,
  filter,
  renderCard,
  renderDetails,
}: {
  columns: Column<S>[];
  canceled: Column<S>;
  select: (data: BoardData) => T[];
  summary: (visible: T[]) => string;
  noun: 'tasks' | 'goals';
  emptyHint: string;
  /** Folds empty columns, for a flow with too many to show at full width. */
  collapseEmpty?: boolean;
  /** Controls that narrow the board down, and what they let through. */
  filter?: {
    controls: (data: BoardData) => ReactNode;
    matches: (item: T) => boolean;
  };
  /** Offers the form for a new goal. */
  canCreate?: boolean;
  renderCard: (item: T, column: Column<S>, data: BoardData) => ReactNode;
  renderDetails: (data: BoardData, reload: () => void) => ReactNode;
}) {
  const c = useBoardStyles();
  const { value: data, error, reload } = useCapyData<BoardData>('/board');
  const [showCanceled, setShowCanceled] = useState(false);
  const [creating, setCreating] = useState(false);
  const shown = showCanceled ? [...columns, canceled] : columns;
  const items = data ? select(data) : [];
  const inColumns = items.filter(item =>
    shown.some(column => column.statuses.includes(item.status)),
  );
  const visible = filter ? inColumns.filter(filter.matches) : inColumns;
  let nothing = `No ${noun} yet.`;
  if (inColumns.length) nothing = `No ${noun} match the filters.`;
  else if (items.length) nothing = 'Everything here is canceled.';
  return (
    <div>
      <div className={c.bar}>
        <span className={c.summary}>{data && summary(visible)}</span>
        {data && filter?.controls(data)}
        <FormControlLabel
          control={
            <Switch
              size="small"
              color="primary"
              checked={showCanceled}
              onChange={e => setShowCanceled(e.target.checked)}
            />
          }
          label={<Typography variant="body2">Show canceled</Typography>}
        />
        {canCreate && (
          <Button
            variant="contained"
            color="primary"
            size="small"
            onClick={() => setCreating(true)}
          >
            New goal
          </Button>
        )}
      </div>
      {error && !data && (
        <Alert severity="warning">
          Could not load the {noun} ({error.message}).
        </Alert>
      )}
      {data && !visible.length && (
        <div className={c.empty}>
          <Typography variant="subtitle1">{nothing}</Typography>
          {!inColumns.length && (
            <Typography variant="body2" color="textSecondary">
              {emptyHint}
            </Typography>
          )}
        </div>
      )}
      {data && visible.length > 0 && (
        <div className={c.columns}>
          {shown.map(column => (
            <BoardColumn
              key={column.title}
              title={column.title}
              status={column.statuses[0]}
              collapseEmpty={collapseEmpty}
              cards={visible
                .filter(item => column.statuses.includes(item.status))
                .map(item => renderCard(item, column, data))}
            />
          ))}
        </div>
      )}
      {data && renderDetails(data, reload)}
      {data && creating && (
        <NewGoal
          data={data}
          close={() => setCreating(false)}
          done={() => {
            setCreating(false);
            reload();
          }}
        />
      )}
    </div>
  );
}

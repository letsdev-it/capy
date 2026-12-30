import type { ReactNode } from 'react';
import { Button, Paper, Typography } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import { MONO, RADIUS, toneColor } from './theme';

export const useCenterStyles = makeStyles(theme => ({
  preview: {
    background: theme.palette.background.default,
    color: theme.palette.text.primary,
    minHeight: '100vh',
    '&[data-palette="slate"] $stat': {
      boxShadow:
        'inset 0 2px color-mix(in srgb, var(--metric) 55%, transparent)',
      background: `color-mix(in srgb, var(--metric) 3%, ${theme.palette.background.paper})`,
      '&:hover': { background: theme.palette.action.hover },
    },
    '&[data-palette="outline"]': {
      '--capy-card-shadow': 'inset 3px 0 var(--outline-accent)',
      '--outline-accent': theme.palette.type === 'dark' ? '#86c7bc' : '#247769',
      '--outline-border': theme.palette.type === 'dark' ? '#708d8b' : '#91b3ad',
      '& $panel, & $stats': {
        borderColor: 'var(--outline-border)',
        borderRadius: 4,
      },
      '& $panelHead': {
        background: theme.palette.background.paper,
        boxShadow: 'inset 3px 0 var(--outline-accent)',
      },
      '& $stat': {
        background: theme.palette.background.paper,
        boxShadow: 'none',
        '& strong': { color: theme.palette.text.primary },
        '&:hover': { boxShadow: 'inset 0 0 0 1px var(--outline-accent)' },
      },
      '& $stat:first-child': { boxShadow: 'inset 3px 0 var(--outline-accent)' },
    },
    '& $tabs button': { color: theme.palette.text.secondary, opacity: 1 },
    '& $tabs button:hover': {
      background: theme.palette.action.hover,
      color: theme.palette.text.primary,
    },
    '& $tabs button[aria-selected=true]': {
      color: theme.palette.primary.main,
      background: theme.palette.action.hover,
    },
    '& $panel': {
      background: theme.palette.background.paper,
      color: theme.palette.text.primary,
      borderColor: theme.palette.divider,
    },
    '& $panelHead': { background: theme.palette.action.hover },
    '& $panelHead button': { color: theme.palette.primary.main },
    '& $table th': { background: theme.palette.background.paper },
    '& $task a': { color: theme.palette.text.primary },
    '& $task a:hover': { color: theme.palette.primary.main },
    [theme.breakpoints.down('sm')]: {
      '& $table td, & $table th': { padding: '9px 8px' },
      '& $task': { minWidth: 120 },
      '& $capacityRow': {
        gridTemplateColumns: 'minmax(0,1.3fr) repeat(2,minmax(0,1fr))',
      },
    },
    '& $stat': {
      '--metric': theme.palette.primary.main,
      '&:nth-child(2)': { '--metric': theme.palette.info.main },
      '&:nth-child(3)': { '--metric': theme.palette.secondary.main },
      '&:nth-child(4)': { '--metric': toneColor(theme, 'warning') },
      boxShadow: 'inset 0 2px var(--metric)',
      background: `color-mix(in srgb, var(--metric) 6%, ${theme.palette.background.paper})`,
      '& strong': { color: 'var(--metric)' },
      '&:hover': {
        background: `color-mix(in srgb, var(--metric) 12%, ${theme.palette.background.paper})`,
      },
    },
  },
  root: {
    maxWidth: 1600,
    margin: '0 auto',
    padding: theme.spacing(0, 0, 4),
    fontVariantNumeric: 'tabular-nums',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.spacing(1.25),
  },
  bar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: theme.spacing(2),
    marginBottom: theme.spacing(2),
  },
  tabs: {
    borderBottom: `1px solid ${theme.palette.divider}`,
    marginBottom: theme.spacing(3),
    minHeight: 40,
    '& button': {
      minWidth: 0,
      minHeight: 40,
      padding: '6px 14px',
      textTransform: 'none',
      letterSpacing: 0,
      fontSize: 14,
    },
  },
  stats: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4,minmax(0,1fr))',
    // One strip of cells: the gap shows the divider colour between them.
    gap: 1,
    background: theme.palette.divider,
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: RADIUS,
    marginBottom: 24,
    [theme.breakpoints.down('sm')]: {
      gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
    },
  },
  stat: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    padding: '14px 16px',
    textAlign: 'left',
    background: theme.palette.background.paper,
    border: 0,
    color: theme.palette.text.primary,
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 13,
    '&:hover strong': { color: theme.palette.primary.main },
    '& strong': {
      fontSize: 26,
      fontWeight: 600,
      margin: '4px 0',
      lineHeight: 1.2,
    },
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0,1.8fr) minmax(295px,1fr)',
    gap: 20,
    alignItems: 'start',
    [theme.breakpoints.down('md')]: { gridTemplateColumns: 'minmax(0,1fr)' },
  },
  panel: {
    minWidth: 0,
    borderRadius: RADIUS,
    marginBottom: 24,
    overflow: 'hidden',
  },
  panelHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '8px 16px',
    minHeight: 44,
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  item: {
    padding: '12px 16px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
    flexWrap: 'wrap',
    '& + &': { borderTop: `1px solid ${theme.palette.divider}` },
  },
  grow: { flex: '1 1 155px', minWidth: 0, overflowWrap: 'anywhere' },
  fields: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: theme.spacing(2),
    rowGap: theme.spacing(0.5),
    margin: 0,
    fontSize: 13,
    '& dt': { color: theme.palette.text.secondary },
    '& dd': { margin: 0, overflowWrap: 'anywhere' },
  },
  mono: { fontFamily: MONO, fontSize: '0.92em' },
  muted: {
    fontSize: 13,
    color: theme.palette.text.secondary,
    overflowWrap: 'anywhere',
  },
  table: {
    borderCollapse: 'collapse',
    width: '100%',
    fontSize: 13,
    textAlign: 'left',
    '& th, & td': { padding: '10px 16px', verticalAlign: 'middle' },
    '& th': {
      color: theme.palette.text.secondary,
      fontWeight: 500,
      whiteSpace: 'nowrap',
      fontSize: 12,
    },
    '& td': { borderTop: `1px solid ${theme.palette.divider}` },
    '& tbody tr:hover': { background: theme.palette.action.hover },
  },
  task: {
    minWidth: 200,
    maxWidth: 395,
    overflowWrap: 'anywhere',
    '& a': { fontWeight: 600 },
  },
  action: {
    cursor: 'pointer',
    border: 0,
    background: 'none',
    padding: 0,
    color: theme.palette.primary.main,
    font: 'inherit',
    textAlign: 'left',
    '&:hover': { textDecoration: 'underline' },
  },
  meter: {
    width: '100%',
    height: 3,
    background: theme.palette.action.selected,
    marginTop: 7,
    overflow: 'hidden',
    '& div': { height: '100%', background: theme.palette.primary.main },
  },
  compact: { whiteSpace: 'nowrap' },
  capacityRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0,1.4fr) repeat(2,minmax(95px,1fr))',
    alignItems: 'center',
    gap: theme.spacing(1.5),
    padding: '8px 16px',
    fontSize: 13,
    overflowWrap: 'anywhere',
    '& + &': { borderTop: `1px solid ${theme.palette.divider}` },
  },
  drawer: { width: 720, maxWidth: '100vw', overflowWrap: 'anywhere' },
  section: {
    padding: theme.spacing(2),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  avatar: {
    height: 40,
    width: 60,
    objectFit: 'contain',
    imageRendering: 'pixelated',
  },
  empty: {
    padding: 16,
    color: theme.palette.text.secondary,
    fontSize: 13,
  },
}));

export function Panel({
  title,
  action,
  children,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const c = useCenterStyles();
  return (
    <Paper variant="outlined" className={c.panel}>
      {title && (
        <div className={c.panelHead}>
          <Typography
            component="h2"
            variant="subtitle1"
            style={{ fontWeight: 600 }}
          >
            {title}
          </Typography>
          {action}
        </div>
      )}
      {children}
    </Paper>
  );
}
export function TableView({
  columns,
  children,
}: {
  columns: ReactNode[];
  children: ReactNode;
}) {
  const c = useCenterStyles();
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className={c.table}>
        <thead>
          <tr>
            {columns.map((col, i) => (
              <th key={i} scope="col">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export function Meter({
  used,
  total,
  label,
}: {
  used: number;
  total: number;
  label?: string;
}) {
  const c = useCenterStyles();
  return (
    <div style={{ minWidth: 95 }}>
      <div className={c.row} style={{ justifyContent: 'space-between' }}>
        {label && <span className={c.muted}>{label}</span>}
        <span>
          {used} / {total}
        </span>
      </div>
      <div className={c.meter}>
        <div
          style={{
            width: `${total ? Math.min(100, (100 * used) / total) : 0}%`,
          }}
        />
      </div>
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className={useCenterStyles().empty}>{children}</div>;
}
export function ShowMore({ onClick }: { onClick: () => void }) {
  return (
    <Button onClick={onClick} fullWidth color="primary">
      Show more
    </Button>
  );
}

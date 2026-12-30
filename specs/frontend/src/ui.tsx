import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Paper, Typography } from '@material-ui/core';
import { alpha, makeStyles } from '@material-ui/core/styles';
import { SpecsApiError } from './api';

const mono = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export const useStyles = makeStyles(theme => ({
  content: {
    padding: '0 4px 16px',
    minWidth: 0,
    '--ink': theme.palette.primary.main,
    '--muted': theme.palette.text.secondary,
    '--edge': theme.palette.divider,
    '--tint': alpha(
      theme.palette.primary.main,
      theme.palette.type === 'dark' ? 0.16 : 0.08,
    ),
    '--paper': theme.palette.background.paper,
    '--rail': theme.palette.background.default,
    '--bar': theme.palette.background.paper,
    '--teal': theme.palette.primary.main,
    '--amber': theme.palette.type === 'dark' ? '#fdc069' : '#925600',
    '--green': theme.palette.type === 'dark' ? '#90d6a5' : '#197543',
    '--violet': theme.palette.type === 'dark' ? '#d3a9fa' : '#7b1fa2',
    '& a': { color: 'var(--ink)' },
    '& button:focus-visible,& select:focus-visible': {
      outline: '2px solid var(--ink)',
      outlineOffset: -2,
    },
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: theme.zIndex.modal - 1,
    background: 'var(--paper)',
    overflow: 'auto',
    overscrollBehavior: 'contain',
    outline: 0,
    '& $workspace': {
      height: '100%',
      minHeight: 0,
      border: 0,
      borderRadius: 0,
    },
    '& $main, & $side': {
      overflow: 'auto',
      overscrollBehavior: 'contain',
      minHeight: 0,
    },
    '& $tabs': { position: 'sticky', top: 0, zIndex: 4 },
    '& $tools[role=group]': { top: 47 },
    '& $article': { maxWidth: 960 },
    [theme.breakpoints.down('sm')]: { '& $side': { maxHeight: '32vh' } },
  },
  expandButton: {
    marginLeft: 'auto',
    position: 'sticky',
    right: 0,
    '&&': { background: 'var(--rail)', color: 'var(--ink)', padding: '0 14px' },
    '&& svg': { fontSize: 23 },
  },
  workspace: {
    '& img[data-pose="write"]': { display: 'none' },
    '&:has([data-writing="true"]):not(:has([hidden] [data-writing="true"]))': {
      '& img[data-pose="read"]': { display: 'none' },
      '& img[data-pose="write"]': { display: 'block' },
    },
    display: 'flex',
    minHeight: '68vh',
    background: 'var(--paper)',
    border: '1px solid var(--edge)',
    borderRadius: 3,
    [theme.breakpoints.down('sm')]: { flexDirection: 'column' },
  },
  side: {
    width: 248,
    flexShrink: 0,
    background: 'var(--rail)',
    borderRight: '1px solid var(--edge)',
    [theme.breakpoints.down('sm')]: {
      width: '100%',
      maxHeight: 255,
      overflow: 'auto',
    },
  },
  caption: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    fontSize: 19,
    fontWeight: 700,
    letterSpacing: '-.4px',
    padding: '8px 15px 10px',
    '& img': {
      height: 56,
      width: 56,
      objectFit: 'contain',
    },
  },
  repo: {
    fontWeight: 600,
    fontSize: 14,
    padding: '0 16px 5px',
    overflowWrap: 'anywhere',
  },
  branch: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    color: 'var(--green)',
    font: `12px ${mono}`,
    padding: '0 14px 14px',
    '& svg': { fontSize: 16 },
  },
  folder: {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    font: `600 12px ${mono}`,
    padding: '13px 15px 7px',
    borderTop: '1px solid var(--edge)',
    overflowWrap: 'anywhere',
    '& svg': { color: 'var(--amber)' },
  },
  main: {
    display: 'flex',
    flexDirection: 'column',
    '& > div:not([hidden]):has(> footer)': {
      display: 'flex',
      flexDirection: 'column',
      flex: '1 0 auto',
    },
    flex: 1,
    minWidth: 0,
    '& > div > [role=alert],& > div > [role=status]': {
      padding: '10px 18px',
      fontSize: 14,
    },
  },
  tabs: {
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    overflowX: 'auto',
    borderBottom: '1px solid var(--edge)',
    background: 'var(--rail)',
    '& button': {
      font: 'inherit',
      fontWeight: 500,
      fontSize: 13,
      display: 'flex',
      alignItems: 'center',
      gap: 7,
      padding: '0 14px',
      height: 46,
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      background: 'transparent',
      color: 'var(--muted)',
      border: 0,
      '& svg': { fontSize: 18, color: 'var(--ink)' },
      '&:first-child svg': { color: 'var(--muted)' },
      '&:nth-child(3) svg': { color: 'var(--amber)' },
      '&:nth-child(4) svg': { color: 'var(--green)' },
      '&:nth-child(5) svg': { color: 'var(--violet)' },
      '&:hover': { background: 'var(--tint)' },
      '&[aria-pressed=true]': {
        color: 'var(--ink)',
        background: 'var(--tint)',
        boxShadow: 'inset 0 -2px var(--ink)',
      },
    },
  },
  filename: {
    font: `500 13px ${mono}`,
    marginRight: 'auto',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    maxWidth: '100%',
    color: 'var(--teal)',
  },
  controls: {
    borderTop: '1px solid var(--edge)',
    padding: '13px 14px',
    background: 'var(--rail)',
    '& $tools': { padding: '6px 0', gap: 6 },
    '& select': { flex: 1, minWidth: 100, maxWidth: '100%', height: 32 },
    '& button': { padding: '4px 8px', color: 'var(--ink)' },
    '& button:disabled': { color: 'var(--muted)', opacity: 0.7 },

    '& button[aria-label="Refresh drafts"]': { padding: 4 },
  },
  changeBar: {
    position: 'sticky',
    bottom: 0,
    marginTop: 'auto',
    zIndex: 3,
    background: 'var(--rail)',
    borderTop: '1px solid var(--edge)',
    fontSize: 13,
    '& button': { fontSize: 13, textTransform: 'none', borderRadius: 2 },
    '& [role=alert]': {
      padding: '7px 16px',
      maxHeight: '16vh',
      overflow: 'auto',
    },
  },
  changeLine: {
    display: 'flex',
    alignItems: 'center',
    padding: '0 12px',
    gap: 6,
    '& > button:first-child': {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      flex: 1,
      minHeight: 40,
      cursor: 'pointer',
      border: 0,
      font: 'inherit',
      fontWeight: 600,
      background: 'transparent',
      color: 'var(--ink)',
      whiteSpace: 'nowrap',
    },
    '& small': { fontSize: 12, color: 'var(--muted)', fontWeight: 400 },
    [theme.breakpoints.down('xs')]: { '& small': { display: 'none' } },
  },
  expandHint: { marginLeft: 'auto', display: 'flex' },
  changes: {
    maxHeight: 'min(40vh,460px)',
    overflow: 'auto',
    overscrollBehavior: 'contain',
    padding: '0 16px 12px',
    '& small': { color: 'var(--muted)' },
    '& pre': { maxHeight: 'none' },
  },
  commitRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    padding: '10px 0',
    position: 'sticky',
    top: 0,
    background: 'var(--rail)',
    zIndex: 1,
    '& .MuiTextField-root': { flex: '1 1 200px' },
    '& .MuiInputBase-root': {
      borderRadius: 3,
      fontSize: 13,
      background: 'var(--paper)',
    },
    '& .MuiInputLabel-root': { fontSize: 13 },

    '& button$push': {
      background: 'var(--teal)',
      color: theme.palette.primary.contrastText,
      boxShadow: 'none',
      marginLeft: 'auto',
      padding: '5px 14px',
      fontWeight: 700,
      '&:hover': { filter: 'brightness(1.08)' },
      '&:disabled': { opacity: 0.55 },
      '& svg': { fontSize: 17 },
    },
  },
  push: {},
  controlHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontWeight: 600,
    fontSize: 14,
    marginBottom: 5,
  },
  badge: {
    fontSize: 11,
    fontWeight: 600,
    lineHeight: '18px',
    padding: '0 8px',
    display: 'inline-block',
    borderRadius: 12,
    background: theme.palette.primary.main,
    color: theme.palette.primary.contrastText,
    '&[data-state="merged"]': { background: '#ce93d8', color: '#301437' },
    '&[data-state="draft"]': { background: '#fdc069', color: '#3c2406' },
    '&[data-state="open"],&[data-state="clean"]': {
      background: '#91d1a2',
      color: '#112e1b',
    },
    '&[data-state="closed"]': { background: '#f28b82', color: '#421812' },
  },
  crumb: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
    fontSize: 12,
    padding: '7px 18px',
    minHeight: 39,
    borderBottom: '1px solid var(--edge)',
    overflowWrap: 'anywhere',
    '& span': {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      color: 'var(--muted)',
    },
  },
  tools: {
    display: 'flex',
    gap: 4,
    alignItems: 'center',
    flexWrap: 'wrap',
    padding: '6px 16px',
    '&[role=group]': {
      position: 'sticky',
      top: 0,
      zIndex: 2,
      background: 'var(--bar)',
      borderBlock: '1px solid var(--edge)',
      '& button': {
        minWidth: 30,
        padding: 5,
        color: 'var(--muted)',
        '&:hover': { color: 'var(--ink)', background: 'var(--tint)' },
      },
      '& button:disabled': { opacity: 0.4 },
      '& button svg': { fontSize: 18 },
      '& select': {
        background: 'var(--paper)',
        color: 'var(--ink)',
        marginRight: 6,
      },
      '& button[aria-pressed=true]': { color: 'var(--teal)' },
      '& button[aria-label="Link"]': { color: 'var(--teal)' },
      '& button[aria-label="Insert table"]': { color: 'var(--violet)' },
    },
    '& select': {
      font: 'inherit',
      fontSize: 13,
      padding: '6px 12px',
      background: 'var(--bar)',
      color: 'inherit',
      border: '1px solid var(--edge)',
      borderRadius: 2,
    },
    '& button': {
      minWidth: 30,
      fontSize: 12,
      borderRadius: 2,
      textTransform: 'none',
    },
    '& [aria-pressed=true]': { background: 'var(--tint)', color: 'var(--ink)' },
    '& code': { marginLeft: 12, fontSize: 11, color: 'var(--muted)' },
  },
  article: {
    '& .ProseMirror': {
      outline: 'none',
      minHeight: 280,
      whiteSpace: 'pre-wrap',
    },
    '& .ProseMirror li p,& .ProseMirror td p,& .ProseMirror th p': {
      margin: 0,
    },
    '& .ProseMirror .selectedCell': { background: 'var(--tint)' },
    maxWidth: 820,
    margin: '12px auto 60px',
    padding: '0 clamp(20px,4vw,60px)',
    fontSize: 16,
    lineHeight: 1.74,
    overflowWrap: 'anywhere',
    '& h1,& h2,& h3': {
      fontWeight: 600,
      lineHeight: 1.3,
      letterSpacing: '-.025em',
      margin: '1.4em 0 .6em',
    },
    '& h1': {
      fontSize: 30,
      marginTop: 16,
      paddingBottom: 16,
      borderBottom: '1px solid var(--edge)',
    },
    '& h2': { fontSize: 22, color: 'var(--teal)' },
    '& h3': { fontSize: 18 },
    '& li': { marginBottom: 7 },
    '& li::marker': { color: 'var(--ink)' },
    '& a': { textUnderlineOffset: 3 },
    '& code': {
      fontFamily: mono,
      color: 'var(--amber)',
      fontSize: '0.88em',
      background: 'var(--tint)',
      padding: '2px 4px',
    },
    '& pre': {
      overflow: 'auto',
      background: 'var(--rail)',
      padding: 16,
    },
    '& blockquote': {
      borderLeft: '3px solid var(--ink)',
      marginLeft: 0,
      paddingLeft: 18,
      color: 'var(--muted)',
    },
    '& table': {
      borderCollapse: 'collapse',
      display: 'block',
      overflowX: 'auto',
      fontSize: 14,
    },
    '& th,& td': {
      border: '1px solid var(--edge)',
      padding: '8px 14px',
      textAlign: 'left',
    },
    '& th': { background: 'var(--tint)', color: 'var(--ink)' },
  },
  draft: {
    padding: '0 18px 18px',
    display: 'grid',
    gap: 12,
    minWidth: 0,
    gridTemplateColumns: 'minmax(0,1fr)',
  },
  panel: {
    border: 0,
    background: 'var(--paper)',
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(2),
    padding: theme.spacing(2),
    borderRadius: 2,
    minWidth: 0,
  },
  historyRow: {
    display: 'grid',
    gridTemplateColumns: '12ch minmax(0, 18ch) minmax(0, 1fr) auto',
    alignItems: 'baseline',
    gap: theme.spacing(1.5),
    '& time': { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
    [theme.breakpoints.down('xs')]: {
      gridTemplateColumns: 'auto minmax(0, 1fr)',
      '& > :nth-child(3)': { gridColumn: '1 / -1' },
      '& > :last-child': { gridColumn: '1 / -1' },
    },
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: theme.spacing(1.5),
  },
  button: {
    borderRadius: 2,
    fontWeight: 600,
    textTransform: 'none',
    boxShadow: 'none',
  },
  list: {
    listStyle: 'none',
    padding: 0,
    margin: 0,
    '& > li': {
      borderTop: `1px solid ${theme.palette.divider}`,
      padding: theme.spacing(1, 0),
      overflowWrap: 'anywhere',
    },
  },
  code: { fontFamily: mono },
  editor: {
    minHeight: 240,
    fontFamily: mono,
    alignItems: 'flex-start',
    '& textarea': {
      minHeight: 360,
      lineHeight: 1.65,
      fontSize: 14,
      resize: 'vertical',
    },
  },
  diff: {
    margin: 0,
    padding: theme.spacing(1.5),
    maxHeight: 420,
    overflow: 'auto',
    border: `1px solid ${theme.palette.divider}`,
    background: 'var(--rail)',
    fontFamily: mono,
    fontSize: 13,
    textAlign: 'left',
  },
  added: {
    color: theme.palette.type === 'dark' ? '#81c995' : '#1b7f3b',
  },
  removed: {
    color: theme.palette.type === 'dark' ? '#f28b82' : '#b3261e',
  },
  dialog: { display: 'flex', flexDirection: 'column', gap: theme.spacing(2) },
}));

export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  const classes = useStyles();
  return (
    <Paper
      variant="outlined"
      component="section"
      aria-labelledby={id}
      className={classes.panel}
    >
      <Typography id={id} component="h2" variant="subtitle1">
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

export function SpecsError({ error }: { error: Error }) {
  const title =
    error instanceof SpecsApiError
      ? {
          401: 'Sign in to access these specifications',
          403: 'Access to these specifications was denied',
          404: 'Specification source or document not found',
          409: 'The specification changed in Git',
        }[error.status]
      : undefined;
  return (
    <div role="alert">
      {title && (
        <Typography color="error" variant="subtitle2">
          {title}
        </Typography>
      )}
      <Typography color="error" variant="body2">
        {error.message}
      </Typography>
    </div>
  );
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

type ReadResult<T> = { value?: T; error?: Error };

export function useRead<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{
    load: typeof load;
    result: ReadResult<T>;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const update = (next: ReadResult<T>) => {
      if (!controller.signal.aborted) {
        setResult({ load, result: next });
      }
    };
    load(controller.signal).then(
      value => update({ value }),
      error => update({ error: asError(error) }),
    );
    return () => controller.abort();
  }, [load]);
  return result?.load === load ? result.result : {};
}

/** Reusing the exact payload after a failed response preserves its request ID. */
export function useRequestId() {
  const ids = useRef(new Map<string, string>());
  return (payload: object) => {
    const key = JSON.stringify(payload);
    const existing = ids.current.get(key);
    if (existing) return existing;
    const id = globalThis.crypto.randomUUID();
    ids.current.set(key, id);
    return id;
  };
}

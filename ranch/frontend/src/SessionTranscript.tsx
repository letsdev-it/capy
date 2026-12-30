import { useState } from 'react';
import type { ReactNode } from 'react';
import { MarkdownContent } from '@backstage/core-components';
import { Button } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import { StatusLabel } from '@letsdev-it/capy-react';
import { formatTimestamp, formatWhen } from './format';
import type { HistoryEntry, SessionHistory, ToolPart } from './sessionTypes';
import { MONO, toneColor } from '@letsdev-it/capy-react';

const useStyles = makeStyles(theme => ({
  // Time in a fixed gutter, so the text and the tool calls share one edge.
  row: {
    display: 'grid',
    gridTemplateColumns: '92px minmax(0, 1fr)',
    columnGap: theme.spacing(1.5),
    [theme.breakpoints.down('xs')]: { gridTemplateColumns: 'minmax(0, 1fr)' },
  },
  time: {
    paddingTop: 5,
    fontSize: 12,
    lineHeight: '18px',
    textAlign: 'right',
    color: theme.palette.text.secondary,
    fontVariantNumeric: 'tabular-nums',
    [theme.breakpoints.down('xs')]: { textAlign: 'left' },
  },
  message: {
    borderLeft: `2px solid ${theme.palette.primary.main}`,
    padding: theme.spacing(0.5, 0, 0.5, 1.5),
    margin: theme.spacing(0.5, 0, 1.5),
  },
  messageText: {
    fontSize: 13,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  clamped: { maxHeight: 118, overflow: 'hidden' },
  more: { marginLeft: -5 },
  text: {
    padding: theme.spacing(0.5, 0, 1),
    fontSize: 14,
    lineHeight: 1.55,
    overflowWrap: 'anywhere',
    '& p:first-child': { marginTop: 0 },
    '& p:last-child': { marginBottom: 0 },
  },
  note: {
    padding: '5px 0',
    fontSize: 12,
    lineHeight: '18px',
    color: theme.palette.text.secondary,
    overflowWrap: 'anywhere',
  },
  step: {
    borderBottom: `1px solid ${theme.palette.divider}`,
    '& summary': {
      display: 'flex',
      alignItems: 'baseline',
      gap: theme.spacing(1),
      padding: '4px 6px',
      cursor: 'pointer',
      fontSize: 12,
      lineHeight: '20px',
      listStyle: 'none',
      '&::-webkit-details-marker': { display: 'none' },
      '&:hover': { background: theme.palette.action.hover },
    },
    '&[open] summary': { background: theme.palette.action.hover },
  },
  waiting: { boxShadow: `inset 3px 0 ${toneColor(theme, 'warning')}` },
  name: { flex: '0 0 72px', fontWeight: 600, overflowWrap: 'anywhere' },
  input: {
    flex: 1,
    minWidth: 0,
    fontFamily: MONO,
    color: theme.palette.text.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  details: { padding: theme.spacing(0.5, 0.75, 1.5) },
  label: {
    marginTop: theme.spacing(1),
    fontSize: 12,
    color: theme.palette.text.secondary,
  },
  pre: {
    margin: theme.spacing(0.25, 0, 0),
    padding: theme.spacing(1),
    maxHeight: 320,
    overflow: 'auto',
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    background: theme.palette.background.default,
  },
  error: { color: toneColor(theme, 'danger') },
}));

/** The most telling input of a tool call: a path or command rather than file content. */
const SUMMARY_KEYS = [
  'command',
  'path',
  'filePath',
  'file',
  'pattern',
  'url',
  'query',
];

/** Paths inside the Capy's own work directory read better from its root. */
function shortPath(value: string, capyId: string) {
  const [, inside] = value.split(`/${capyId}`);
  return value.startsWith('/') && inside !== undefined
    ? inside.replace(/^\//, '') || '.'
    : value;
}

function inputSummary(input: unknown, capyId: string) {
  if (!input || typeof input !== 'object') return '';
  const record = input as Record<string, unknown>;
  const key = SUMMARY_KEYS.find(k => typeof record[k] === 'string');
  if (key === 'command') return record[key] as string;
  if (Array.isArray(record.questions))
    return record.questions.map(q => q?.question ?? '').join(' ');
  const value = key
    ? record[key]
    : Object.values(record).find(v => typeof v === 'string');
  return typeof value === 'string' ? shortPath(value, capyId) : '';
}

function Block({ label, text }: { label: string; text: string }) {
  const c = useStyles();
  return (
    <>
      <div className={c.label}>{label}</div>
      <pre className={c.pre}>{text}</pre>
    </>
  );
}

/** One line per step; its input and output open below it. */
function Step({
  name,
  summary,
  status,
  waiting,
  children,
}: {
  name: string;
  summary?: string;
  status?: ReactNode;
  waiting?: boolean;
  children: ReactNode;
}) {
  const c = useStyles();
  return (
    <details className={`${c.step} ${waiting ? c.waiting : ''}`}>
      <summary>
        <span className={c.name}>{name}</span>
        <span className={c.input}>{summary}</span>
        {status}
      </summary>
      <div className={c.details}>{children}</div>
    </details>
  );
}

function Tool({
  part,
  waiting,
  capyId,
}: {
  part: ToolPart;
  waiting: boolean;
  capyId: string;
}) {
  const c = useStyles();
  let status: ReactNode;
  if (waiting) status = <StatusLabel status="needs_answer" />;
  // Completed is the norm; only the exceptions need a mark.
  else if (part.status !== 'completed')
    status = <StatusLabel status={part.status} />;
  const input =
    part.input && typeof part.input === 'object'
      ? Object.entries(part.input as Record<string, unknown>)
      : [];
  return (
    <Step
      name={part.name}
      summary={inputSummary(part.input, capyId)}
      status={status}
      waiting={waiting}
    >
      {input.map(([key, value]) => (
        <Block
          key={key}
          label={key}
          text={
            typeof value === 'string' ? value : JSON.stringify(value, null, 2)
          }
        />
      ))}
      {part.output && <Block label="output" text={part.output} />}
      {part.error && <div className={c.error}>{part.error}</div>}
    </Step>
  );
}

/** Prompts carry long standing instructions, so they start folded. */
function Message({ text }: { text: string }) {
  const c = useStyles();
  const long = text.length > 500 || text.split('\n').length > 6;
  const [open, setOpen] = useState(false);
  return (
    <div className={c.message}>
      <div className={`${c.messageText} ${long && !open ? c.clamped : ''}`}>
        {text}
      </div>
      {long && (
        <Button
          size="small"
          color="primary"
          className={c.more}
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
        >
          {open ? 'Show less' : 'Show all'}
        </Button>
      )}
    </div>
  );
}

function Entry({
  entry,
  waitingTool,
  capyId,
}: {
  entry: HistoryEntry;
  waitingTool?: string;
  capyId: string;
}) {
  const c = useStyles();
  switch (entry.kind) {
    case 'user':
      return <Message text={entry.text} />;
    case 'assistant':
      return (
        <>
          {entry.parts.map((part, i) => {
            if (part.type === 'text')
              return (
                <div key={i} className={c.text}>
                  <MarkdownContent content={part.text} dialect="gfm" />
                </div>
              );
            if (part.type === 'reasoning')
              return (
                <Step key={i} name="thinking" summary={part.text}>
                  <pre className={c.pre}>{part.text}</pre>
                </Step>
              );
            return (
              <Tool
                key={i}
                part={part}
                waiting={part.id === waitingTool}
                capyId={capyId}
              />
            );
          })}
        </>
      );
    case 'shell':
      return (
        <Step
          name="$"
          summary={entry.command}
          status={
            entry.exit ? (
              <StatusLabel status="failed" label={`Exit ${entry.exit}`} />
            ) : undefined
          }
        >
          <Block label="command" text={entry.command} />
          {entry.output && <Block label="output" text={entry.output} />}
        </Step>
      );
    default:
      return <div className={c.note}>{entry.text}</div>;
  }
}

/** Session history as a log: the time of each step on the left, once a minute. */
export function SessionTranscript({
  history,
  waitingTool,
}: {
  history: SessionHistory;
  waitingTool?: string;
}) {
  const c = useStyles();
  let previous = '';
  return (
    <>
      {history.entries.map(entry => {
        const when = formatWhen(entry.at);
        const time = when === previous ? '' : when;
        previous = when;
        return (
          <div key={entry.id} className={c.row}>
            <time
              className={c.time}
              dateTime={entry.at}
              title={formatTimestamp(entry.at)}
            >
              {time}
            </time>
            <div>
              <Entry
                entry={entry}
                waitingTool={waitingTool}
                capyId={history.capy}
              />
            </div>
          </div>
        );
      })}
    </>
  );
}

import type { ReactNode } from 'react';
import { makeStyles, useTheme } from '@material-ui/core/styles';
import type { BoardEvent } from './boardTypes';
import { statusTone } from '@letsdev-it/capy-react';
import { formatTimestamp, formatWhen } from './format';
import { humanize } from '@letsdev-it/capy-react';
import { toneColor } from '@letsdev-it/capy-react';
import { stepTitle } from './workflow';

const useStyles = makeStyles(theme => ({
  list: { listStyle: 'none', margin: 0, padding: 0, fontSize: 13 },
  row: {
    display: 'grid',
    gridTemplateColumns: 'minmax(44px, max-content) 7px minmax(0, 1fr)',
    columnGap: theme.spacing(1.5),
    padding: theme.spacing(0.5, 0),
    lineHeight: '18px',
    overflowWrap: 'anywhere',
  },
  // Steps of the item itself stand out; what its Capies did in between recedes.
  minor: { color: theme.palette.text.secondary },
  time: {
    color: theme.palette.text.secondary,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
  },
  mark: { width: 7, height: 7, marginTop: 6 },
}));

const text = (value: unknown) =>
  typeof value === 'string' ? value : undefined;
const state = (value: string | null) =>
  value ? humanize(value).toLowerCase() : '—';

/** What a step came to, by the state it moved to. */
const STEP_MOVES: Record<string, string> = {
  ready: 'waits for resources',
  active: 'handed to a Capy',
  settling: 'finished, waiting for its result',
  waiting_for_human: 'needs a decision',
  completed: 'completed',
  canceled: 'canceled',
};

function describeStep({ kind, data, to }: BoardEvent) {
  const title = stepTitle(
    text(data?.step) ?? 'step',
    Number(data?.iteration) || undefined,
  );
  if (kind === 'step.opened') return `${title} opened`;
  const move = (to && STEP_MOVES[to]) || state(to);
  const problem = to === 'waiting_for_human' && text(data?.problem);
  return `${title} ${move}${problem ? `: ${state(problem)}` : ''}`;
}

function describe(event: BoardEvent): ReactNode {
  const { data, from, to } = event;
  switch (event.kind) {
    case 'task.status_changed':
    case 'goal.status_changed':
      return (
        <>
          {from && from !== to && `${humanize(from)} → `}
          <b>{humanize(to ?? '—')}</b>
        </>
      );
    case 'capy.status_changed':
      return `${text(data?.name) ?? 'Capy'}: ${state(from)} → ${state(to)}`;
    case 'assignment.created':
      return `Assigned a ${text(data?.role) ?? 'Capy'}${
        text(data?.herd) ? ` from ${data?.herd}` : ''
      }`;
    case 'assignment.ended':
      return 'Assignment ended';
    case 'step.opened':
    case 'step.changed':
    case 'step.ended':
      return describeStep(event);
    case 'human.decided':
      return <b>Human decided: {state(text(data?.decision) ?? null)}</b>;
    default:
      return `${humanize(event.kind.replace(/\./g, ' '))}${
        from || to ? `: ${state(from)} → ${state(to)}` : ''
      }`;
  }
}

/** Journal of a task or a goal, newest first. */
export function Activity({ events }: { events: BoardEvent[] }) {
  const c = useStyles();
  const theme = useTheme();
  let previous = '';
  return (
    <ol className={c.list}>
      {[...events].reverse().map(event => {
        const note = text(event.data?.reason) ?? text(event.data?.comment);
        const when = formatWhen(event.createdAt);
        const time = when === previous ? '' : when;
        previous = when;
        const major = /^(task|goal|step|human)\./.test(event.kind);
        return (
          <li key={event.id} className={`${c.row} ${major ? '' : c.minor}`}>
            <time
              className={c.time}
              dateTime={event.createdAt}
              title={formatTimestamp(event.createdAt)}
            >
              {time}
            </time>
            <span
              className={c.mark}
              style={{
                background: major
                  ? toneColor(theme, statusTone(event.to ?? ''))
                  : theme.palette.divider,
              }}
              aria-hidden
            />
            <span>
              {describe(event)}
              {note && ` · ${note.replace(/_/g, ' ')}`}
              {event.actor.kind === 'human' &&
                ` · by ${event.actor.id ?? 'a human'}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

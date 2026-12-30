import { Fragment, useState } from 'react';
import { Button } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import ExpandLess from '@material-ui/icons/ExpandLess';
import ExpandMore from '@material-ui/icons/ExpandMore';
import { capyDisplayName, formatCost } from './format';
import { timeBetween } from './Replay';
import { MONO } from '@letsdev-it/capy-react';
import type { TaskWorkflow } from './workflowTypes';

const useStyles = makeStyles(theme => ({
  toggle: { marginTop: theme.spacing(1) },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: 13,
    '& th, & td': {
      padding: theme.spacing(0.75, 1),
      textAlign: 'left',
      borderBottom: `1px solid ${theme.palette.divider}`,
    },
    '& th': { fontWeight: 400, color: theme.palette.text.secondary },
  },
  number: { width: 32, color: theme.palette.text.secondary },
  time: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
  muted: { color: theme.palette.text.secondary },
  shown: { background: theme.palette.action.selected },
  given: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    gap: theme.spacing(0.5, 2),
    margin: 0,
    '& dt': { fontFamily: MONO, fontSize: 12 },
    '& dd': {
      margin: 0,
      maxHeight: 160,
      overflowY: 'auto',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
    },
    '& ol': { margin: 0, paddingLeft: theme.spacing(2.5) },
  },
  link: {
    padding: 0,
    border: 0,
    background: 'none',
    font: 'inherit',
    color: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    '&:hover': { textDecoration: 'underline' },
  },
}));

/** With the day when the run did not end on the day it began. */
function timeOf(at: string, sameDay: boolean) {
  const date = new Date(at);
  return sameDay ? date.toLocaleTimeString() : date.toLocaleString();
}

type Move = TaskWorkflow['moves'][number];

const show = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value);

/** What a block gave when it was done, by the names later blocks use. */
function Given({ variables }: { variables: Record<string, unknown> }) {
  const c = useStyles();
  return (
    <dl className={c.given}>
      {Object.entries(variables).map(([name, value]) => (
        <Fragment key={name}>
          <dt>{name}</dt>
          <dd>
            {Array.isArray(value) && value.length > 0 ? (
              <ol>
                {value.map((item, i) => (
                  <li key={i}>{show(item)}</li>
                ))}
              </ol>
            ) : (
              show(value)
            )}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** The comparisons of a condition with the values it saw, and its way. */
function Choice({ way, checks }: NonNullable<Move['choice']>) {
  const c = useStyles();
  return (
    <div className={c.muted}>
      {checks.map(({ text, holds, values }, i) => (
        <div key={i}>
          {holds ? '✓' : '✗'} {text}
          {values.map(({ name, value }) => (
            <Fragment key={name}>
              {' · '}
              {/* One value needs no name, as the comparison begins with it. */}
              {values.length > 1 && `${name} `}
              was {value === null ? 'empty' : show(value)}
            </Fragment>
          ))}
        </div>
      ))}
      <div>→ {way}</div>
    </div>
  );
}

type Usage = NonNullable<TaskWorkflow['steps'][number]['usage']>;

/** The price, or the tokens when no price is known. */
const costOf = ({ costUsd, tokens }: Usage) =>
  costUsd === null
    ? `${tokens.toLocaleString('en')} tokens`
    : formatCost(costUsd);

/** All steps together, in words; undefined when nothing was reported. */
function totalOf(steps: TaskWorkflow['steps']): string | undefined {
  const known = steps.flatMap(s => s.usage ?? []);
  if (!known.length) return undefined;
  const priced = known.flatMap(u => u.costUsd ?? []);
  const total = costOf({
    costUsd: priced.length ? priced.reduce((a, b) => a + b, 0) : null,
    tokens: known.reduce((sum, u) => sum + u.tokens, 0),
  });
  // Some of the work has no price, so the sum is not all of it.
  return priced.length && priced.length < known.length
    ? `at least ${total}`
    : total;
}

/** The moves of a run as a list; picking one shows it on the drawing. */
export function Moves({
  moves,
  steps,
  nameOf,
  frame,
  setFrame,
  running,
}: {
  moves: TaskWorkflow['moves'];
  steps: TaskWorkflow['steps'];
  nameOf: (block: string) => string;
  frame: number | null;
  setFrame: (frame: number) => void;
  /** The run is still at its last move. */
  running: boolean;
}) {
  const c = useStyles();
  const [open, setOpen] = useState(false);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const fold = (id: string) =>
    setUnfolded(old => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  /** The time from one moment to the first later one that has come. */
  const span = (from: string, ...ends: (string | null | undefined)[]) => {
    const to = ends.find(Boolean);
    if (to) return timeBetween(from, to);
    return running
      ? `${timeBetween(from, new Date().toISOString())} so far`
      : '';
  };
  const days = moves.map(m => new Date(m.at).toDateString());
  const sameDay = days.every(day => day === days[0]);
  const total = totalOf(steps);
  return (
    <>
      <Button
        className={c.toggle}
        size="small"
        aria-expanded={open}
        startIcon={open ? <ExpandLess /> : <ExpandMore />}
        onClick={() => setOpen(!open)}
      >
        Steps ({moves.length}){total && ` · ${total}`}
      </Button>
      {open && (
        <table className={c.table}>
          <thead>
            <tr>
              <th className={c.number}>#</th>
              <th>Step</th>
              <th>Capy</th>
              <th>Started (since the start)</th>
              <th>Waited</th>
              <th>Took</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {moves.map(({ block, at, stepId, workedFrom, choice }, i) => {
              const step = steps.find(
                s => s.id === stepId && s.worker === block,
              );
              const capy = step?.capy;
              const shown = !!step && unfolded.has(step.id);
              // Undefined at the end of a run and while it is still here.
              const end = moves[i + 1]?.at;
              return (
                <Fragment key={i}>
                  <tr
                    className={i === frame ? c.shown : undefined}
                    aria-current={i === frame ? 'true' : undefined}
                  >
                    <td className={c.number}>{i + 1}</td>
                    <td>
                      <button
                        type="button"
                        className={c.link}
                        title="Show on the drawing"
                        onClick={() => setFrame(i)}
                      >
                        {nameOf(block)}
                      </button>
                      {step?.variables && (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className={`${c.link} ${c.muted}`}
                            aria-expanded={shown}
                            onClick={() => fold(step.id)}
                          >
                            {shown ? 'Hide variables' : 'Variables'}
                          </button>
                        </>
                      )}
                    </td>
                    <td>{capy ? capyDisplayName(capy.name) : ''}</td>
                    <td className={c.time}>
                      {timeOf(at, sameDay)}
                      {i > 0 && (
                        <span className={c.muted}>
                          {' '}
                          (+{timeBetween(moves[0].at, at)})
                        </span>
                      )}
                    </td>
                    <td className={c.time}>
                      {workedFrom !== undefined && span(at, workedFrom, end)}
                    </td>
                    <td className={c.time}>
                      {workedFrom !== null && span(workedFrom ?? at, end)}
                    </td>
                    <td className={c.time}>
                      {step?.usage && (
                        <span
                          title={`${step.usage.tokens.toLocaleString(
                            'en',
                          )} tokens without the cache`}
                        >
                          {costOf(step.usage)}
                        </span>
                      )}
                      {/* A Capy worked, but what it used is not known. */}
                      {capy && !step?.usage && end && (
                        <span className={c.muted}>no data</span>
                      )}
                    </td>
                  </tr>
                  {choice && (
                    <tr>
                      <td />
                      <td colSpan={6}>
                        <Choice {...choice} />
                      </td>
                    </tr>
                  )}
                  {shown && step.variables && (
                    <tr>
                      <td />
                      <td colSpan={6}>
                        <Given variables={step.variables} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

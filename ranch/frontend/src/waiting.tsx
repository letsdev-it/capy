import { MenuItem, TextField } from '@material-ui/core';
import { useSearchParams } from 'react-router-dom';
import type { BoardData, BoardTask, StatusReason } from './boardTypes';
import { StatusLabel } from '@letsdev-it/capy-react';
import { humanize } from '@letsdev-it/capy-react';
import { RoleTag, Tag } from './RoleTag';

/** The two labels of a task that waits: what kind of wait, and on whom. */

export const TYPES: Record<StatusReason, string> = {
  question: 'Question',
  permission: 'Permission',
  decision: 'Decision',
  error: 'Failure',
  loop: 'Loop',
  block: 'Missing block',
  pr_review: 'PR review',
  merge: 'Merge',
  capy: 'Free Capy',
  result: 'Result',
  quota: 'Model quota',
  retry: 'Provider retry',
  host_offline: 'Host offline',
  dependency: 'Dependency',
  repository: 'Repository',
  signal: 'Signal',
  superseded: 'Replaced',
};

const NAMES: Record<string, string> = {
  'human:operator': 'Operator',
  'human:maintainer': 'Maintainer',
  'provider:git': 'Git provider',
  'role:developer': 'DEV',
  'role:reviewer': 'REV',
  'role:arbiter': 'ARB',
};

const isWaiting = (task: BoardTask) =>
  task.status === 'waiting' || task.status === 'needs_human';

/** `role:developer` → `DEV`; a task or a goal by its title. */
function nameOf(on: string, data: BoardData) {
  if (NAMES[on]) return NAMES[on];
  const at = on.indexOf(':');
  const [kind, name] = [on.slice(0, at), on.slice(at + 1)];
  if (kind === 'task' || kind === 'goal') {
    const items = kind === 'task' ? data.tasks : data.goals;
    return items.find(x => x.id === name)?.title ?? name;
  }
  return name;
}

export function WaitingLabels({
  task,
  data,
}: {
  task: BoardTask;
  data: BoardData;
}) {
  const { statusReason: type, waitingOn: on } = task;
  if (!isWaiting(task) || !type) return null;
  return (
    <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      <StatusLabel
        status={type === 'error' ? 'error' : task.status}
        label={TYPES[type] ?? humanize(type)}
      />
      {on?.startsWith('role:') && <RoleTag value={on.slice(5)} />}
      {on && !on.startsWith('role:') && <Tag>{nameOf(on, data)}</Tag>}
    </span>
  );
}

function Filter({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [value: string, name: string][];
  onChange: (value: string) => void;
}) {
  return (
    <TextField
      select
      size="small"
      variant="outlined"
      label={label}
      value={value}
      onChange={e => onChange(e.target.value)}
      style={{ minWidth: 150 }}
      InputLabelProps={{ shrink: true }}
      SelectProps={{
        displayEmpty: true,
        SelectDisplayProps: { 'aria-label': label } as object,
      }}
    >
      <MenuItem value="">Any</MenuItem>
      {options.map(([id, name]) => (
        <MenuItem key={id} value={id}>
          {name}
        </MenuItem>
      ))}
    </TextField>
  );
}

/** Filters by both labels, kept in the URL so that a view can be shared. */
export function useWaitingFilter() {
  const [params, setParams] = useSearchParams();
  const type = params.get('waiting') ?? '';
  const on = params.get('on') ?? '';
  const set = (key: string) => (value: string) =>
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  const matches = (task: BoardTask) =>
    (!type && !on) ||
    (isWaiting(task) &&
      (!type || task.statusReason === type) &&
      (!on || task.waitingOn === on));
  const controls = (data: BoardData) => {
    const waiting = data.tasks.filter(isWaiting);
    // The picked value stays on the list after its last task has moved on.
    const known = (values: (string | null | undefined)[], picked: string) =>
      [...new Set([...values, picked])].filter((v): v is string => !!v);
    const types = known(
      waiting.map(t => t.statusReason),
      type,
    );
    const ons = known(
      waiting.map(t => t.waitingOn),
      on,
    );
    if (!types.length && !ons.length) return null;
    const byName = (a: [string, string], b: [string, string]) =>
      a[1].localeCompare(b[1]);
    return (
      <>
        <Filter
          label="Waiting type"
          value={type}
          onChange={set('waiting')}
          options={types
            .map((t): [string, string] => [
              t,
              TYPES[t as StatusReason] ?? humanize(t),
            ])
            .sort(byName)}
        />
        <Filter
          label="Waiting for"
          value={on}
          onChange={set('on')}
          options={ons
            .map((o): [string, string] => [o, nameOf(o, data)])
            .sort(byName)}
        />
      </>
    );
  };
  return { controls, matches };
}

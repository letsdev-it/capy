import { TaskLink } from './TaskLink';
import { useState } from 'react';
import { Link } from '@backstage/core-components';
import {
  FormControlLabel,
  IconButton,
  Switch,
  TextField,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import ChevronRight from '@material-ui/icons/ChevronRight';
import ExpandMore from '@material-ui/icons/ExpandMore';
import Search from '@material-ui/icons/Search';
import Alert from '@material-ui/lab/Alert';
import { CapyAvatar } from './CapyAvatar';
import { CapySessionDrawer } from './CapySessionDrawer';
import { StatusLabel } from '@letsdev-it/capy-react';
import { Empty, Meter, Panel, useCenterStyles } from '@letsdev-it/capy-react';
import { formatAge, formatTimestamp } from './format';
import { humanize } from '@letsdev-it/capy-react';
import type { CapiesData, CapyRow, Herd, HerdsData, Host } from './herdTypes';
import { matchesCapy, useOpenCapy } from './openCapy';
import { RoleTag, Tag } from './RoleTag';
import { useCapyData } from './useCapyData';
import { runtimeState } from './useRuntimeStatus';
import { useSetEnabled } from './useSetEnabled';

const COLUMNS = [
  'Herd',
  'Role',
  'Tool / model',
  'Host',
  'Capies',
  'Concurrency',
  'Status',
  'New assignments',
];

const useStyles = makeStyles(theme => ({
  search: { flex: 1, '& > *': { width: 260, maxWidth: '100%' } },
  herd: {
    '& > td': {
      background: theme.palette.action.hover,
      borderTop: `1px solid ${theme.palette.divider}`,
    },
  },
  inherited: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 4,
    '& > span': { borderStyle: 'dashed', color: theme.palette.primary.main },
  },
  herdName: {
    flexWrap: 'wrap',
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    marginLeft: theme.spacing(-1),
  },
  // Two class names, to win over the padding of the table's cells.
  capy: {
    '&& > td': {
      paddingTop: theme.spacing(0.75),
      paddingBottom: theme.spacing(0.75),
    },
    '&& > td:first-child': { paddingLeft: theme.spacing(5) },
  },
  capyName: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
  },
}));

const catalogPath = (kind: 'agenthost' | 'agentherd', name: string) =>
  `/catalog/default/${kind}/${encodeURIComponent(name)}`;
const isEnded = (capy: CapyRow) =>
  capy.status === 'retired' || !!capy.retiredAt;

function CapyLine({ capy, open }: { capy: CapyRow; open: () => void }) {
  const c = useCenterStyles();
  const classes = useStyles();
  return (
    <tr className={classes.capy}>
      <td>
        <div className={classes.capyName}>
          <CapyAvatar status={capy.status} size={24} />
          <button
            type="button"
            className={c.action}
            title={capy.capyId}
            onClick={open}
          >
            {capy.name}
          </button>
        </div>
      </td>
      <td colSpan={5}>
        {capy.taskId ? (
          <TaskLink id={capy.taskId} title={capy.taskTitle} />
        ) : (
          <span className={c.muted}>No task</span>
        )}
      </td>
      <td>
        <StatusLabel
          status={capy.status}
          detail={capy.waitingFor ?? undefined}
        />
      </td>
      <td className={c.muted} title={formatTimestamp(capy.statusChangedAt)}>
        {formatAge(capy.statusChangedAt)}
      </td>
    </tr>
  );
}

function HerdRows({
  herd,
  host,
  capies,
  forceOpen,
  saving,
  setEnabled,
  openCapy,
}: {
  herd: Herd;
  host?: Host;
  capies: CapyRow[];
  /** Shows every given Capy, because they were searched for. */
  forceOpen: boolean;
  saving: boolean;
  setEnabled: (enabled: boolean) => void;
  openCapy: (id: string) => void;
}) {
  const c = useCenterStyles();
  const classes = useStyles();
  const [folded, setFolded] = useState(false);
  const [showEnded, setShowEnded] = useState(false);
  const ended = capies.filter(isEnded);
  const active = capies.filter(capy => !isEnded(capy));
  const open = forceOpen || !folded;
  const shown = forceOpen || showEnded ? [...active, ...ended] : active;
  return (
    <tbody aria-label={`Herd ${herd.name}`}>
      <tr className={classes.herd}>
        <td>
          <div className={classes.herdName}>
            <IconButton
              size="small"
              aria-label={`Capies of ${herd.name}`}
              aria-expanded={open && capies.length > 0}
              disabled={!capies.length || forceOpen}
              onClick={() => setFolded(value => !value)}
            >
              {open && capies.length > 0 ? (
                <ExpandMore fontSize="small" />
              ) : (
                <ChevronRight fontSize="small" />
              )}
            </IconButton>
            <strong>
              <Link to={catalogPath('agentherd', herd.name)}>{herd.name}</Link>
            </strong>
            {herd.ownTags?.map(tag => (
              <Tag
                key={tag}
                title={
                  herd.inheritedTags?.includes(tag)
                    ? 'Herd and host tag'
                    : 'Herd tag'
                }
              >
                {tag}
              </Tag>
            ))}
          </div>
        </td>
        <td>
          <RoleTag value={herd.role} />
        </td>
        <td>
          {herd.tool && <Tag>{herd.tool}</Tag>}
          {herd.model && (
            <div className={`${c.muted} ${c.mono}`}>{herd.model}</div>
          )}
        </td>
        <td>
          <Link to={catalogPath('agenthost', herd.host)}>{herd.host}</Link>
          <div className={classes.inherited}>
            {herd.inheritedTags
              ?.filter(tag => !herd.ownTags?.includes(tag))
              .map(tag => (
                <Tag key={tag} title={`Inherited from ${herd.host}`}>
                  {tag}
                </Tag>
              ))}
          </div>
          {!!herd.capabilities?.length && (
            <details className={c.muted}>
              <summary style={{ cursor: 'pointer' }}>
                Capabilities ({herd.capabilities.length})
              </summary>
              {herd.capabilities.join(', ')}
            </details>
          )}
        </td>
        <td>
          <Meter used={herd.activeCapies} total={herd.maxCapies} />
        </td>
        <td>
          <Meter used={herd.busyCapies} total={herd.maxConcurrency} />
        </td>
        <td>
          <span
            title={
              herd.withdrawnAt ? formatTimestamp(herd.withdrawnAt) : undefined
            }
          >
            <StatusLabel
              status={runtimeState({ kind: 'AgentHerd', herd, host })}
            />
          </span>
        </td>
        <td className={c.compact}>
          <Switch
            size="small"
            color="primary"
            checked={herd.enabled !== false}
            disabled={saving}
            onChange={(_, checked) => setEnabled(checked)}
            inputProps={{
              'aria-label': `New assignments for herd ${herd.name}`,
            }}
          />
          {herd.runnerEnabled === false && (
            <span className={c.muted}>Disabled by runner</span>
          )}
          {host?.enabled === false && (
            <span className={c.muted}>Host disabled</span>
          )}
        </td>
      </tr>
      {open &&
        shown.map(capy => (
          <CapyLine
            key={capy.capyId}
            capy={capy}
            open={() => openCapy(capy.capyId)}
          />
        ))}
      {open && !forceOpen && ended.length > 0 && (
        <tr className={classes.capy}>
          <td colSpan={COLUMNS.length}>
            <button
              type="button"
              className={c.action}
              aria-expanded={showEnded}
              onClick={() => setShowEnded(value => !value)}
            >
              {showEnded ? 'Hide' : 'Show'} {ended.length} ended
            </button>
          </td>
        </tr>
      )}
    </tbody>
  );
}

/** Herds with their Capies: who works on what, and how much room is left. */
export function Herds() {
  const c = useCenterStyles();
  const classes = useStyles();
  const { value: data, error, reload } = useCapyData<HerdsData>('/herds');
  const { value: capiesData, error: capiesError } =
    useCapyData<CapiesData>('/capies');
  const { saving, error: saveError, setEnabled } = useSetEnabled(reload);
  const [openId, openCapy] = useOpenCapy();
  const [query, setQuery] = useState('');
  const [waitingOnly, setWaitingOnly] = useState(false);

  if (!data) {
    return error ? (
      <Alert severity="warning">
        Could not load the herds ({error.message}).
      </Alert>
    ) : (
      <Typography color="textSecondary">Loading…</Typography>
    );
  }
  const hosts = new Map(data.hosts.map(host => [host.name, host]));
  const all = capiesData?.capies ?? [];
  const filtering = !!query.trim() || waitingOnly;
  const capies = all.filter(
    capy =>
      matchesCapy(capy, query) &&
      (!waitingOnly || humanize(capy.status) === 'Waiting for human'),
  );
  const herds = data.herds
    .map(herd => ({
      herd,
      capies: capies.filter(capy => capy.herd === herd.name),
    }))
    .filter(row => !filtering || row.capies.length > 0)
    .sort(
      (a, b) =>
        a.herd.host.localeCompare(b.herd.host) ||
        a.herd.name.localeCompare(b.herd.name),
    );
  const selected = all.find(capy => capy.capyId === openId);
  return (
    <>
      <div className={c.bar}>
        <div className={classes.search}>
          <TextField
            size="small"
            variant="outlined"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search Capies and tasks"
            inputProps={{ 'aria-label': 'Search Capies and tasks' }}
            InputProps={{
              startAdornment: (
                <Search
                  color="action"
                  fontSize="small"
                  style={{ marginRight: 6 }}
                />
              ),
            }}
          />
        </div>
        <FormControlLabel
          control={
            <Switch
              size="small"
              color="primary"
              checked={waitingOnly}
              onChange={event => setWaitingOnly(event.target.checked)}
            />
          }
          label={<Typography variant="body2">Waiting for human</Typography>}
        />
      </div>
      {[
        saveError,
        error && `Could not refresh the herds (${error.message}).`,
        capiesError && `Could not load the Capies (${capiesError.message}).`,
      ].map(
        message =>
          message && (
            <Alert key={message} severity="error" style={{ marginBottom: 16 }}>
              {message}
            </Alert>
          ),
      )}
      <Panel>
        {!herds.length ? (
          <Empty>
            {data.herds.length
              ? 'No Capies match.'
              : 'No herd has registered yet. Add a host in Settings.'}
          </Empty>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className={c.table}>
              <thead>
                <tr>
                  {COLUMNS.map(column => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              {herds.map(row => (
                <HerdRows
                  key={row.herd.name}
                  herd={row.herd}
                  host={hosts.get(row.herd.host)}
                  capies={row.capies}
                  forceOpen={filtering}
                  saving={saving}
                  setEnabled={enabled =>
                    setEnabled('herds', row.herd.name, enabled)
                  }
                  openCapy={openCapy}
                />
              ))}
            </table>
          </div>
        )}
      </Panel>
      <CapySessionDrawer
        key={selected?.capyId}
        capy={selected && { ...selected, taskId: selected.taskId ?? undefined }}
        onClose={() => openCapy(undefined)}
      />
    </>
  );
}

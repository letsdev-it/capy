import { TaskLink } from './TaskLink';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Box, Button, TextField, Typography } from '@material-ui/core';
import Alert from '@material-ui/lab/Alert';
import Search from '@material-ui/icons/Search';
import { RoleTag } from './RoleTag';
import { CapyAvatar } from './CapyAvatar';
import { CapySessionDrawer } from './CapySessionDrawer';
import { StatusLabel } from '@letsdev-it/capy-react';
import { formatTimestamp, formatWhen } from './format';
import {
  Empty,
  Panel,
  TableView,
  useCenterStyles,
} from '@letsdev-it/capy-react';
import type { CapiesData } from './herdTypes';
import { matchesCapy, useOpenCapy } from './openCapy';
import { useCapyData } from './useCapyData';

/** Capies of one host or herd with a current or recently ended assignment. */
export function Capies({
  scope,
}: {
  scope: { field: 'host' | 'herd'; name: string };
}) {
  const c = useCenterStyles();
  const { value: data, error } = useCapyData<CapiesData>('/capies');
  const [query, setQuery] = useState('');
  const [openId, select] = useOpenCapy();
  const rows = useMemo(
    () =>
      (data?.capies ?? []).filter(
        row => row[scope.field].toLowerCase() === scope.name.toLowerCase(),
      ),
    [data, scope],
  );
  const capy = rows.find(row => row.capyId === openId);
  const capies = useMemo(
    () => rows.filter(row => matchesCapy(row, query)),
    [rows, query],
  );
  if (!data) {
    return error ? (
      <Alert severity="warning">
        Could not load the Capies ({error.message}).
      </Alert>
    ) : (
      <Typography color="textSecondary">Loading…</Typography>
    );
  }
  return (
    <>
      <Box className={c.bar}>
        <Typography
          component="h2"
          variant="subtitle1"
          style={{ fontWeight: 600 }}
        >
          Capies of {scope.name}
        </Typography>
        <TextField
          size="small"
          variant="outlined"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="Search Capies"
          inputProps={{ 'aria-label': 'Search Capies' }}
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
      </Box>
      {!capies.length ? (
        <Panel>
          <Empty>
            {rows.length
              ? 'No Capies match this search.'
              : 'This entity has no Capies right now.'}
          </Empty>
        </Panel>
      ) : (
        <Panel>
          <TableView
            columns={[
              'Agent',
              'Role',
              'Host',
              'Herd',
              'Status',
              'Status changed',
              'Task',
              'Session',
            ]}
          >
            {capies.map(row => (
              <tr key={row.capyId}>
                <td>
                  <div className={c.row}>
                    <CapyAvatar status={row.status} size={28} />
                    <strong title={row.capyId}>
                      <button
                        type="button"
                        className={c.action}
                        onClick={() => select(row.capyId)}
                      >
                        {row.name}
                      </button>
                    </strong>
                  </div>
                </td>
                <td>
                  <RoleTag value={row.role} />
                </td>
                <td>
                  <Link
                    to={`/catalog/default/agenthost/${encodeURIComponent(
                      row.host,
                    )}/capies`}
                  >
                    {row.host}
                  </Link>
                </td>
                <td>
                  <Link
                    to={`/catalog/default/agentherd/${encodeURIComponent(
                      row.herd,
                    )}/capies`}
                  >
                    {row.herd}
                  </Link>
                </td>
                <td>
                  <StatusLabel status={row.status} />
                  {row.waitingFor && (
                    <div className={c.muted}>{row.waitingFor}</div>
                  )}
                </td>
                <td
                  className={c.compact}
                  title={formatTimestamp(row.statusChangedAt)}
                >
                  {formatWhen(row.statusChangedAt)}
                </td>
                <td>
                  {row.taskId ? (
                    <TaskLink id={row.taskId} title={row.taskTitle} />
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  <Button
                    color="primary"
                    size="small"
                    onClick={() => select(row.capyId)}
                  >
                    Open
                  </Button>
                </td>
              </tr>
            ))}
          </TableView>
        </Panel>
      )}
      <CapySessionDrawer
        key={capy?.capyId}
        capy={capy ? { ...capy, taskId: capy.taskId ?? undefined } : undefined}
        onClose={() => select(undefined)}
      />
    </>
  );
}

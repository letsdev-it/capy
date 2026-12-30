import { TaskLink } from './TaskLink';
import { runtimeState } from './useRuntimeStatus';
import { Button, Typography } from '@material-ui/core';
import Alert from '@material-ui/lab/Alert';
import { useSearchParams } from 'react-router-dom';
import { StatusLabel } from '@letsdev-it/capy-react';
import { formatTimestamp, formatWhen } from './format';
import {
  Empty,
  Meter,
  Panel,
  TableView,
  useCenterStyles,
} from '@letsdev-it/capy-react';
import { useCapyData } from './useCapyData';
import type { OverviewData } from './herdTypes';

export function Overview() {
  const c = useCenterStyles();
  const [, navigate] = useSearchParams();
  const go = (tab: string) =>
    navigate(tab === 'hosts' ? { tab: 'settings', section: 'hosts' } : { tab });
  const { value: data, error } = useCapyData<OverviewData>('/overview');
  if (!data)
    return error ? (
      <Alert severity="warning">
        Could not load the overview ({error.message}).
      </Alert>
    ) : (
      <Typography color="textSecondary">Loading…</Typography>
    );
  const { activity: tasks, capacity } = data;
  const attention = tasks.filter(t => t.status === 'needs_human');
  const queue = tasks.filter(t => ['ready', 'planned'].includes(t.status));
  const hosts = new Map(capacity.hosts.map(h => [h.name, h]));
  const herds = capacity.herds.map(herd => ({
    ...herd,
    status: runtimeState({
      kind: 'AgentHerd',
      herd,
      host: hosts.get(herd.host),
    }),
  }));
  const open = tasks.filter(
    t => !['done', 'failed', 'canceled'].includes(t.status),
  );
  const stats = [
    {
      title: 'Running tasks',
      value: tasks.filter(t => t.status === 'in_progress').length,
      detail: `${open.length} open tasks`,
      tab: 'tasks',
    },
    {
      title: 'Task queue',
      value: queue.length,
      detail: `${data.tasks.ready} ready · ${data.tasks.planned} planned`,
      tab: 'queue',
    },
    {
      title: 'Online hosts',
      value: `${data.hosts.online} / ${data.hosts.total}`,
      detail: `${herds.filter(h => h.status === 'online').length} of ${
        herds.length
      } herds online`,
      tab: 'hosts',
    },
    {
      title: 'Needs input',
      value: attention.length,
      detail: 'Open tasks →',
      tab: 'tasks',
    },
  ];
  const rows = (items: typeof tasks, queued = false) =>
    items.length ? (
      <TableView
        columns={['Task', 'Status', queued ? 'Repository' : 'Last activity']}
      >
        {items.slice(0, 6).map(t => (
          <tr key={t.id}>
            <td>
              <TaskLink id={t.id} title={t.title} />
            </td>
            <td>
              <StatusLabel status={t.status} />
            </td>
            {queued ? (
              <td>{t.repo}</td>
            ) : (
              <td className={c.compact} title={formatTimestamp(t.updatedAt)}>
                {formatWhen(t.updatedAt)}
              </td>
            )}
          </tr>
        ))}
      </TableView>
    ) : (
      <Empty>
        {queued ? 'No tasks in the queue.' : 'No tasks recorded yet.'}
      </Empty>
    );
  const link = (tab: string, label: string) => (
    <Button size="small" color="primary" onClick={() => go(tab)}>
      {label}
    </Button>
  );
  return (
    <>
      <div className={c.stats}>
        {stats.map(s => (
          <button
            key={s.title}
            className={c.stat}
            onClick={() =>
              s.tab === 'queue'
                ? document
                    .getElementById('task-queue')
                    ?.scrollIntoView({ behavior: 'smooth' })
                : go(s.tab)
            }
          >
            <span>{s.title}</span>
            <strong>{s.value}</strong>
            <span className={c.muted}>{s.detail}</span>
          </button>
        ))}
      </div>
      <div className={c.grid}>
        <div>
          <Panel title="Recent tasks" action={link('tasks', 'All tasks →')}>
            {rows(tasks)}
          </Panel>
          <div id="task-queue">
            <Panel title="Task queue" action={link('tasks', 'All tasks →')}>
              {rows(queue, true)}
            </Panel>
          </div>
        </div>
        <div>
          <Panel title="Needs attention" action={link('tasks', 'Tasks →')}>
            {!attention.length && <Empty>No tasks need attention.</Empty>}
            {attention.map(t => (
              <div key={t.id} className={c.item}>
                <div className={c.grow}>
                  <TaskLink id={t.id} title={t.title} />
                </div>
                <StatusLabel status={t.status} />
              </div>
            ))}
          </Panel>
          <Panel title="Capacity" action={link('herds', 'Herds →')}>
            {!herds.length && <Empty>No herds registered.</Empty>}
            {herds.map(h => (
              <div key={h.name} className={c.capacityRow}>
                <div>
                  <strong>{h.name}</strong>
                  <div style={{ marginTop: 4 }}>
                    <StatusLabel status={h.status} />
                  </div>
                </div>
                <Meter
                  label="Assigned"
                  used={h.activeCapies}
                  total={h.maxCapies}
                />
                <Meter
                  label="Busy"
                  used={h.busyCapies}
                  total={h.maxConcurrency}
                />
              </div>
            ))}
          </Panel>
        </div>
      </div>
    </>
  );
}

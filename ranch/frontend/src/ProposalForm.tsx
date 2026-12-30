import { useState } from 'react';
import { Button, MenuItem, TextField } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Alert from '@material-ui/lab/Alert';
import { Errors, usePost } from './boardApi';
import type {
  BoardData,
  BoardTask,
  Proposal,
  ProposedTask,
} from './boardTypes';
import { Section, useDetailsStyles } from './detailsUI';
import { Tag } from './RoleTag';
import { RADIUS } from '@letsdev-it/capy-react';
import { useCapyData } from './useCapyData';
import type { WorkflowView } from './workflowTypes';

const useStyles = makeStyles(theme => ({
  task: {
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: RADIUS,
    padding: theme.spacing(1.5),
    marginTop: theme.spacing(1.5),
  },
  head: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: theme.spacing(1),
  },
  title: { fontSize: 14, fontWeight: 600 },
  tags: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    margin: theme.spacing(0.75, 0),
  },
  fields: {
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1.5),
    marginTop: theme.spacing(1.5),
  },
}));

const FIELD = { variant: 'outlined', size: 'small', fullWidth: true } as const;

const isOver = (task: BoardTask) =>
  ['canceled', 'failed'].includes(task.status);

/** One proposed task: to be read first, and changed when somebody wants to. */
function Proposed({
  value,
  at,
  others,
  board,
  workflows,
  change,
  remove,
}: {
  value: ProposedTask;
  at: number;
  others: ProposedTask[];
  /** Tasks it may wait for. */
  board: BoardTask[];
  workflows: WorkflowView[];
  change: (patch: Partial<ProposedTask>) => void;
  /** Not there for the last one. */
  remove?: () => void;
}) {
  const c = useStyles();
  const d = useDetailsStyles();
  const [editing, setEditing] = useState(!value.title);
  const { key, title, description, note, repo } = value;
  const { depends_on: dependsOn = [], waits_for: waitsFor = [] } = value;
  const workflow = workflows.find(w => w.id === value.workflow);
  const names = new Map<string, string>([
    ...others.map(o => [`new:${o.key}`, o.title || 'Untitled'] as const),
    ...board.map(t => [`old:${t.id}`, `${t.title} (on the board)`] as const),
  ]);
  const before = [
    ...dependsOn.map(k => `new:${k}`),
    ...waitsFor.map(id => `old:${id}`),
  ];
  const nameOf = (id: string) => names.get(id) ?? id.slice(4);
  const number = `Task ${at + 1}`;
  return (
    <div className={c.task} role="group" aria-label={number}>
      <div className={c.head}>
        <div className={c.title}>
          {at + 1}. {title || 'Untitled'}
        </div>
        <div style={{ display: 'flex', flex: 'none' }}>
          <Button size="small" onClick={() => setEditing(!editing)}>
            {editing ? 'Close' : 'Edit'}
          </Button>
          {remove && (
            <Button size="small" onClick={remove}>
              Remove
            </Button>
          )}
        </div>
      </div>
      <div className={c.tags}>
        <Tag>{workflow?.title ?? value.workflow}</Tag>
        {repo && <Tag>{repo}</Tag>}
        {repo && value.base_branch && <Tag>{`from ${value.base_branch}`}</Tag>}
      </div>
      {!editing && <div className={d.text}>{description}</div>}
      {!editing && before.length > 0 && (
        <div className={d.muted} style={{ marginTop: 8 }}>
          Starts after: {before.map(nameOf).join(', ')}
        </div>
      )}
      {note && (
        <div className={d.quote}>
          <div className={d.muted}>Note of the Capy</div>
          <div className={d.text}>{note}</div>
        </div>
      )}
      {editing && (
        <div className={c.fields}>
          <TextField
            {...FIELD}
            id={`${key}-title`}
            label={`${number} title`}
            value={title}
            onChange={e => change({ title: e.target.value })}
          />
          <TextField
            {...FIELD}
            multiline
            id={`${key}-description`}
            label={`${number} description`}
            value={description}
            onChange={e => change({ description: e.target.value })}
          />
          <TextField
            {...FIELD}
            select
            id={`${key}-workflow`}
            label={`${number} workflow`}
            value={workflow ? workflow.id : ''}
            onChange={e => {
              const next = workflows.find(w => w.id === e.target.value)!;
              change({
                workflow: next.id,
                // One without a repository does not take any.
                ...(next.usesRepository ? {} : { repo: null }),
              });
            }}
          >
            {workflows.map(w => (
              <MenuItem key={w.id} value={w.id}>
                {w.title}
              </MenuItem>
            ))}
          </TextField>
          {(workflow?.usesRepository || repo) && (
            <TextField
              {...FIELD}
              id={`${key}-repo`}
              label={`${number} repo (owner/name)`}
              value={repo ?? ''}
              onChange={e => change({ repo: e.target.value.trim() || null })}
            />
          )}
          {repo && (
            <TextField
              {...FIELD}
              id={`${key}-base`}
              label={`${number} base branch (optional)`}
              value={value.base_branch ?? ''}
              onChange={e =>
                change({ base_branch: e.target.value.trim() || null })
              }
            />
          )}
          <TextField
            {...FIELD}
            select
            id={`${key}-before`}
            label={`${number} starts after`}
            value={before}
            SelectProps={{
              multiple: true,
              renderValue: v => (v as string[]).map(nameOf).join(', '),
            }}
            onChange={e => {
              const picked = e.target.value as unknown as string[];
              const of = (prefix: string) =>
                picked
                  .filter(p => p.startsWith(prefix))
                  .map(p => p.slice(prefix.length));
              change({ depends_on: of('new:'), waits_for: of('old:') });
            }}
          >
            {[...names].map(([id, name]) => (
              <MenuItem key={id} value={id}>
                {name}
              </MenuItem>
            ))}
          </TextField>
        </div>
      )}
    </div>
  );
}

/** Tasks a Capy proposes for a goal; nothing is made of them before. */
export function ProposalForm({
  task,
  stepId,
  proposal,
  problems,
  data,
  reload,
}: {
  task: BoardTask;
  stepId: string;
  proposal: Proposal;
  /** What did not fit the board when it was read. */
  problems: string[];
  data: BoardData;
  reload: () => void;
}) {
  const d = useDetailsStyles();
  const post = usePost();
  const [tasks, setTasks] = useState(proposal.tasks);
  const [counter, setCounter] = useState(1);
  const [comment, setComment] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const { value: known } = useCapyData<{ workflows: WorkflowView[] }>(
    '/workflows',
  );
  const workflows = (known?.workflows ?? []).filter(w => w.kind !== 'planning');
  const board = data.tasks.filter(t => t.id !== task.id && !isOver(t));
  const changed = tasks !== proposal.tasks;

  const send = async (body: object) => {
    setBusy(true);
    const r = await post(`/board/tasks/${task.id}/tasks`, {
      version: task.version,
      stepId,
      ...body,
    });
    setBusy(false);
    setMessages(r.messages);
    if (r.ok || r.stale) reload();
  };
  const remove = (key: string) =>
    setTasks(ts =>
      ts
        .filter(t => t.key !== key)
        .map(t =>
          t.depends_on?.includes(key)
            ? { ...t, depends_on: t.depends_on.filter(k => k !== key) }
            : t,
        ),
    );
  const free = () => {
    const taken = new Set(tasks.map(t => t.key));
    let n = counter;
    while (taken.has(`own_${n}`)) n++;
    setCounter(n + 1);
    return `own_${n}`;
  };

  return (
    <Section title="Proposed tasks">
      <div className={d.text}>{proposal.summary}</div>
      {problems.length > 0 && !changed && (
        <Alert severity="warning" style={{ marginTop: 12 }}>
          Has to be changed before it can be accepted: {problems.join('; ')}
        </Alert>
      )}
      {tasks.map((t, i) => (
        <Proposed
          key={t.key}
          value={t}
          at={i}
          others={tasks.filter(o => o.key !== t.key)}
          board={board}
          workflows={workflows}
          change={patch =>
            setTasks(ts =>
              ts.map(x => (x.key === t.key ? { ...x, ...patch } : x)),
            )
          }
          remove={tasks.length > 1 ? () => remove(t.key) : undefined}
        />
      ))}
      <div className={d.actions}>
        <Button
          color="primary"
          variant="contained"
          size="small"
          disabled={busy}
          onClick={() =>
            send({
              accept: true,
              ...(changed
                ? { proposal: { summary: proposal.summary, tasks } }
                : {}),
            })
          }
        >
          {tasks.length === 1
            ? 'Accept the task'
            : `Accept ${tasks.length} tasks`}
        </Button>
        <Button
          size="small"
          disabled={busy || !workflows.length}
          onClick={() => {
            const key = free();
            setTasks(ts => [
              ...ts,
              {
                key,
                title: '',
                description: '',
                workflow: workflows[0].id,
                repo: task.repo,
              },
            ]);
          }}
        >
          Add a task
        </Button>
      </div>
      <TextField
        {...FIELD}
        multiline
        id="proposal-comment"
        label="What should be different"
        value={comment}
        error={missing}
        helperText={
          missing
            ? 'Say what the Capy should change'
            : 'The Capy proposes all tasks again; your changes above are not kept.'
        }
        onChange={e => {
          setComment(e.target.value);
          setMissing(false);
        }}
        style={{ marginTop: 20 }}
      />
      <div className={d.actions}>
        <Button
          variant="outlined"
          size="small"
          disabled={busy}
          onClick={() =>
            comment.trim()
              ? send({ accept: false, comment: comment.trim() })
              : setMissing(true)
          }
        >
          Send back
        </Button>
      </div>
      <Errors messages={messages} />
    </Section>
  );
}

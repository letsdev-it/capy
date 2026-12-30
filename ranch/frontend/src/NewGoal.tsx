import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import { Errors, usePost } from './boardApi';
import { useCapyData } from './useCapyData';
import type { WorkflowView } from './workflowTypes';
import type { BoardData } from './boardTypes';

const useStyles = makeStyles(theme => ({
  form: { display: 'flex', flexDirection: 'column', gap: theme.spacing(2) },
  task: {
    borderTop: `1px solid ${theme.palette.divider}`,
    paddingTop: theme.spacing(2),
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1.5),
  },
  taskHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 30,
  },
}));

/** Shared look of the form's fields. */
const FIELD = { variant: 'outlined', size: 'small', fullWidth: true } as const;

type FormTask = {
  key: string;
  title: string;
  repo: string;
  /** Empty for the first one, which is the usual choice. */
  workflow: string;
  description: string;
  baseBranch: string;
  dependsOn: string[];
};
const blankTask = (n: number): FormTask => ({
  key: `t${n}`,
  title: '',
  repo: '',
  workflow: '',
  description: '',
  baseBranch: '',
  dependsOn: [],
});

/** Form for a goal split into tasks. */
export function NewGoal({
  data,
  close,
  done,
}: {
  data: BoardData;
  close: () => void;
  done: () => void;
}) {
  const c = useStyles();
  const post = usePost();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tasks, setTasks] = useState<FormTask[]>([blankTask(1)]);
  const [counter, setCounter] = useState(2);
  const [goalDep, setGoalDep] = useState('');
  const [messages, setMessages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { value: known } = useCapyData<{ workflows: WorkflowView[] }>(
    '/workflows',
  );
  const all = known?.workflows ?? [];
  const workflows = all.filter(w => w.kind !== 'planning');
  const planners = all.filter(w => w.kind === 'planning');
  const [divide, setDivide] = useState(false);
  const [planning, setPlanning] = useState({
    workflow: '',
    repo: '',
    baseBranch: '',
  });
  const planner = planners.find(w => w.id === planning.workflow) ?? planners[0];
  const workflowOf = (t: FormTask) =>
    workflows.find(w => w.id === t.workflow) ?? workflows[0];
  // Until they are read, a task is taken for one about code.
  const usesRepository = (t: FormTask) => workflowOf(t)?.usesRepository ?? true;
  const patch = (key: string, p: Partial<FormTask>) =>
    setTasks(ts => ts.map(t => (t.key === key ? { ...t, ...p } : t)));
  const openGoals = data.goals.filter(
    n => !['canceled', 'superseded'].includes(n.status),
  );

  const submit = async () => {
    const dependencies: unknown[] = [];
    for (const t of divide ? [] : tasks)
      for (const k of t.dependsOn)
        dependencies.push({
          dependent: { kind: 'task', key: t.key },
          prerequisite: { kind: 'task', key: k },
        });
    if (goalDep)
      dependencies.push({
        dependent: { kind: 'goal' },
        prerequisite: { kind: 'goal', id: goalDep },
      });
    setBusy(true);
    const r = await post('/board/goals', {
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(divide
        ? {
            planning: {
              workflow: planner.id,
              ...(planner.usesRepository && planning.repo.trim()
                ? { repo: planning.repo.trim() }
                : {}),
              ...(planner.usesRepository && planning.baseBranch.trim()
                ? { baseBranch: planning.baseBranch.trim() }
                : {}),
            },
          }
        : {
            tasks: tasks.map(t => ({
              key: t.key,
              title: t.title.trim(),
              ...(t.workflow ? { workflow: t.workflow } : {}),
              // Core says what is missing, with the name of the workflow.
              ...(usesRepository(t) && t.repo.trim()
                ? { repo: t.repo.trim() }
                : {}),
              ...(t.description.trim()
                ? { description: t.description.trim() }
                : {}),
              ...(usesRepository(t) && t.baseBranch.trim()
                ? { baseBranch: t.baseBranch.trim() }
                : {}),
            })),
          }),
      ...(dependencies.length ? { dependencies } : {}),
    });
    setBusy(false);
    setMessages(r.messages);
    if (r.ok) done();
  };

  return (
    <Dialog open onClose={close} fullWidth maxWidth="md">
      <DialogTitle>New goal</DialogTitle>
      <DialogContent className={c.form}>
        <TextField
          {...FIELD}
          id="goal-title"
          label="Goal title"
          value={title}
          onChange={e => setTitle(e.target.value)}
        />
        <TextField
          {...FIELD}
          id="goal-description"
          label="Goal description"
          multiline
          value={description}
          onChange={e => setDescription(e.target.value)}
        />
        <TextField
          {...FIELD}
          select
          id="goal-dep"
          label="This goal depends on an existing goal (optional)"
          value={goalDep}
          onChange={e => setGoalDep(e.target.value)}
        >
          <MenuItem value="">None</MenuItem>
          {openGoals.map(n => (
            <MenuItem key={n.id} value={n.id}>
              {n.title}
            </MenuItem>
          ))}
        </TextField>
        {planners.length > 0 && (
          <TextField
            {...FIELD}
            select
            id="goal-divide"
            label="Tasks"
            value={divide ? 'divide' : 'write'}
            onChange={e => setDivide(e.target.value === 'divide')}
          >
            <MenuItem value="write">I write them myself</MenuItem>
            <MenuItem value="divide">
              The Ranch Planner proposes them, I accept or change them
            </MenuItem>
          </TextField>
        )}
        {divide && planner && (
          <>
            <TextField
              {...FIELD}
              select
              id="goal-planner"
              label="Who divides it"
              value={planner.id}
              onChange={e =>
                setPlanning(p => ({ ...p, workflow: e.target.value }))
              }
            >
              {planners.map(w => (
                <MenuItem key={w.id} value={w.id}>
                  {w.title}
                </MenuItem>
              ))}
            </TextField>
            {planner.usesRepository && (
              <>
                <TextField
                  {...FIELD}
                  id="goal-planner-repo"
                  label="Repo to read (owner/name)"
                  value={planning.repo}
                  onChange={e =>
                    setPlanning(p => ({ ...p, repo: e.target.value }))
                  }
                />
                <TextField
                  {...FIELD}
                  id="goal-planner-base"
                  label="Base branch (optional)"
                  value={planning.baseBranch}
                  onChange={e =>
                    setPlanning(p => ({ ...p, baseBranch: e.target.value }))
                  }
                />
              </>
            )}
          </>
        )}
        {!divide &&
          tasks.map((t, i) => (
            <div key={t.key} className={c.task}>
              <div className={c.taskHead}>
                <Typography variant="subtitle2">Task {i + 1}</Typography>
                {tasks.length > 1 && (
                  <Button
                    size="small"
                    onClick={() =>
                      setTasks(ts =>
                        ts
                          .filter(x => x.key !== t.key)
                          .map(x => ({
                            ...x,
                            dependsOn: x.dependsOn.filter(k => k !== t.key),
                          })),
                      )
                    }
                  >
                    Remove task {i + 1}
                  </Button>
                )}
              </div>
              <TextField
                {...FIELD}
                id={`task-${t.key}-title`}
                label={`Task ${i + 1} title`}
                value={t.title}
                onChange={e => patch(t.key, { title: e.target.value })}
              />
              {workflows.length > 1 && (
                <TextField
                  {...FIELD}
                  select
                  id={`task-${t.key}-workflow`}
                  label={`Task ${i + 1} workflow`}
                  value={workflowOf(t).id}
                  onChange={e => patch(t.key, { workflow: e.target.value })}
                >
                  {workflows.map(w => (
                    <MenuItem key={w.id} value={w.id}>
                      {w.title}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              {usesRepository(t) && (
                <TextField
                  {...FIELD}
                  id={`task-${t.key}-repo`}
                  label={`Task ${i + 1} repo (owner/name)`}
                  value={t.repo}
                  onChange={e => patch(t.key, { repo: e.target.value })}
                />
              )}
              <TextField
                {...FIELD}
                id={`task-${t.key}-description`}
                label={`Task ${i + 1} description`}
                multiline
                value={t.description}
                onChange={e => patch(t.key, { description: e.target.value })}
              />
              {usesRepository(t) && (
                <TextField
                  {...FIELD}
                  id={`task-${t.key}-base`}
                  label={`Task ${i + 1} base branch (optional)`}
                  value={t.baseBranch}
                  onChange={e => patch(t.key, { baseBranch: e.target.value })}
                />
              )}
              {tasks.length > 1 && (
                <TextField
                  {...FIELD}
                  select
                  id={`task-${t.key}-deps`}
                  label={`Task ${i + 1} depends on`}
                  value={t.dependsOn}
                  SelectProps={{
                    multiple: true,
                    renderValue: v =>
                      (v as string[])
                        .map(
                          k =>
                            tasks.find(x => x.key === k)?.title ||
                            `Task ${tasks.findIndex(x => x.key === k) + 1}`,
                        )
                        .join(', '),
                  }}
                  onChange={e =>
                    patch(t.key, {
                      dependsOn: e.target.value as unknown as string[],
                    })
                  }
                >
                  {tasks
                    .filter(o => o.key !== t.key)
                    .map(o => (
                      <MenuItem key={o.key} value={o.key}>
                        {o.title ||
                          `Task ${tasks.findIndex(x => x.key === o.key) + 1}`}
                      </MenuItem>
                    ))}
                </TextField>
              )}
            </div>
          ))}
        {!divide && (
          <div>
            <Button
              onClick={() => {
                setTasks(ts => [...ts, blankTask(counter)]);
                setCounter(n => n + 1);
              }}
            >
              Add task
            </Button>
          </div>
        )}
        <Errors messages={messages} />
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Cancel</Button>
        <Button
          color="primary"
          variant="contained"
          disabled={busy}
          onClick={submit}
        >
          Create goal
        </Button>
      </DialogActions>
    </Dialog>
  );
}

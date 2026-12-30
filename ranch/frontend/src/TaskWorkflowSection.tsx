import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '@material-ui/core';
import Alert from '@material-ui/lab/Alert';
import { Section, useDetailsStyles } from './detailsUI';
import { capyDisplayName } from './format';
import { Moves } from './Moves';
import { Replay } from './Replay';
import { Restart } from './Restart';
import { useCapyData } from './useCapyData';
import type { TaskWorkflow, WorkflowView } from './workflowTypes';

// The drawing library is loaded only when there is something to draw.
const WorkflowGraph = lazy(() => import('./WorkflowGraph'));

const name = ({ title, version }: WorkflowView) =>
  `${title}, version ${version}`;

function blockName({ blocks, triggers }: WorkflowView, id: string) {
  const block = blocks.find(b => b.id === id);
  const role = block?.settings.find(s => s.label === 'Role')?.value;
  if (role)
    return block!.title === role
      ? `${block!.typeTitle} (${role})`
      : `${block!.title} (${role})`;
  return block?.title ?? triggers.find(t => t.id === id)?.title ?? id;
}

/** What the Capies answered so far, in the order they did. */
function Answers({
  steps,
  nameOf,
}: {
  steps: TaskWorkflow['steps'];
  nameOf: (block: string) => string;
}) {
  const c = useDetailsStyles();
  return (
    <>
      {steps
        .filter(s => s.answer !== null)
        .map(({ id, worker, capy, answer }) => (
          <div key={id} className={c.quote}>
            <div className={c.muted}>
              {nameOf(worker)}
              {capy && ` · ${capyDisplayName(capy.name)}`} answered
            </div>
            <div className={c.text}>{answer}</div>
          </div>
        ))}
    </>
  );
}

/** What the drawing showed when the run had made this move. */
function at({ moves, steps }: TaskWorkflow, frame: number) {
  const past = moves.slice(0, frame + 1);
  const now = moves[frame];
  const visits: TaskWorkflow['visits'] = {};
  for (const { block } of past) visits[block] = (visits[block] ?? 0) + 1;
  return {
    current: now.block,
    waiting: false,
    visits,
    steps: steps
      .filter(s => past.some(m => m.stepId === s.id && m.block === s.worker))
      .map(s => ({
        ...s,
        answer: now.stepId === s.id ? null : s.answer,
        capy: s.capy && {
          ...s.capy,
          status:
            now.stepId === s.id && now.block === s.worker ? 'busy' : 'idle',
        },
      })),
  };
}

/** Where a task is in its current or last run. */
export function TaskWorkflowSection({
  taskId,
  version = 0,
  reload = () => {},
}: {
  taskId: string;
  /** The version of the task on the screen, for a restart. */
  version?: number;
  reload?: () => void;
}) {
  const [picked, setPicked] = useState<number>();
  const {
    value,
    error,
    reload: again,
  } = useCapyData<TaskWorkflow | { workflow: null }>(
    `/board/tasks/${taskId}/workflow${picked ? `?run=${picked}` : ''}`,
  );
  // The board has moved on, e.g. after a decision, and the drawing with it.
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current !== version) again();
    seen.current = version;
  }, [version, again]);
  if (!value) {
    return error ? (
      <Section title="Workflow">
        <Alert severity="warning">Could not load the workflow.</Alert>
      </Section>
    ) : null;
  }
  // Finished before runs were kept: its way is not known.
  if (!value.workflow) return null;
  return (
    <TaskRun
      // Another run starts from its present and not from a replay.
      key={value.run?.id}
      value={value}
      pick={setPicked}
      actions={
        value.restart && (
          <Restart
            taskId={taskId}
            version={version}
            preview={value.restart}
            reload={() => {
              setPicked(undefined);
              again();
              reload();
            }}
          />
        )
      }
    />
  );
}

function TaskRun({
  value,
  pick,
  actions,
}: {
  value: TaskWorkflow;
  pick: (run: number | undefined) => void;
  actions: ReactNode;
}) {
  const c = useDetailsStyles();
  const [frame, setFrame] = useState<number | null>(null);
  const { workflow, moves, run, runs = [] } = value;
  const old = run && runs.find(x => x.number === run.number)?.pullRequest;
  const shown = frame === null ? value : at(value, frame);
  const replay = moves.length > 1 && (
    <Replay
      moves={moves}
      nameOf={id => blockName(workflow, id)}
      frame={frame}
      setFrame={setFrame}
    />
  );
  return (
    <Section title="Workflow">
      <div className={c.muted}>
        {name(workflow)}
        {value.current && ` · now at ${blockName(workflow, value.current)}`}
        {value.waiting &&
          value.steps.at(-1)?.state === 'ready' &&
          ', waiting for a Capy'}
        {!run && ' · not started yet'}
        {run?.state === 'interrupted' && ' · stopped by a restart'}
        {old && (
          <>
            {' · '}
            <a
              className={c.link}
              href={old.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              PR #{old.number}
            </a>
          </>
        )}
      </div>
      <div className={c.actions}>
        {runs.length > 1 &&
          runs.map(({ number, state }) => (
            <Button
              key={number}
              size="small"
              variant={number === run?.number ? 'outlined' : 'text'}
              aria-pressed={number === run?.number}
              onClick={() => pick(number === runs.length ? undefined : number)}
            >
              Run {number} ({state})
            </Button>
          ))}
        {actions}
      </div>
      <Suspense fallback={null}>
        <WorkflowGraph
          workflow={workflow}
          current={shown.current}
          waiting={shown.waiting}
          steps={shown.steps}
          visits={shown.visits}
          taken={
            frame === null
              ? undefined
              : {
                  from: moves[frame - 1]?.block ?? null,
                  to: moves[frame].block,
                }
          }
          surface="paper"
          height={520}
          controls={replay}
        />
      </Suspense>
      {replay}
      {moves.length > 0 && (
        <Moves
          moves={moves}
          steps={value.steps}
          nameOf={id => blockName(workflow, id)}
          frame={frame}
          setFrame={setFrame}
          running={run?.state === 'running'}
        />
      )}
      <Answers steps={shown.steps} nameOf={id => blockName(workflow, id)} />
    </Section>
  );
}

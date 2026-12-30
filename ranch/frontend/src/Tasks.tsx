import {
  activeCapies,
  openStep,
  placeText,
  relations,
  successorOf,
} from './boardData';
import type { BoardData, BoardTask, TaskStatus, TaskWork } from './boardTypes';
import { BoardCard, StatusBoard, useBoardStyles, useOpenItem } from './boardUI';
import type { Column } from './boardUI';
import { CapyAvatar } from './CapyAvatar';
import { StatusLabel } from '@letsdev-it/capy-react';
import { formatAge } from './format';
import { humanize } from '@letsdev-it/capy-react';
import { RoleTag } from './RoleTag';
import { TaskDetails } from './TaskDetails';
import { useWaitingFilter, WaitingLabels } from './waiting';
import { stepTitle, waitingText } from './workflow';

const COLUMNS: Column<TaskStatus>[] = [
  { title: 'Planned', statuses: ['planned'] },
  { title: 'Ready', statuses: ['ready'] },
  { title: 'In progress', statuses: ['in_progress'] },
  { title: 'Waiting', statuses: ['waiting'] },
  { title: 'Needs human', statuses: ['needs_human'] },
  { title: 'Done', statuses: ['done'] },
  { title: 'Failed', statuses: ['failed'] },
];
const CANCELED: Column<TaskStatus> = {
  title: 'Canceled',
  statuses: ['canceled'],
};

/** Waits that the labels of the card already name. */
const NAMED: string[] = [
  'free_place',
  'host_offline',
  'answer',
  'quota',
  'retry',
  'result',
  'dependency',
];

/** The step the task is at and, if the labels do not say it, why it waits. */
function CardStep({ work }: { work: TaskWork }) {
  const c = useBoardStyles();
  const waiting =
    work.waiting && !work.question && !NAMED.includes(work.waiting.kind)
      ? waitingText(work)
      : null;
  return (
    <>
      <div className={c.note}>
        {work.role ? stepTitle(work.step, work.iteration) : work.title}
        {work.role && (
          <>
            {' · '}
            <RoleTag value={work.role} />
          </>
        )}
        {work.attempt > 1 && ` · attempt ${work.attempt}`}
      </div>
      {waiting && <div className={c.note}>{waiting}</div>}
    </>
  );
}

function TaskCard({
  task,
  data,
  onOpen,
}: {
  task: BoardTask;
  data: BoardData;
  onOpen: () => void;
}) {
  const c = useBoardStyles();
  const goal = data.goals.find(n => n.id === task.goalId);
  const waitsFor =
    task.status === 'planned'
      ? relations(data, { kind: 'task', id: task.id }).waitsFor.filter(
          r => r.status !== 'done',
        ).length
      : 0;
  const work = openStep(data, task.id);
  const capies = activeCapies(data, task.id);
  const successor = successorOf(data, task);
  return (
    <BoardCard
      label={`Task ${task.title}`}
      onOpen={onOpen}
      footer={capies.map(capy => (
        <div key={capy.capyId} className={c.capy}>
          <CapyAvatar status={capy.status} size={20} />
          <RoleTag value={capy.role} />
          <span className={c.capyName}>{capy.name}</span>
          <StatusLabel
            status={capy.status}
            // The column or the line above already names the wait.
            label={capy.status === 'waiting_for_human' ? 'Waiting' : undefined}
          />
          {capy.statusChangedAt && (
            <span className={c.note}>{formatAge(capy.statusChangedAt)}</span>
          )}
        </div>
      ))}
    >
      {goal && (
        <div className={c.goal} title={goal.title}>
          {goal.title}
        </div>
      )}
      <div className={c.title}>{task.title}</div>
      {(task.repo || task.pr) && (
        <div className={c.source}>
          {task.repo && <span>{task.repo}</span>}
          {task.pr && <span>PR #{task.pr.number}</span>}
        </div>
      )}
      {task.status === 'done' && task.outcome && (
        <StatusLabel status="done" label={humanize(task.outcome)} />
      )}
      {work && <CardStep work={work} />}
      {!work && task.waitsAt && <div className={c.note}>{task.waitsAt}</div>}
      <WaitingLabels task={task} data={data} />
      {task.status === 'ready' && (
        <div className={c.note}>{placeText(data, task)}</div>
      )}
      {successor && <div className={c.note}>Replaced by {successor.title}</div>}
      {waitsFor > 0 && (
        <div className={c.note}>
          Waits for {waitsFor} {waitsFor === 1 ? 'dependency' : 'dependencies'}
        </div>
      )}
    </BoardCard>
  );
}

/** Tasks by status. */
export function Tasks() {
  const [openId, setOpenId] = useOpenItem('task');
  const filter = useWaitingFilter();
  return (
    <StatusBoard
      columns={COLUMNS}
      canceled={CANCELED}
      select={data => data.tasks}
      noun="tasks"
      collapseEmpty
      filter={filter}
      emptyHint="Tasks appear here once a goal is added in Goals."
      summary={tasks => {
        const goals = new Set(tasks.map(t => t.goalId)).size;
        return `${tasks.length} ${
          tasks.length === 1 ? 'task' : 'tasks'
        } in ${goals} ${goals === 1 ? 'goal' : 'goals'}`;
      }}
      renderCard={(task, _column, data) => (
        <TaskCard
          key={task.id}
          task={task}
          data={data}
          onOpen={() => setOpenId(task.id)}
        />
      )}
      renderDetails={(data, reload) => {
        const task = data.tasks.find(t => t.id === openId);
        return (
          task && (
            <TaskDetails
              key={task.id}
              task={task}
              data={data}
              close={() => setOpenId(null)}
              reload={reload}
            />
          )
        );
      }}
    />
  );
}

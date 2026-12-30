import { makeStyles, useTheme } from '@material-ui/core/styles';
import { canCancelGoal, relations } from './boardData';
import type {
  BoardData,
  BoardGoal,
  BoardRef,
  BoardTask,
  GoalStatus,
  TaskStatus,
} from './boardTypes';
import { BoardCard, StatusBoard, useBoardStyles, useOpenItem } from './boardUI';
import type { Column } from './boardUI';
import { StatusLabel, statusTone } from '@letsdev-it/capy-react';
import {
  ActivitySection,
  CancelButton,
  Description,
  DetailsDrawer,
  Relations,
  Section,
  useDetailsStyles,
} from './detailsUI';
import { humanize } from '@letsdev-it/capy-react';
import { toneColor } from '@letsdev-it/capy-react';

const COLUMNS: Column<GoalStatus>[] = [
  { title: 'Planned', statuses: ['planned'] },
  { title: 'In progress', statuses: ['in_progress'] },
  { title: 'Done', statuses: ['done'] },
];
const CANCELED: Column<GoalStatus> = {
  title: 'Canceled',
  statuses: ['canceled', 'superseded'],
};
/** Task states that hold a goal up until someone steps in. */
const ATTENTION: TaskStatus[] = ['needs_human', 'failed'];

const useStyles = makeStyles(theme => ({
  description: {
    display: '-webkit-box',
    '-webkit-line-clamp': 2,
    '-webkit-box-orient': 'vertical',
    overflow: 'hidden',
    fontSize: 13,
    lineHeight: 1.45,
    color: theme.palette.text.secondary,
    overflowWrap: 'anywhere',
  },
  segments: { display: 'flex', gap: 2, width: '100%', marginTop: 4 },
  segment: { flex: 1, height: 4 },
  attention: { display: 'flex', flexWrap: 'wrap', gap: 6 },
}));

/** Tasks that still count; canceled ones do not hold the goal back. */
const liveTasks = (data: BoardData, goalId: string) =>
  data.tasks.filter(t => t.goalId === goalId && t.status !== 'canceled');

/** One segment per task in the colour of its status, with the count done. */
function Progress({ tasks }: { tasks: BoardTask[] }) {
  const c = useStyles();
  const board = useBoardStyles();
  const theme = useTheme();
  const done = tasks.filter(t => t.status === 'done').length;
  return (
    <>
      <div className={c.segments} aria-hidden>
        {tasks.map(t => {
          const tone = statusTone(t.status);
          return (
            <span
              key={t.id}
              className={c.segment}
              style={{
                background:
                  tone === 'neutral'
                    ? theme.palette.action.selected
                    : toneColor(theme, tone),
              }}
            />
          );
        })}
      </div>
      <div className={board.note}>
        {done} of {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'} done
      </div>
    </>
  );
}

function GoalCard({
  goal,
  data,
  onOpen,
}: {
  goal: BoardGoal;
  data: BoardData;
  onOpen: () => void;
}) {
  const c = useStyles();
  const board = useBoardStyles();
  const tasks = liveTasks(data, goal.id);
  const attention = ATTENTION.map(status => ({
    status,
    count: tasks.filter(t => t.status === status).length,
  })).filter(({ count }) => count > 0);
  const waitsFor = relations(data, {
    kind: 'goal',
    id: goal.id,
  }).waitsFor.filter(r => r.status !== 'done').length;
  return (
    <BoardCard label={`Goal ${goal.title}`} onOpen={onOpen}>
      <div className={board.title}>{goal.title}</div>
      {goal.source && <div className={board.note}>{goal.source.key}</div>}
      {goal.description && (
        <div className={c.description}>{goal.description}</div>
      )}
      {tasks.length > 0 && <Progress tasks={tasks} />}
      {attention.length > 0 && (
        <div className={c.attention}>
          {attention.map(({ status, count }) => (
            <StatusLabel
              key={status}
              status={status}
              label={`${count} ${humanize(status).toLowerCase()}`}
            />
          ))}
        </div>
      )}
      {waitsFor > 0 && goal.status === 'planned' && (
        <div className={board.note}>
          Waits for {waitsFor} {waitsFor === 1 ? 'dependency' : 'dependencies'}
        </div>
      )}
    </BoardCard>
  );
}

function GoalDetails({
  goal,
  data,
  close,
  reload,
}: {
  goal: BoardGoal;
  data: BoardData;
  close: () => void;
  reload: () => void;
}) {
  const details = useDetailsStyles();
  const item: BoardRef = { kind: 'goal', id: goal.id };
  const rel = relations(data, item);
  return (
    <DetailsDrawer
      item={item}
      title={goal.title}
      crumb="Goal"
      status={<StatusLabel status={goal.status} />}
      actions={
        canCancelGoal(data, goal) && (
          <CancelButton
            item={item}
            title={goal.title}
            version={goal.version}
            reload={reload}
            done={close}
          />
        )
      }
      close={close}
      aside={
        rel.waitsFor.length + rel.waitedBy.length > 0 && (
          <>
            <Relations title="Waits for" items={rel.waitsFor} />
            <Relations title="Blocks" items={rel.waitedBy} />
          </>
        )
      }
    >
      {goal.source && (
        <Section title="Comes from">
          <a
            className={details.link}
            href={goal.source.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {goal.source.key} ({humanize(goal.source.provider)})
          </a>
        </Section>
      )}
      <Description text={goal.description} />
      <Relations
        title="Tasks"
        items={data.tasks
          .filter(t => t.goalId === goal.id)
          .map(t => ({
            kind: 'task',
            id: t.id,
            title: t.title,
            status: t.status,
          }))}
      />
      <ActivitySection item={item} />
    </DetailsDrawer>
  );
}

/** Goals by status, with the progress of the tasks each one was split into. */
export function Goals() {
  const [openId, setOpenId] = useOpenItem('goal');
  return (
    <StatusBoard
      columns={COLUMNS}
      canceled={CANCELED}
      select={data => data.goals}
      noun="goals"
      emptyHint="Use “New goal” to describe a goal and split it into tasks."
      canCreate
      summary={goals =>
        `${goals.length} ${goals.length === 1 ? 'goal' : 'goals'}`
      }
      renderCard={(goal, _column, data) => (
        <GoalCard
          key={goal.id}
          goal={goal}
          data={data}
          onOpen={() => setOpenId(goal.id)}
        />
      )}
      renderDetails={(data, reload) => {
        const goal = data.goals.find(n => n.id === openId);
        return (
          goal && (
            <GoalDetails
              key={goal.id}
              goal={goal}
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

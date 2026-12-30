import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@material-ui/core';
import { Errors, usePost } from './boardApi';
import {
  canCancelGoal,
  canCancelTask,
  openStep,
  placeText,
  relations,
  successorOf,
} from './boardData';
import type {
  BoardData,
  BoardRef,
  BoardTask,
  StepAction,
  TaskWork,
} from './boardTypes';
import { CapyAvatar } from './CapyAvatar';
import { StatusLabel } from '@letsdev-it/capy-react';
import {
  ActivitySection,
  CancelButton,
  Description,
  DetailsDrawer,
  Relations,
  Section,
  itemPath,
  useDetailsStyles,
} from './detailsUI';
import { Escalations } from './Escalations';
import { formatTimestamp } from './format';
import { humanize } from '@letsdev-it/capy-react';
import { ProposalForm } from './ProposalForm';
import { QuestionForm } from './QuestionForm';
import { RoleTag } from './RoleTag';
import { TaskWorkflowSection } from './TaskWorkflowSection';
import { WaitingLabels } from './waiting';
import { decisionText, stepTitle, waitingText } from './workflow';

function PullRequest({ task }: { task: BoardTask }) {
  const c = useDetailsStyles();
  const { pr, review } = task;
  if (!pr) return null;
  const results = [...(review?.reviewers ?? []), ...(review?.checks ?? [])];
  return (
    <Section title={`Pull request #${pr.number}`}>
      <div className={c.prLine}>
        <a
          className={c.link}
          href={pr.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open PR
        </a>
        {pr.state && <StatusLabel status={pr.state} />}
        <span className={c.mono}>{pr.sha.slice(0, 8)}</span>
        {review && review.decision !== 'unknown' && (
          <StatusLabel
            status={review.decision}
            label={`Review: ${humanize(review.decision).toLowerCase()}`}
          />
        )}
      </div>
      {results.length ? (
        <ul className={c.list}>
          {results.map((result, i) => (
            <li key={i} className={c.row}>
              <span className={c.grow}>{result.name}</span>
              <StatusLabel status={result.state} />
            </li>
          ))}
        </ul>
      ) : (
        <div className={c.muted}>No reviewers or checks reported yet.</div>
      )}
      {review?.requests.map(request => (
        <div key={request.id} className={c.quote}>
          <div className={c.muted}>{request.author} requested changes</div>
          <div className={c.text}>{request.feedback}</div>
        </div>
      ))}
      {task.refusalReason && (
        <div className={c.quote}>
          <div className={c.muted}>DEV response, no new commit</div>
          <div className={c.text}>{task.refusalReason}</div>
        </div>
      )}
    </Section>
  );
}

function Assignments({ task, data }: { task: BoardTask; data: BoardData }) {
  const c = useDetailsStyles();
  const assignments = data.assignments.filter(a => a.taskId === task.id);
  return (
    <Section title="Capies">
      {!assignments.length && (
        <div className={c.muted}>No assignments yet.</div>
      )}
      <ul className={c.list}>
        {assignments.map(a => {
          const capy = data.capies.find(x => x.assignmentId === a.id);
          const ended = a.endedAt
            ? `Ended ${formatTimestamp(a.endedAt)}${
                a.endReason ? ` (${humanize(a.endReason).toLowerCase()})` : ''
              }`
            : undefined;
          const status = capy?.status ?? 'pending';
          return (
            <li key={a.id} className={c.row} title={ended}>
              <CapyAvatar status={a.endedAt ? 'retired' : status} size={28} />
              <div className={c.grow}>
                {capy ? (
                  <Link
                    className={c.link}
                    to={`/capy?tab=herds&capyId=${encodeURIComponent(
                      capy.capyId,
                    )}`}
                  >
                    {capy.name}
                  </Link>
                ) : (
                  'Not named yet'
                )}
                <div className={c.muted}>
                  <RoleTag value={a.role} /> {a.herd ?? 'no herd'}
                </div>
              </div>
              <StatusLabel status={a.endedAt ? 'ended' : status} />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const SOURCES = {
  human: 'Requested by a human',
  reviewer: 'Requested by the reviewer',
  conflict: 'Merge conflict',
  checks: 'CI',
  arbiter: 'Decided by the arbiter',
  block: 'From the workflow',
};

/** Shown only when asked for: whoever has it can move the run. */
function SignalAddress({ taskId }: { taskId: string }) {
  const c = useDetailsStyles();
  const ask = usePost();
  const [url, setUrl] = useState<string>();
  const [messages, setMessages] = useState<string[]>([]);
  if (url) {
    return (
      <div className={c.quote}>
        <div className={c.muted}>
          POST the signal here as JSON. It works once, for this wait only.
        </div>
        <code className={c.text}>{url}</code>
      </div>
    );
  }
  return (
    <div className={c.actions}>
      <Button
        size="small"
        variant="outlined"
        onClick={async () => {
          const r = await ask(`/board/tasks/${taskId}/signal`);
          setMessages(r.messages);
          setUrl(r.data?.url);
        }}
      >
        Show the address
      </Button>
      <Errors messages={messages} />
    </div>
  );
}

function CurrentStep({ work }: { work: TaskWork }) {
  const c = useDetailsStyles();
  const waiting = work.question ? 'Waiting for your answer' : waitingText(work);
  return (
    <Section title="Current step">
      <div className={c.prLine}>
        <b>{work.role ? stepTitle(work.step) : work.title}</b>
        <span>Round {work.iteration}</span>
        {work.attempt > 0 && <span>Attempt {work.attempt}</span>}
        {work.role && (
          <>
            <RoleTag value={work.role} />
            <span>{work.capy ?? 'No Capy yet'}</span>
          </>
        )}
      </div>
      <div className={c.small}>{waiting ?? 'In progress'}</div>
      <div className={c.muted}>
        {work.startedAt
          ? `Started ${formatTimestamp(work.startedAt)}`
          : `Ready since ${formatTimestamp(work.readyAt)}`}
      </div>
      {work.order === 'signal' && <SignalAddress taskId={work.taskId} />}
      {work.causes.map((cause, i) => (
        <div key={i} className={c.quote}>
          <div className={c.muted}>
            {SOURCES[cause.source]}
            {cause.author && ` · ${cause.author}`}
          </div>
          <div className={c.text}>{cause.content}</div>
        </div>
      ))}
      {work.problemDetail && (
        <div className={c.quote}>
          <div className={c.muted}>Problem</div>
          <div className={c.text}>{work.problemDetail}</div>
        </div>
      )}
    </Section>
  );
}

/**
 * Retry or "no change needed" for a step that waits for a human. It stays while
 * there is a message to show, also after a reload that took the choice away.
 */
function Decision({
  task,
  work,
  reload,
}: {
  task: BoardTask;
  work?: TaskWork;
  reload: () => void;
}) {
  const c = useDetailsStyles();
  const post = usePost();
  // What the user saw when asked to confirm; a newer board rejects it.
  const [confirm, setConfirm] = useState<{
    version: number;
    stepId: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const actions = (work?.actions ?? []).filter(
    a => a !== 'answer' && a !== 'decide_tasks',
  );
  if (!actions.length && !messages.length) return null;

  const decide = async (
    action: StepAction,
    seen: { version: number; stepId: string },
  ) => {
    setBusy(true);
    const path = action.replace('_', '-');
    const r = await post(`/board/tasks/${task.id}/${path}`, seen);
    setBusy(false);
    setConfirm(undefined);
    setMessages(r.messages);
    if (r.ok || r.stale) reload();
  };

  return (
    <Section title="Your decision">
      {work && actions.length > 0 && (
        <>
          <Typography variant="body2">{decisionText(work)}</Typography>
          <div className={c.actions}>
            {actions.includes('retry') && (
              <Button
                variant="contained"
                color="primary"
                size="small"
                disabled={busy}
                onClick={() =>
                  decide('retry', {
                    version: task.version,
                    stepId: work.stepId,
                  })
                }
              >
                {actions.includes('accept') ? 'Do it again' : 'Retry'}
              </Button>
            )}
            {actions.includes('accept') && (
              <Button
                variant="outlined"
                size="small"
                disabled={busy}
                onClick={() =>
                  decide('accept', {
                    version: task.version,
                    stepId: work.stepId,
                  })
                }
              >
                Take as done
              </Button>
            )}
            {actions.includes('raise') && (
              <Button
                variant="contained"
                color="primary"
                size="small"
                disabled={busy}
                onClick={() =>
                  decide('raise', {
                    version: task.version,
                    stepId: work.stepId,
                  })
                }
              >
                Give it the same again
              </Button>
            )}
            {actions.includes('continue') && (
              <Button
                variant="contained"
                color="primary"
                size="small"
                disabled={busy}
                onClick={() =>
                  decide('continue', {
                    version: task.version,
                    stepId: work.stepId,
                  })
                }
              >
                {work.problem === 'late' ? 'Wait again' : 'Let it go on'}
              </Button>
            )}
            {actions.includes('no_change') && (
              <Button
                variant="outlined"
                size="small"
                disabled={busy}
                onClick={() => {
                  setMessages([]);
                  setConfirm({ version: task.version, stepId: work.stepId });
                }}
              >
                No change needed
              </Button>
            )}
          </div>
        </>
      )}
      <Errors messages={messages} />
      <Dialog open={!!confirm} onClose={() => setConfirm(undefined)}>
        <DialogTitle>No change needed?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            This confirms that nothing has to change for the task "{task.title}
            ".
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(undefined)}>Keep</Button>
          <Button
            color="secondary"
            disabled={busy}
            onClick={() => confirm && decide('no_change', confirm)}
          >
            Confirm no change
          </Button>
        </DialogActions>
      </Dialog>
    </Section>
  );
}

/** Drawer with everything known about one task and the decisions it needs. */
export function TaskDetails({
  task,
  data,
  close,
  reload,
}: {
  task: BoardTask;
  data: BoardData;
  close: () => void;
  reload: () => void;
}) {
  const c = useDetailsStyles();
  const item: BoardRef = { kind: 'task', id: task.id };
  const goal = data.goals.find(n => n.id === task.goalId);
  const rel = relations(data, item);
  const work = openStep(data, task.id);
  const successor = successorOf(data, task);

  return (
    <DetailsDrawer
      item={item}
      title={task.title}
      crumb={goal?.title}
      status={
        <div className={c.prLine}>
          <StatusLabel
            status={task.status}
            detail={task.outcome ?? undefined}
          />
          <WaitingLabels task={task} data={data} />
          {!work && task.waitsAt && (
            <span className={c.muted}>{task.waitsAt}</span>
          )}
          {task.status === 'ready' && (
            <span className={c.muted}>{placeText(data, task)}</span>
          )}
          {successor && (
            <span className={c.muted}>
              Replaced by{' '}
              <Link className={c.link} to={itemPath(successor)}>
                {successor.title}
              </Link>
            </span>
          )}
        </div>
      }
      actions={
        <>
          {canCancelTask(task) && task.status === 'needs_human' && (
            <CancelButton
              item={item}
              title={task.title}
              version={task.version}
              as="failed"
              reload={reload}
              done={close}
            />
          )}
          {canCancelTask(task) && (
            <CancelButton
              item={item}
              title={task.title}
              version={task.version}
              reload={reload}
              done={close}
            />
          )}
          {goal && canCancelGoal(data, goal) && (
            <CancelButton
              item={{ kind: 'goal', id: goal.id }}
              title={goal.title}
              version={goal.version}
              reload={reload}
              done={close}
            />
          )}
        </>
      }
      close={close}
      aside={
        <>
          <Assignments task={task} data={data} />
          <Section title="Repository">
            <div className={c.mono}>{task.repo ?? '—'}</div>
            {task.baseBranch && (
              <div className={c.muted}>
                Base branch <span className={c.mono}>{task.baseBranch}</span>
              </div>
            )}
          </Section>

          {goal && (
            <Section title="Goal">
              <Link
                className={`${c.link} ${c.small}`}
                to={itemPath({ kind: 'goal', id: goal.id })}
              >
                {goal.title}
              </Link>
              <div className={c.goalStatus}>
                <StatusLabel status={goal.status} />
              </div>
              {goal.description && (
                <div className={c.muted}>{goal.description}</div>
              )}
            </Section>
          )}
          <Relations title="Waits for" items={rel.waitsFor} />
          <Relations title="Blocks" items={rel.waitedBy} />
        </>
      }
    >
      <Escalations
        className={c.section}
        taskId={task.id}
        capyNames={new Map(data.capies.map(capy => [capy.capyId, capy.name]))}
        onAnswered={reload}
      />
      {work && <CurrentStep work={work} />}
      {work?.question && (
        <QuestionForm
          // Another question starts with an empty form.
          key={work.stepId}
          task={task}
          stepId={work.stepId}
          question={work.question}
          reload={reload}
        />
      )}
      {work?.proposal && (
        <ProposalForm
          // Another proposal starts anew.
          key={work.stepId}
          task={task}
          stepId={work.stepId}
          proposal={work.proposal.value}
          problems={work.proposal.problems}
          data={data}
          reload={reload}
        />
      )}
      <Decision task={task} work={work} reload={reload} />

      <Description text={task.description} />
      <PullRequest task={task} />
      <TaskWorkflowSection
        taskId={task.id}
        version={task.version}
        reload={reload}
      />
      <ActivitySection item={item} />
    </DetailsDrawer>
  );
}

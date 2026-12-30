import { addTasks, type PlanEnvironment } from '../board/commands';
import { Draft, reject } from '../board/draft';
import { findGoal, findTask } from '../board/graph';
import { tasksOfProposal } from '../board/proposal';
import type { Actor, Board, CommandResult, Task } from '../board/types';
import {
  advanceTask,
  definitionOf,
  moveStep,
  runOfStep,
  startReadyTasks,
  variablesAfter,
} from './engine';
import { check, decided, type StepDecision } from './operator';
import { type Proposal, proposalProblems } from './proposalForm';
import { stepsOf } from './state';
import type { WorkflowStep } from './types';

/**
 * Tasks in the repository that was planned begin at the branch it was planned
 * for, unless the proposal says something else.
 */
const onBranch = (proposal: Proposal, { repo, baseBranch }: Task): Proposal =>
  baseBranch
    ? {
        ...proposal,
        tasks: proposal.tasks.map(t =>
          !t.base_branch &&
          t.repo &&
          (!repo || t.repo.toLowerCase() === repo.toLowerCase())
            ? { ...t, base_branch: baseBranch }
            : t,
        ),
      }
    : proposal;

/** What a person has to decide about at this step; none for other steps. */
export const proposalAt = (
  board: Board,
  task: Task,
  step: WorkflowStep,
): Proposal | undefined => {
  const proposal = definitionOf(board, step).proposal?.({
    task,
    run: runOfStep(board, step),
    steps: stepsOf(board, task.id).filter(
      s => s.runId === step.runId && s.sequence < step.sequence,
    ),
  });
  return proposal && onBranch(proposal, task);
};

export type TasksDecision = StepDecision &
  (
    | {
        accept: true;
        /** As the person changed it; the one of the Capy when not given. */
        proposal?: unknown;
      }
    | { accept: false; comment: string }
  );

/**
 * Accepts proposed tasks, which are then on the board like any others, or
 * sends the proposal back. Either all of it is written or nothing.
 */
export function decideTasks(
  board: Board,
  cmd: TasksDecision,
  env: PlanEnvironment,
  /** An id for each new task. */
  newId: () => string,
  requestedBy: Actor,
  now: Date = new Date(),
): CommandResult {
  const checked = check(board, cmd, 'decide_tasks', now);
  if (!checked.ok) return checked;
  const { task, step } = checked;
  const draft = new Draft(board, now);
  const by = requestedBy.id ?? null;
  let output: Record<string, unknown>;
  if (cmd.accept) {
    const given = cmd.proposal ?? proposalAt(board, task, step);
    const wrong = proposalProblems(given);
    if (wrong.length) {
      return reject(
        ...wrong.map(message => ({ code: 'invalid_proposal', message })),
      );
    }
    // Also those a person has added.
    const proposal = onBranch(given as Proposal, task);
    const { tasks } = proposal;
    const ids = new Map(tasks.map(t => [t.key, newId()]));
    const problems = addTasks(
      draft,
      findGoal(board, task.goalId)!,
      tasksOfProposal(proposal, ids),
      env,
      requestedBy,
    );
    if (problems.length) {
      const titles = new Map(tasks.map(t => [ids.get(t.key)!, t.title]));
      return reject(
        ...problems.map(p => ({
          ...p,
          // People do not know the new ids.
          message: titles.has(p.item?.id ?? '')
            ? `“${titles.get(p.item!.id)}”: ${p.message}`
            : p.message,
        })),
      );
    }
    output = { exit: 'accepted', proposal, by };
  } else {
    const comment = cmd.comment.trim();
    if (!comment) {
      return reject({
        code: 'comment_required',
        message: 'say what has to be different',
      });
    }
    output = { exit: 'changes', comment, by };
  }
  decided(draft, step, 'decide_tasks', requestedBy);
  moveStep(
    draft,
    step,
    {
      state: 'completed',
      output,
      variables: variablesAfter(board, step, output),
    },
    requestedBy,
    // The tasks speak for themselves; the log does not repeat them.
    {
      exit: output.exit,
      ...(output.comment ? { comment: output.comment } : {}),
    },
  );
  advanceTask(draft, task.id);
  startReadyTasks(draft);
  draft.syncGoal(findTask(draft.board, task.id)!.goalId, { kind: 'foreman' });
  return { ok: true, changes: draft.changes() };
}

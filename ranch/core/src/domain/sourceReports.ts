import type { Board } from './board/types';
import { openStepOf } from './workflow/state';
import { findWorkflow } from './workflow/workflows';

/**
 * What is said at the board a goal came from: few comments, and only
 * about what matters to the one who wrote it there. Everything follows from
 * the board of Capy, so a comment that could not be sent is worked out again.
 */
export type SourceReport = {
  /** The same one is never sent twice. */
  key: string;
  text: string;
};

export function sourceReports(
  board: Board,
  { goalId, taskId }: { goalId: string; taskId: string },
  /** Address of an item in the panel; nothing when others cannot reach it. */
  linkTo: (kind: 'goal' | 'task', id: string) => string | undefined,
): { reports: SourceReport[]; stage: 'started' | 'done' | null } {
  const goal = board.goals.find(n => n.id === goalId);
  if (!goal) return { reports: [], stage: null };
  const link = (text: string, kind: 'goal' | 'task', id: string) => {
    const url = linkTo(kind, id);
    return url ? `[${text}](${url})` : text;
  };
  const isPlanning = (workflowId?: string | null) =>
    !!workflowId && findWorkflow(board, workflowId)?.kind === 'planning';
  const tasks = board.tasks.filter(
    t => t.goalId === goalId && !isPlanning(t.workflowId),
  );
  const reports: SourceReport[] = [
    {
      key: 'taken',
      text: `Capy has taken this as ${link('a goal', 'goal', goalId)}.`,
    },
  ];
  const step = openStepOf(board, taskId);
  if (step?.state === 'waiting_for_human' && !step.problem) {
    reports.push({
      key: `waits:${step.id}`,
      text: `A person has to decide in ${link(
        'Capy',
        'task',
        taskId,
      )} how this is divided into tasks.`,
    });
  }
  if (tasks.length) {
    reports.push({
      key: `divided:${tasks.length}`,
      text: `Divided into ${
        tasks.length === 1 ? 'one task' : `${tasks.length} tasks`
      }:\n${tasks
        .map(
          t =>
            `- ${link(t.title, 'task', t.id)}${t.repo ? ` (${t.repo})` : ''}`,
        )
        .join('\n')}`,
    });
  }
  for (const { id, title, pr, status } of tasks) {
    if (pr?.state === 'open' && status === 'needs_human') {
      reports.push({
        key: `pr:${id}:${pr.number}`,
        text: `Pull request ready for review: [#${pr.number} ${title}](${pr.url})`,
      });
    }
  }
  if (goal.status === 'done') reports.push({ key: 'done', text: 'Done.' });
  if (goal.status === 'canceled' || goal.status === 'superseded') {
    const failed = tasks.some(t => t.status === 'failed');
    reports.push({
      key: 'ended',
      text: failed
        ? 'Capy could not finish this.'
        : 'Capy does not work on this any more.',
    });
  }
  let stage: 'started' | 'done' | null = 'started';
  if (goal.status === 'done') stage = 'done';
  else if (goal.status === 'canceled' || goal.status === 'superseded')
    stage = null;
  return { reports, stage };
}

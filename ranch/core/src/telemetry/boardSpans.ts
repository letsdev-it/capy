import { randomBytes } from 'node:crypto';
import type {
  Board,
  BoardChanges,
  BoardEvent,
  BoardExecution,
  Task,
} from '../domain';
import { definitionOf } from '../domain';
import {
  executionTraceId,
  Observation,
  ROOT,
  spanIdOf,
  TelemetrySpan,
  WorkContext,
} from './observation';

/** A command that the Ranch Foreman accepted and wrote. */
export type Commit = {
  /** The board the command decided on. */
  board: Board;
  changes: BoardChanges;
  /** When the command was submitted, started and written. */
  submittedAt: number;
  startedAt: number;
  finishedAt: number;
  /** Steps taken to prepare the command, e.g. calls to the Git provider. */
  steps?: Observation[];
  /** The final answer of the agent, when the command ends its execution. */
  summary?: string;
};

type View = Pick<
  Board,
  | 'goals'
  | 'tasks'
  | 'assignments'
  | 'capies'
  | 'executions'
  | 'runs'
  | 'steps'
  | 'causes'
>;

const latest = <T>(changed: T[] | undefined, known: T[] | undefined) => [
  ...(changed ?? []),
  ...(known ?? []),
];

/** Which attempt of its step an execution is, from 1. */
function attemptOf(board: View, execution: BoardExecution): number {
  const ids = new Set(
    board.executions
      ?.filter(
        e =>
          e.stepId === execution.stepId && e.startedAt <= execution.startedAt,
      )
      .map(e => e.id),
  );
  return ids.size;
}

/** The identity of the work, taken from Core and never from the runner. */
export function contextOf(
  board: View,
  ref: {
    taskId?: string;
    assignmentId?: string;
    executionId?: string;
    stepId?: string;
  },
): WorkContext | undefined {
  const execution = board.executions?.find(e => e.id === ref.executionId);
  const step = board.steps?.find(
    s => s.id === (execution?.stepId ?? ref.stepId),
  );
  const assignmentId = ref.assignmentId ?? execution?.assignmentId;
  const assignment = board.assignments.find(a => a.id === assignmentId);
  const task = board.tasks.find(
    t => t.id === (ref.taskId ?? assignment?.taskId),
  );
  if (!task) return undefined;
  const goal = board.goals.find(n => n.id === task.goalId);
  const capy =
    assignment && board.capies.find(c => c.assignmentId === assignment.id);
  return {
    goal_id: task.goalId,
    ...(goal ? { goal_title: goal.title } : {}),
    task_id: task.id,
    task_title: task.title,
    ...(task.repo ? { repo: task.repo } : {}),
    ...(step
      ? {
          step_id: step.id,
          step: step.definition,
          step_iteration: step.iteration,
          ...(execution ? { step_attempt: attemptOf(board, execution) } : {}),
        }
      : {}),
    ...(assignment
      ? {
          assignment_id: assignment.id,
          role: assignment.role,
          herd: assignment.herd,
        }
      : {}),
    ...(execution ? { execution_id: execution.id } : {}),
    ...(capy
      ? { capy_id: capy.capyId, capy_name: capy.name, host: capy.host }
      : {}),
  };
}

const ROLES: Record<string, string> = {
  developer: 'DEV',
  reviewer: 'REV',
  arbiter: 'ARB',
};
const ICONS: Record<string, string> = { developer: '🛠', reviewer: '🔍' };

const who = ({ role, capy_name: capy }: WorkContext, verb = '') =>
  [`${ROLES[role ?? ''] ?? role ?? 'Capy'}${verb}`, capy]
    .filter(Boolean)
    .join(' · ');

/** The first round and attempt go without saying. */
const round = ({ step, step_iteration = 1, step_attempt = 1 }: WorkContext) =>
  [
    step_iteration > 1 ? `${step} ${step_iteration}` : '',
    step_attempt > 1 ? `attempt ${step_attempt}` : '',
  ].filter(Boolean);

const executionLabel = (context: WorkContext) =>
  [
    `${ICONS[context.role ?? ''] ?? '⚙️'} ${who(context)}`,
    ...round(context),
  ].join(' · ');

/** Turns an observation of an execution into a span of its trace. */
export function executionSpan(
  { id, parentId, ...observation }: Observation,
  executionId: string,
  context: WorkContext,
  source: TelemetrySpan['source'],
): TelemetrySpan {
  const traceId = executionTraceId(executionId);
  const traceName = executionLabel(context);
  return {
    ...observation,
    ...(id === ROOT ? { label: traceName } : {}),
    traceId,
    spanId: spanIdOf(traceId, id),
    ...(id === ROOT
      ? {}
      : { parentSpanId: spanIdOf(traceId, parentId ?? ROOT) }),
    traceName,
    source,
    context,
  };
}

/** A single Ranch Foreman operation on a task: its own trace, with the steps below it. */
export function operationSpans(
  root: Omit<Observation, 'id' | 'parentId' | 'kind'>,
  steps: Observation[],
  context: WorkContext,
): TelemetrySpan[] {
  const traceId = randomBytes(16).toString('hex');
  const common = {
    traceId,
    traceName: root.label ?? root.name,
    source: 'capy-core' as const,
    context,
  };
  const rootId = spanIdOf(traceId, ROOT);
  return [
    { ...common, ...root, kind: 'span', spanId: rootId },
    ...steps.map(({ id, parentId, ...step }) => ({
      ...common,
      ...step,
      spanId: spanIdOf(traceId, id),
      parentSpanId: parentId ? spanIdOf(traceId, parentId) : rootId,
    })),
  ];
}

/** Leaves out what is not there, so that the rest is easy to read. */
const compact = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).filter(([, v]) => v !== null && v !== undefined),
  );

const section = (title: string, text?: string | null) =>
  text ? `## ${title}\n\n${text}` : undefined;

const document = (...parts: Array<string | undefined>) =>
  parts.filter(Boolean).join('\n\n');

/** The assignment as the people wrote it. */
function brief(board: View, taskId: string) {
  const task = board.tasks.find(t => t.id === taskId);
  const goal = board.goals.find(n => n.id === task?.goalId);
  return document(
    task && `# ${task.title}`,
    task?.description,
    section(`Goal: ${goal?.title}`, goal?.description),
  );
}

const stepOf = (board: View, e?: BoardExecution) =>
  board.steps?.find(s => s.id === e?.stepId);

/** Whether the attempt responds to feedback, whatever its step is called. */
function isFollowUp(board: View, e: BoardExecution) {
  const step = stepOf(board, e);
  return !!step && definitionOf(board, step).order === 'fix';
}

function executionInput(board: View, taskId: string, e: BoardExecution) {
  const pr = board.tasks.find(t => t.id === taskId)?.pr;
  return document(
    e.revision
      ? `**Review of ${pr ? `PR #${pr.number}, ` : ''}commit ${e.revision}**`
      : undefined,
    brief(board, taskId),
    section(
      'Requested changes',
      board.causes
        ?.filter(c => c.stepId && c.stepId === e.stepId && !c.withdrawnAt)
        .map(c => `**${c.author ?? c.source}:** ${c.content}`)
        .join('\n\n'),
    ),
  );
}

function executionOutput(
  board: View,
  taskId: string,
  e: BoardExecution,
  summary?: string,
) {
  const pr = board.tasks.find(t => t.id === taskId)?.pr;
  return document(
    summary,
    [
      `**Result:** ${e.state}`,
      e.error && `**Error:** ${e.error}`,
      e.refusalReason && `**Refused:** ${e.refusalReason}`,
      pr && `**Pull request:** #${pr.number} ${pr.url} at ${pr.sha}`,
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

const stateOf = (task: Task) => ({
  status: task.status,
  status_reason: task.statusReason,
  waiting_on: task.waitingOn,
  outcome: task.outcome,
  pull_request: task.pr,
  refusal_reason: task.refusalReason,
  review: task.review,
});

/** Whether the Git provider showed something new about the pull request. */
const observed = (before: Task | undefined, after: Task) =>
  JSON.stringify([before?.pr, before?.review]) !==
  JSON.stringify([after.pr, after.review]);

/** What an execution waits for itself; anything else stops the work. */
const PAUSES = ['question', 'permission', 'quota', 'retry'];
/** Technical trouble, marked as such on the span. */
const STUCK = ['error', 'host_offline', 'quota', 'retry'];
const isPaused = (task: Task) => PAUSES.includes(task.statusReason ?? '');

type Change = {
  before?: Task;
  task: Task;
  events: BoardEvent[];
  context: WorkContext;
  /** The execution this command created. */
  startedId?: string;
  /** Whether the command ended an execution of the task. */
  ended: boolean;
};

const has = ({ events }: Change, kind: BoardEvent['kind']) =>
  events.some(e => e.kind === kind);

/** A pause of an execution, its end or a status of the Capy; no decision about the task. */
function partOfExecution(change: Change): boolean {
  const { before, task, events, startedId, ended } = change;
  if (!before || startedId || observed(before, task)) return false;
  if (has(change, 'human.decided') || has(change, 'assignment.ended')) {
    return false;
  }
  const moved = events.find(e => e.kind === 'task.status_changed');
  if (!moved) return events.length > 0;
  // The runner confirmed that the Capy works on the order it was given.
  if (before.statusReason === 'capy' && task.status === 'in_progress')
    return true;
  // The Capy finished; what came of it is a decision of its own.
  if (isPaused(task) || task.statusReason === 'result') return true;
  const held = isPaused(before) || STUCK.includes(before.statusReason ?? '');
  return (held || before.statusReason === 'decision') && !ended;
}

const readable = (status: string) => status.replace(/_/g, ' ');

/** The stable name and the label of a decision about a task. */
function decision(change: Change): { name: string; label: string } | undefined {
  const { before, task, events, context, startedId } = change;
  const pr = task.pr ? ` · #${task.pr.number}` : '';
  if (!before)
    return { name: 'foreman.accept_task', label: '📥 Task accepted' };
  const decided = events.find(e => e.kind === 'human.decided');
  if (decided) {
    const what = decided.data?.decision ?? decided.to;
    return {
      name: 'foreman.human_decision',
      label: `🧑 Human decision${what ? ` · ${readable(String(what))}` : ''}`,
    };
  }
  if (has(change, 'assignment.created')) {
    return { name: 'foreman.assign', label: `👤 ${who(context, ' assigned')}` };
  }
  if (
    task.status !== before.status ||
    task.statusReason !== before.statusReason
  ) {
    return {
      name: 'foreman.change_status',
      label: statusLabel(change, before),
    };
  }
  if (has(change, 'assignment.ended')) {
    return {
      name: 'foreman.end_assignment',
      label: `👋 ${who(context, ' released')}`,
    };
  }
  if (startedId) {
    return {
      name: 'foreman.start_execution',
      label: `▶️ ${who(context, ' continues')}`,
    };
  }
  if (observed(before, task)) {
    return {
      name: 'foreman.update_pull_request',
      label: `🔄 Pull request updated${pr}`,
    };
  }
  return events.length
    ? {
        name: 'foreman.change_capy_status',
        label: `Capy status · ${who(context)}`,
      }
    : undefined;
}

const STEPS: Record<string, string> = {
  implement: 'Implementation',
  review: 'Review',
  fix: 'Fixes',
};

function statusLabel({ task, events }: Change, before: Task): string {
  const opened = events.find(e => e.kind === 'step.opened')?.data;
  const pr = task.pr ? ` · #${task.pr.number}` : '';
  switch (task.status) {
    case 'ready':
      return '🎟 Waiting for a place';
    case 'waiting':
      if (task.statusReason !== 'capy')
        return `⏸ Waiting · ${readable(task.statusReason ?? 'unknown')}${pr}`;
      if (!before.pr && task.pr) return `🔀 Pull request opened${pr}`;
      if (opened?.step === 'fix') return `↩️ Returned to DEV${pr}`;
      return `📋 ${STEPS[String(opened?.step)] ?? 'Step'} ready${pr}`;
    case 'needs_human':
      switch (task.statusReason) {
        case 'pr_review':
          return `⏳ Awaiting human review${pr}`;
        case 'merge':
          return `✅ Review approved${pr}`;
        case 'error':
          return `⛔ Failure needs a person${pr}`;
        case 'loop':
          return `🔁 Goes round, needs a person${pr}`;
        case 'decision':
          return `🧑 Needs a decision${pr}`;
        default:
          return `⏳ Waiting for human${pr}`;
      }
    case 'in_progress':
      return `🛠 In progress`;
    case 'done':
      return task.outcome === 'no_change'
        ? '🏁 Task done · no change'
        : `🏁 Pull request merged${pr} · Task done`;
    case 'failed':
      return '❌ Task failed';
    case 'canceled':
      return task.statusReason === 'superseded'
        ? '🚫 Task replaced by another'
        : '🚫 Task canceled';
    default:
      return `Task ${readable(before.status)} → ${readable(task.status)}`;
  }
}

/** What the step responds to: ids only, the text is in the input. */
function causeIds(board: View, stepId?: string | null): Record<string, string> {
  const causes = board.causes?.filter(
    c => stepId && c.stepId === stepId && !c.withdrawnAt,
  );
  return causes?.length
    ? {
        causes: [
          ...new Set(causes.map(c => `${c.source}:${c.externalId}`)),
        ].join(','),
      }
    : {};
}

/**
 * Whether a person did what the workflow expects of people, or had to repair
 * it. The two are counted apart.
 */
const intervention = (events: BoardEvent[]): Record<string, string> => {
  const decided = events.find(e => e.kind === 'human.decided');
  return decided
    ? {
        intervention: decided.data?.decision === 'retry' ? 'repair' : 'planned',
      }
    : {};
};

/** The spans of one written command: finished executions and decisions on tasks. */
export function commitSpans(commit: Commit): TelemetrySpan[] {
  const { board, changes } = commit;
  const view: View = {
    goals: latest(changes.goals, board.goals),
    tasks: latest(changes.tasks, board.tasks),
    assignments: latest(changes.assignments, board.assignments),
    capies: latest(changes.capies, board.capies),
    executions: latest(changes.executions, board.executions),
    runs: latest(changes.runs, board.runs),
    steps: latest(changes.steps, board.steps),
    causes: latest(changes.causes, board.causes),
  };
  const spans: TelemetrySpan[] = [];
  const started = new Map<string, string>();
  const ended = new Set<string>();

  for (const execution of changes.executions ?? []) {
    const before = board.executions?.find(e => e.id === execution.id);
    const context = contextOf(view, { executionId: execution.id });
    if (!context) continue;
    if (!before) started.set(context.task_id, execution.id);
    if (!execution.endedAt || before?.endedAt) continue;
    ended.add(context.task_id);
    const start = execution.startedAt.getTime();
    spans.push(
      executionSpan(
        {
          id: ROOT,
          kind: 'span',
          name: 'execution',
          start,
          end: Math.max(start, execution.endedAt.getTime()),
          ...(execution.state === 'failed' ? { status: 'error' as const } : {}),
          ...(execution.state === 'interrupted'
            ? { status: 'interrupted' as const }
            : {}),
          input: executionInput(view, context.task_id, execution),
          output: executionOutput(
            view,
            context.task_id,
            execution,
            commit.summary,
          ),
          ...(execution.error ? { error: execution.error } : {}),
          attributes: {
            outcome: execution.state,
            started: before?.state !== 'pending',
            follow_up: isFollowUp(view, execution),
            refused: !!execution.refusalReason,
            ...causeIds(view, execution.stepId),
            ...(execution.revision ? { revision: execution.revision } : {}),
          },
        },
        execution.id,
        context,
        'capy-core',
      ),
    );
  }

  for (const task of changes.tasks) {
    const events = changes.events.filter(
      e => e.item.kind === 'task' && e.item.id === task.id,
    );
    const startedId = started.get(task.id);
    const stepId = events
      .map(e => e.data?.stepId)
      .filter((id): id is string => typeof id === 'string')
      .at(-1);
    const assignmentId = events
      .map(e => {
        const capy = view.capies.find(c => c.capyId === e.data?.capyId);
        const step = view.steps?.find(x => x.id === e.data?.stepId);
        return e.data?.assignmentId ?? capy?.assignmentId ?? step?.assignmentId;
      })
      .find((id): id is string => typeof id === 'string');
    const context = contextOf(view, {
      taskId: task.id,
      assignmentId,
      executionId: startedId,
      stepId,
    });
    if (!context) continue;
    const change: Change = {
      before: board.tasks.find(t => t.id === task.id),
      task,
      events,
      context,
      startedId,
      ended: ended.has(task.id),
    };
    const executionId = lastExecution(view, assignmentId)?.id;
    if (executionId && partOfExecution(change)) {
      spans.push(statusEvent(events, commit, executionId, context));
      continue;
    }
    const what = decision(change);
    if (what) spans.push(...decisionSpans(change, what, commit, view));
  }
  return spans;
}

function lastExecution(view: View, assignmentId?: string) {
  return view.executions
    ?.filter(e => e.assignmentId === assignmentId)
    .reduce<BoardExecution | undefined>(
      (last, e) => (last && last.startedAt >= e.startedAt ? last : e),
      undefined,
    );
}

/**
 * A change of a status during an execution: a detail, which views may hide.
 * The status of the task follows the one of the Capy, so it speaks for both.
 */
const SUBJECTS: Record<string, string> = { capy: 'Capy', step: 'Step' };

function statusEvent(
  events: BoardEvent[],
  commit: Commit,
  executionId: string,
  context: WorkContext,
): TelemetrySpan {
  const { kind, from, to, actor } =
    events.find(e => e.kind === 'task.status_changed') ?? events[0];
  const subject = SUBJECTS[kind.split('.')[0]] ?? 'Task';
  return executionSpan(
    {
      id: `status:${commit.finishedAt}:${kind}:${to}`,
      kind: 'event',
      debug: true,
      name: kind,
      label: `${subject} ${readable(from ?? '?')} → ${readable(to ?? '?')}`,
      start: commit.finishedAt,
      end: commit.finishedAt,
      input: { status: from },
      output: {
        status: to,
        events: events.map(e =>
          compact({ kind: e.kind, from: e.from, to: e.to, data: e.data }),
        ),
      },
      attributes: { actor: actor.kind },
    },
    executionId,
    { ...context, execution_id: executionId },
    'capy-core',
  );
}

function decisionSpans(
  { before, task, events, context, startedId }: Change,
  { name, label }: { name: string; label: string },
  commit: Commit,
  view: View,
): TelemetrySpan[] {
  const steps = commit.steps ?? [];
  const plan = before
    ? undefined
    : commit.changes.events.find(e => e.kind === 'goal.accepted');
  const actor =
    plan?.actor ?? events.find(e => e.kind !== 'capy.status_changed')?.actor;
  const execution = view.executions?.find(e => e.id === startedId);
  return operationSpans(
    {
      name,
      label,
      start: Math.min(
        commit.submittedAt,
        ...steps.map(s => s.start),
        // Both may fall in one millisecond; the decision is listed first.
        ...(execution ? [execution.startedAt.getTime() - 1] : []),
      ),
      end: commit.finishedAt,
      ...(STUCK.includes(task.statusReason ?? '')
        ? { status: 'interrupted' as const }
        : {}),
      input: before ? compact(stateOf(before)) : brief(view, task.id),
      output: compact({
        decision: label,
        decided_by: actor,
        ...stateOf(task),
        execution: execution && compact({ ...execution }),
        events: [...(plan ? [plan] : []), ...events].map(
          ({ kind, actor: by, from, to, data }) =>
            compact({ kind, actor: by, from, to, data }),
        ),
      }),
      attributes: {
        actor: actor?.kind ?? 'foreman',
        events: events.map(e => e.kind).join(','),
        queue_ms: commit.startedAt - commit.submittedAt,
        task_status: task.status,
        ...(before ? { from_status: before.status } : {}),
        ...(task.statusReason ? { status_reason: task.statusReason } : {}),
        ...(task.outcome ? { outcome: task.outcome } : {}),
        ...intervention(events),
        ...causeIds(view, context.step_id),
      },
    },
    steps,
    context,
  );
}

import {
  Assignment,
  Herd,
  Host,
  HostRegistration,
  Board,
  BoardEffect,
  Capy,
  CapyStatus,
  ItemKind,
  Goal,
  Outcome,
  Role,
  StatusReason,
  Task,
  TaskStatus,
  WaitingOn,
  WaitingReason,
  WorkflowLayout,
} from '../domain';
import {
  readWorkflow,
  type WorkflowDefinition,
} from '../domain/workflow/definition';
import type {
  Signal,
  StepCause,
  WorkflowRun,
  WorkflowStep,
} from '../domain/workflow/types';
import type { Knex } from 'knex';

const date = (value: unknown): Date =>
  new Date(value as string | number | Date);
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);

/** One entry of the activity log of a task or goal. */
export type BoardEventRecord = {
  id: number;
  itemKind: ItemKind;
  itemId: string;
  version: number | null;
  kind: string;
  actor: { kind: string; id: string | null };
  from: string | null;
  to: string | null;
  data: Record<string, unknown>;
  createdAt: Date;
};

type Row = Record<string, any>;

function goalFromRow(row: Row): Goal {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    supersededBy: row.superseded_by,
    version: row.version,
  };
}

export async function readGoal(
  knex: Knex,
  goalId: string,
): Promise<Goal | undefined> {
  const row = await knex<Row>('board_goals').where({ id: goalId }).first();
  return row && goalFromRow(row);
}

/**
 * Loads the whole board. Large boards should load
 * only the slice a command needs once the board is large.
 */
export async function readBoard(knex: Knex): Promise<Board> {
  return knex.transaction(trx => readSnapshot(trx));
}

export async function readSnapshot(
  knex: Knex | Knex.Transaction,
): Promise<Board> {
  return (await loadSnapshot(knex)).board;
}

/** Task summaries and counts use the same rows, including their update times. */
export function readOverviewBoard(knex: Knex) {
  return knex.transaction(async trx => {
    const { board, tasks } = await loadSnapshot(trx);
    const activity = tasks
      .map(row => ({
        id: row.id,
        title: row.title,
        repo: row.repo,
        status: row.status,
        updatedAt: date(row.updated_at).toISOString(),
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { board, activity };
  });
}

/** Versions never change, so each is parsed once and stays the same object. */
const parsedWorkflows = new Map<string, WorkflowDefinition>();

function storedWorkflow(json: string): WorkflowDefinition {
  let workflow = parsedWorkflows.get(json);
  if (!workflow) {
    workflow = readWorkflow(JSON.parse(json));
    parsedWorkflows.set(json, workflow);
  }
  return workflow;
}

async function loadSnapshot(knex: Knex | Knex.Transaction) {
  const [
    goals,
    tasks,
    dependencies,
    assignments,
    capies,
    executions,
    steps,
    causes,
    workflows,
    runs,
    places,
    signals,
  ] = await Promise.all([
    knex<Row>('board_goals').select(),
    knex<Row>('board_tasks').select(),
    knex<Row>('board_dependencies').select(),
    knex<Row>('board_assignments').select(),
    knex<Row>('board_capies').select(),
    knex<Row>('board_executions').orderBy('started_at'),
    knex<Row>('board_steps').orderBy(['task_id', 'sequence']),
    knex<Row>('board_step_causes').orderBy('observed_at'),
    knex<Row>('board_workflows')
      .select('id', 'version', 'definition', 'published_by')
      .orderBy(['id', 'version']),
    knex<Row>('board_runs').orderBy(['task_id', 'number']),
    knex<Row>('board_workflow_places').select(
      'workflow_id',
      'deleted_at',
      'current_version',
    ),
    knex<Row>('board_signals').orderBy('received_at'),
  ]);
  const definitions = new Map(
    workflows.map(r => [`${r.id}@${r.version}`, storedWorkflow(r.definition)]),
  );
  // The last version of each, as they come in order.
  const published = new Map(
    workflows
      .filter(r => r.published_by)
      .map(r => [r.id, storedWorkflow(r.definition)]),
  );
  // People may have gone back to another one.
  for (const { workflow_id: id, current_version: version } of places) {
    const picked = version && definitions.get(`${id}@${version}`);
    if (picked) published.set(id, picked);
  }
  const board: Board = {
    workflows: [...published.values()],
    deletedWorkflows: places.filter(r => r.deleted_at).map(r => r.workflow_id),
    runs: runs.map(
      (r): WorkflowRun => ({
        id: r.id,
        taskId: r.task_id,
        number: r.number,
        workflow: definitions.get(`${r.workflow_id}@${r.workflow_version}`)!,
        state: r.state,
        startedAt: date(r.started_at),
        endedAt: dateOrNull(r.ended_at),
        endReason: r.end_reason,
        ...(r.pull_request ? { pullRequest: JSON.parse(r.pull_request) } : {}),
        ...(r.cleanup ? { cleanup: r.cleanup } : {}),
        ...(r.source ? { source: JSON.parse(r.source) } : {}),
        ...(r.signals ? { signals: JSON.parse(r.signals) } : {}),
      }),
    ),
    signals: signals.map(
      (r): Signal => ({
        runId: r.run_id,
        block: r.block,
        round: r.round,
        value: JSON.parse(r.value),
        receivedAt: date(r.received_at),
      }),
    ),
    steps: steps.map(
      (r): WorkflowStep => ({
        id: r.id,
        taskId: r.task_id,
        runId: r.run_id,
        definition: r.definition,
        sequence: r.sequence,
        iteration: r.iteration,
        state: r.state,
        problem: r.problem,
        problemDetail: r.problem_detail,
        input: JSON.parse(r.input),
        output: r.output ? JSON.parse(r.output) : null,
        variables: r.variables ? JSON.parse(r.variables) : null,
        allowedAt: dateOrNull(r.allowed_at),
        ...(r.raised ? { raised: r.raised } : {}),
        question: r.question,
        action: r.action ? JSON.parse(r.action) : null,
        assignmentId: r.assignment_id,
        evidence: r.evidence ? JSON.parse(r.evidence) : null,
        readyAt: date(r.ready_at),
        sealedAt: dateOrNull(r.sealed_at),
        startedAt: dateOrNull(r.started_at),
        endedAt: dateOrNull(r.ended_at),
        endReason: r.end_reason,
      }),
    ),
    causes: causes.map(
      (r): StepCause => ({
        taskId: r.task_id,
        runId: r.run_id,
        source: r.source,
        scope: r.scope,
        externalId: r.external_id,
        stepId: r.step_id,
        author: r.author,
        content: r.content,
        revision: r.revision,
        observedAt: date(r.observed_at),
        withdrawnAt: dateOrNull(r.withdrawn_at),
      }),
    ),
    executions: executions.map(r => ({
      id: r.id,
      assignmentId: r.assignment_id,
      ...(r.step_id ? { stepId: r.step_id, prompt: r.prompt } : {}),
      state: r.state,
      revision: r.revision,
      error: r.error,
      startedAt: date(r.started_at),
      endedAt: dateOrNull(r.ended_at),
      ...(r.refusal_reason ? { refusalReason: r.refusal_reason } : {}),
      ...(r.answer ? { answer: r.answer } : {}),
      ...(r.usage ? { usage: JSON.parse(r.usage) } : {}),
      ...(r.stopped ? { stopped: r.stopped } : {}),
    })),
    goals: goals.map(goalFromRow),
    tasks: tasks.map(
      (r): Task => ({
        id: r.id,
        goalId: r.goal_id,
        title: r.title,
        description: r.description,
        repo: r.repo,
        baseBranch: r.base_branch,
        ...(r.workflow_id ? { workflowId: r.workflow_id } : {}),
        ...(r.review_snapshot ? { review: JSON.parse(r.review_snapshot) } : {}),
        ...(r.refusal_reason ? { refusalReason: r.refusal_reason } : {}),
        ...(r.pull_request ? { pr: JSON.parse(r.pull_request) } : {}),
        status: r.status as TaskStatus,
        statusReason: r.status_reason as StatusReason | null,
        waitingOn: r.waiting_on as WaitingOn | null,
        outcome: r.outcome as Outcome | null,
        supersededBy: r.superseded_by,
        version: r.version,
      }),
    ),
    dependencies: dependencies.map(r => ({
      dependent: { kind: r.dependent_kind, id: r.dependent_id },
      prerequisite: { kind: r.prerequisite_kind, id: r.prerequisite_id },
    })),
    assignments: assignments.map(
      (r): Assignment => ({
        id: r.id,
        taskId: r.task_id,
        role: r.role as Role,
        herd: r.herd,
        startedAt: date(r.started_at),
        endedAt: dateOrNull(r.ended_at),
        endReason: r.end_reason,
      }),
    ),
    capies: capies.map(
      (r): Capy => ({
        capyId: r.capy_id,
        assignmentId: r.assignment_id,
        name: r.name,
        herd: r.herd,
        host: r.host,
        status: r.status as CapyStatus,
        waitingFor: r.waiting_for as WaitingReason | null,
        statusChangedAt: date(r.status_changed_at),
        acceptedAt: dateOrNull(r.accepted_at),
        retiredAt: dateOrNull(r.retired_at),
      }),
    ),
  };
  return { board, tasks };
}

/** The activity log of one task or goal, oldest first. */
export async function listEvents(
  knex: Knex | Knex.Transaction,
  item: {
    kind: ItemKind;
    id: string;
  },
): Promise<BoardEventRecord[]> {
  const rows = await knex<Row>('board_task_events')
    .where({ item_kind: item.kind, item_id: item.id })
    .orderBy('id');
  return rows.map(r => ({
    id: r.id,
    itemKind: r.item_kind as ItemKind,
    itemId: r.item_id,
    version: r.version ?? null,
    kind: r.kind,
    actor: { kind: r.actor_kind, id: r.actor_id ?? null },
    from: r.from_status ?? null,
    to: r.to_status ?? null,
    data: r.data ? JSON.parse(r.data) : {},
    createdAt: date(r.created_at),
  }));
}

export async function pendingEffects(knex: Knex | Knex.Transaction) {
  const rows = await knex<Row>('board_effects')
    .whereNull('completed_at')
    .orderBy('id');
  return rows.map(r => ({
    id: Number(r.id),
    version: Number(r.version),
    effect: JSON.parse(r.payload) as BoardEffect,
  }));
}

const hostOf = (r: Row): Host => ({
  name: r.name,
  enabled: Boolean(r.enabled),
  registration: JSON.parse(r.registration) as HostRegistration,
  registeredAt: date(r.registered_at),
  lastHeartbeatAt: dateOrNull(r.last_heartbeat_at),
});

const herdOf = (r: Row): Herd => ({
  name: r.name,
  enabled: Boolean(r.enabled),
  host: r.host,
  ...(r.description ? { description: r.description } : {}),
  ...(r.skills ? { skills: JSON.parse(r.skills) } : {}),
  tool: r.tool,
  model: r.model ?? null,
  // The existing database column stores only manually assigned herd tags.
  tags: JSON.parse(r.capabilities),
  role: r.role,
  maxCapies: Number(r.max_capies),
  maxConcurrency: Number(r.max_concurrency),
  withdrawnAt: dateOrNull(r.withdrawn_at),
});

export async function readHosts(
  knex: Knex | Knex.Transaction,
): Promise<Host[]> {
  return (await knex<Row>('hosts').orderBy('name')).map(hostOf);
}

export async function readHost(
  knex: Knex | Knex.Transaction,
  name: string,
): Promise<Host | undefined> {
  const row = await knex<Row>('hosts').where({ name }).first();
  return row && hostOf(row);
}

export async function readHerds(
  knex: Knex | Knex.Transaction,
): Promise<Herd[]> {
  return (await knex<Row>('herds').orderBy('name')).map(herdOf);
}

export async function readHerd(
  knex: Knex | Knex.Transaction,
  name: string,
): Promise<Herd | undefined> {
  const row = await knex<Row>('herds').where({ name }).first();
  return row && herdOf(row);
}

/** All herds of a host, withdrawn ones included. */
export async function readHerdsOfHost(
  knex: Knex | Knex.Transaction,
  host: string,
): Promise<Herd[]> {
  return (await knex<Row>('herds').where({ host }).orderBy('name')).map(herdOf);
}

export { getEscalation, listEscalations } from './escalations';

/** Null when nobody has moved the blocks of that version. */
export async function readLayout(
  knex: Knex,
  { id, version }: Pick<WorkflowDefinition, 'id' | 'version'>,
): Promise<WorkflowLayout | null> {
  const row = await knex('board_workflows')
    .where({ id, version })
    .first('layout');
  return row?.layout ? JSON.parse(row.layout) : null;
}

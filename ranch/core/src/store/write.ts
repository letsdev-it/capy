import {
  BoardChanges,
  BoardEvent,
  Herd,
  HostRegistration,
  ItemKind,
  STATUS_CATEGORY,
  type WorkflowDefinition,
} from '../domain';
import type { Knex } from 'knex';
import { cancelEscalations } from './escalations';

export { saveEscalation } from './escalations';

/** A write built on a version of a task or goal that is no longer current. */
export class BoardConflictError extends Error {
  constructor(
    readonly item: { kind: ItemKind; id: string },
    readonly expectedVersion: number,
  ) {
    super(`${item.kind} ${item.id} is no longer at version ${expectedVersion}`);
    this.name = 'BoardConflictError';
  }
}

type Row = Record<string, any>;

/**
 * Writes the changes of one command in one transaction. A task or goal
 * that exists is updated only from the version before the change; if it
 * moved meanwhile, nothing is written and `BoardConflictError` is thrown.
 */
export async function applyChanges(
  knex: Knex,
  changes: BoardChanges,
  now: Date = new Date(),
  afterWrite?: (trx: Knex.Transaction) => Promise<void>,
): Promise<void> {
  const effects = changes.effects ?? [];
  if (
    !afterWrite &&
    !effects.length &&
    !Object.values(changes).some(rows => rows?.length)
  )
    return;
  await knex.transaction(async trx => {
    for (const goal of changes.goals) {
      const row = {
        title: goal.title,
        description: goal.description,
        status: goal.status,
        superseded_by: goal.supersededBy,
        version: goal.version,
        updated_at: now,
      };
      await upsertVersioned(trx, 'board_goals', 'goal', goal, row, {
        id: goal.id,
        created_at: now,
      });
    }
    for (const task of changes.tasks) {
      const row = {
        goal_id: task.goalId,
        title: task.title,
        description: task.description,
        repo: task.repo,
        base_branch: task.baseBranch,
        workflow_id: task.workflowId ?? null,
        review_snapshot: task.review ? JSON.stringify(task.review) : null,
        refusal_reason: task.refusalReason ?? null,
        pull_request: task.pr ? JSON.stringify(task.pr) : null,
        category: STATUS_CATEGORY[task.status],
        status: task.status,
        status_reason: task.statusReason,
        waiting_on: task.waitingOn ?? null,
        outcome: task.outcome,
        superseded_by: task.supersededBy,
        version: task.version,
        updated_at: now,
      };
      await upsertVersioned(trx, 'board_tasks', 'task', task, row, {
        id: task.id,
        created_at: now,
      });
    }
    for (const d of changes.dependencies) {
      await trx('board_dependencies').insert({
        dependent_kind: d.dependent.kind,
        dependent_id: d.dependent.id,
        prerequisite_kind: d.prerequisite.kind,
        prerequisite_id: d.prerequisite.id,
      });
    }
    for (const a of changes.assignments) {
      const row = {
        task_id: a.taskId,
        role: a.role,
        herd: a.herd,
        started_at: a.startedAt,
        ended_at: a.endedAt,
        end_reason: a.endReason,
      };
      await upsert(trx, 'board_assignments', 'id', a.id, row);
    }
    for (const c of changes.capies) {
      const row = {
        assignment_id: c.assignmentId,
        name: c.name,
        herd: c.herd,
        host: c.host,
        status: c.status,
        waiting_for: c.waitingFor,
        status_changed_at: c.statusChangedAt,
        accepted_at: c.acceptedAt,
        retired_at: c.retiredAt,
      };
      await upsert(trx, 'board_capies', 'capy_id', c.capyId, row);
    }
    for (const r of changes.runs ?? []) {
      await keepWorkflow(trx, r.workflow, now);
      await upsert(trx, 'board_runs', 'id', r.id, {
        task_id: r.taskId,
        number: r.number,
        workflow_id: r.workflow.id,
        workflow_version: r.workflow.version,
        state: r.state,
        started_at: r.startedAt,
        ended_at: r.endedAt,
        end_reason: r.endReason,
        pull_request: r.pullRequest ? JSON.stringify(r.pullRequest) : null,
        cleanup: r.cleanup ?? null,
        source: r.source ? JSON.stringify(r.source) : null,
        signals: r.signals ? JSON.stringify(r.signals) : null,
      });
    }
    for (const s of changes.signals ?? []) {
      await trx('board_signals').insert({
        run_id: s.runId,
        block: s.block,
        round: s.round,
        value: JSON.stringify(s.value),
        received_at: s.receivedAt,
      });
    }
    for (const s of changes.steps ?? []) {
      await upsert(trx, 'board_steps', 'id', s.id, {
        task_id: s.taskId,
        run_id: s.runId,
        definition: s.definition,
        sequence: s.sequence,
        iteration: s.iteration,
        state: s.state,
        problem: s.problem,
        problem_detail: s.problemDetail,
        input: JSON.stringify(s.input),
        output: s.output && JSON.stringify(s.output),
        variables: s.variables ? JSON.stringify(s.variables) : null,
        allowed_at: s.allowedAt ?? null,
        raised: s.raised ?? null,
        question: s.question ?? null,
        action: s.action ? JSON.stringify(s.action) : null,
        assignment_id: s.assignmentId,
        evidence: s.evidence && JSON.stringify(s.evidence),
        ready_at: s.readyAt,
        sealed_at: s.sealedAt,
        started_at: s.startedAt,
        ended_at: s.endedAt,
        end_reason: s.endReason,
      });
    }
    for (const c of changes.causes ?? []) {
      await trx('board_step_causes')
        .insert({
          task_id: c.taskId,
          run_id: c.runId,
          source: c.source,
          scope: c.scope,
          external_id: c.externalId,
          step_id: c.stepId,
          author: c.author,
          content: c.content,
          revision: c.revision,
          observed_at: c.observedAt,
          withdrawn_at: c.withdrawnAt,
        })
        .onConflict(['task_id', 'source', 'scope', 'external_id'])
        .merge();
    }
    for (const e of changes.executions ?? []) {
      await upsert(trx, 'board_executions', 'id', e.id, {
        assignment_id: e.assignmentId,
        step_id: e.stepId ?? null,
        prompt: e.prompt ?? null,
        state: e.state,
        revision: e.revision,
        error: e.error,
        started_at: e.startedAt,
        ended_at: e.endedAt,
        refusal_reason: e.refusalReason ?? null,
        answer: e.answer ?? null,
        usage: e.usage ? JSON.stringify(e.usage) : null,
        stopped: e.stopped ?? null,
      });
    }
    await cancelEscalations(
      trx,
      {
        assignmentIds: changes.assignments
          .filter(a => a.endedAt)
          .map(a => a.id),
        executionIds: (changes.executions ?? [])
          .filter(e => e.endedAt)
          .map(e => e.id),
      },
      now,
    );
    for (const effect of effects) {
      const task = changes.tasks.find(t => t.id === effect.taskId)!;
      await trx('board_effects').insert({
        task_id: task.id,
        version: task.version,
        payload: JSON.stringify(effect),
      });
    }
    for (const event of changes.events) {
      await trx('board_task_events').insert(eventRow(event, changes, now));
    }
    await afterWrite?.(trx);
  });
}

/** Stores a version of a workflow once; the same version cannot change. */
async function keepWorkflow(
  trx: Knex.Transaction,
  workflow: WorkflowDefinition,
  now: Date,
) {
  const { id, version } = workflow;
  const definition = JSON.stringify(workflow);
  await trx('board_workflows')
    .insert({ id, version, definition, created_at: now })
    .onConflict(['id', 'version'])
    .ignore();
  const stored = await trx('board_workflows')
    .where({ id, version })
    .first('definition');
  if (stored.definition !== definition) {
    throw new Error(
      `Workflow ${id} changed without a new version; runs already use version ${version}`,
    );
  }
}

async function upsertVersioned(
  trx: Knex.Transaction,
  table: string,
  kind: ItemKind,
  item: { id: string; version: number },
  row: Row,
  insertOnly: Row,
) {
  const existing = await trx(table).where({ id: item.id }).first('id');
  if (existing) {
    const updated = await trx(table)
      .where({ id: item.id, version: item.version - 1 })
      .update(row);
    if (updated === 0) {
      throw new BoardConflictError({ kind, id: item.id }, item.version - 1);
    }
    return;
  }
  if (item.version !== 1) {
    throw new Error(
      `New ${kind} ${item.id} must start at version 1, not ${item.version}`,
    );
  }
  await trx(table).insert({ ...insertOnly, ...row });
}

async function upsert(
  trx: Knex.Transaction,
  table: string,
  key: string,
  id: string,
  row: Row,
) {
  const existing = await trx(table)
    .where({ [key]: id })
    .first(key);
  if (existing) {
    await trx(table)
      .where({ [key]: id })
      .update(row);
  } else {
    await trx(table).insert({ [key]: id, ...row });
  }
}

function eventRow(event: BoardEvent, changes: BoardChanges, now: Date) {
  const changed =
    event.item.kind === 'task'
      ? changes.tasks.find(t => t.id === event.item.id)
      : changes.goals.find(n => n.id === event.item.id);
  return {
    item_kind: event.item.kind,
    item_id: event.item.id,
    version: changed?.version ?? null,
    kind: event.kind,
    actor_kind: event.actor.kind,
    actor_id: event.actor.id ?? null,
    from_status: event.from ?? null,
    to_status: event.to ?? null,
    data: JSON.stringify(event.data ?? {}),
    created_at: now,
  };
}

/**
 * Stores a registration of a host and its herds in one transaction. The
 * heartbeat time of an already known host and the dispatch switches of known
 * hosts and herds are kept.
 */
export async function saveRegistration(
  knex: Knex,
  host: string,
  registration: HostRegistration,
  herds: readonly Herd[],
  now: Date,
): Promise<void> {
  await knex.transaction(async trx => {
    await upsert(trx, 'hosts', 'name', host, {
      registration: JSON.stringify(registration),
      registered_at: now,
    });
    for (const h of herds) {
      await upsert(trx, 'herds', 'name', h.name, {
        host: h.host,
        description: h.description ?? null,
        skills: h.skills ? JSON.stringify(h.skills) : null,
        tool: h.tool,
        model: h.model,
        capabilities: JSON.stringify(h.tags),
        role: h.role,
        max_capies: h.maxCapies,
        max_concurrency: h.maxConcurrency,
        withdrawn_at: h.withdrawnAt,
        updated_at: now,
      });
    }
  });
}

/** Sets the dispatch switch of a registered host or herd. */
export async function saveEnabled(
  knex: Knex,
  kind: 'host' | 'herd',
  name: string,
  enabled: boolean,
): Promise<boolean> {
  const table = kind === 'host' ? 'hosts' : 'herds';
  const updated = await knex(table).where({ name }).update({ enabled });
  return updated > 0;
}

/** Records the time of a heartbeat of a registered host. */
export async function saveHeartbeat(
  knex: Knex,
  host: string,
  at: Date,
): Promise<void> {
  await knex('hosts').where({ name: host }).update({
    last_heartbeat_at: at,
  });
}

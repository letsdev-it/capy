import knex from 'knex';
import { join } from 'node:path';
import { migrate } from './migrate';
import { down as restoreLegacyNames } from './migrations/20261225000003_goals';
import { listEvents, pendingEffects, readBoard } from './read';
import { readLinks, sentReports } from './goalSources';
import { queuedSpans } from './telemetryOutbox';

const connect = () =>
  knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });

describe('migrate', () => {
  it('keeps the migration history of a database created by the old directory migrations', async () => {
    const db = connect();
    try {
      // legacyMigrations/ holds the files that used to live in
      // capy-backend/migrations, which created the existing databases.
      await db.migrate.latest({
        directory: join(__dirname, 'legacyMigrations'),
      });
      const before = await db('knex_migrations').orderBy('id');
      expect(before.map(r => r.name)).toEqual([
        '20261220000000_board.js',
        '20261220000001_board_runner.js',
        '20261220000002_board_reviews.js',
        '20261220000003_board_feedback.js',
        '20261220000004_board_review_context.js',
      ]);

      await migrate(db);

      // Only migrations newer than the old directory ones are added.
      const after = await db('knex_migrations').orderBy('id');
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.slice(before.length).map(r => r.name)).toEqual([
        '20261221000000_fleet.js',
        '20261221000001_fleet_herd_details.js',
        '20261221000002_integration_settings.js',
        '20261221000003_board_escalations.js',
        '20261222000000_fleet_enabled.js',
        '20261222000001_herd_role.js',
        '20261222000002_hosts_and_herds.js',
        '20261222000003_telemetry_outbox.js',
        '20261223000000_workflow_steps.js',
        '20261223000001_workflow_definitions.js',
        '20261223000002_answers.js',
        '20261223000003_restarts.js',
        '20261224000000_task_statuses.js',
        '20261224000001_step_variables.js',
        '20261224000002_step_questions.js',
        '20261224000003_step_actions.js',
        '20261224000004_workflow_drafts.js',
        '20261224000005_workflow_folders.js',
        '20261224000006_run_source.js',
        '20261224000007_current_version.js',
        '20261224000010_execution_usage.js',
        '20261224000011_signals.js',
        '20261224000012_notices.js',
        '20261225000001_need_sources.js',
        '20261225000002_role_names.js',
        '20261225000003_goals.js',
        '20261225000004_goal_requests.js',
      ]);
    } finally {
      await db.destroy();
    }
  });

  it('preserves the rest of the board schema from the old migrations', async () => {
    const legacy = connect();
    const fresh = connect();
    try {
      await legacy.migrate.latest({
        directory: join(__dirname, 'legacyMigrations'),
      });
      await migrate(fresh);
      // The tables of hosts and herds are new: the old migrations do not have them.
      const schema = (db: typeof legacy) =>
        db('sqlite_master')
          // SQLite assigns physical root pages according to table creation order.
          .select('name', 'type', 'tbl_name', 'sql')
          .whereNot('name', 'like', 'knex_%')
          .whereNotIn('tbl_name', [
            'hosts',
            'herds',
            'telemetry_outbox',
            'board_steps',
            'board_step_causes',
            'board_workflows',
            'board_workflow_drafts',
            'board_workflow_folders',
            'board_workflow_places',
            'board_runs',
            'board_signals',
            'board_notices',
            'board_goals',
            'board_goal_requests',
            'board_needs',
            'board_goal_sources',
            'board_source_reports',
            // Have more columns; compared below.
            'board_executions',
            'board_tasks',
          ])
          .whereNot('name', 'like', 'integration_settings%')
          .whereNot('tbl_name', 'like', 'integration_settings%')
          .whereNot('name', 'like', 'board_escalations%')
          .whereNot('tbl_name', 'like', 'board_escalations%')
          .orderBy('name');
      expect(await schema(fresh)).toEqual(await schema(legacy));
      const { step_id, prompt, answer, usage, stopped, ...executions } =
        await fresh('board_executions').columnInfo();
      expect(
        [step_id, prompt, answer, usage, stopped].every(c => c.nullable),
      ).toBe(true);
      expect(executions).toEqual(await legacy('board_executions').columnInfo());
      const { workflow_id, waiting_on, goal_id, ...tasks } = await fresh(
        'board_tasks',
      ).columnInfo();
      expect([workflow_id, waiting_on].every(c => c.nullable)).toBe(true);
      expect({ ...tasks, need_id: goal_id }).toEqual(
        await legacy('board_tasks').columnInfo(),
      );
      expect(await fresh('board_goals').columnInfo()).toEqual(
        await legacy('board_needs').columnInfo(),
      );
    } finally {
      await legacy.destroy();
      await fresh.destroy();
    }
  });

  it('upgrades existing goals, task dependencies, history and integration data', async () => {
    const db = connect();
    try {
      await migrate(db);
      await db.transaction(restoreLegacyNames);
      await db('knex_migrations')
        .where({ name: '20261225000003_goals.js' })
        .delete();

      const at = '2026-12-25T00:00:00.000Z';
      const timestamps = { created_at: at, updated_at: at };
      const oldId = 'need:existing';
      const title = 'The customer needs the original title';
      await db('board_needs').insert({
        id: oldId,
        title,
        description: 'Original request',
        version: 3,
        status: 'in_progress',
        ...timestamps,
      });
      await db('board_tasks').insert({
        id: 'existing-task',
        need_id: oldId,
        title: 'Existing task',
        description: 'Original task description',
        version: 2,
        status: 'waiting',
        category: 'in_progress',
        status_reason: 'dependency',
        waiting_on: `need:${oldId}`,
        ...timestamps,
      });
      await db('board_dependencies').insert({
        dependent_kind: 'task',
        dependent_id: 'existing-task',
        prerequisite_kind: 'need',
        prerequisite_id: oldId,
      });
      const data = { text: 'Previous plan included need:existing' };
      await db('board_task_events').insert({
        item_kind: 'need',
        item_id: oldId,
        kind: 'need.accepted',
        actor_kind: 'planner',
        data: JSON.stringify(data),
        created_at: at,
      });
      await db('board_effects').insert({
        task_id: 'existing-task',
        version: 2,
        payload: JSON.stringify({
          type: 'notify_planner',
          needId: oldId,
          taskId: 'existing-task',
          dependents: [{ kind: 'need', id: 'another-goal' }],
        }),
      });
      await db('board_need_sources').insert({
        need_id: oldId,
        source_id: 'linear-source',
        provider: 'linear',
        ref: 'ref-42',
        key: 'WEB-42',
        url: 'https://linear.app/acme/issue/WEB-42',
        task_id: 'existing-task',
        content: 'unchanged-digest',
        created_at: at,
      });
      await db('board_source_reports').insert({
        need_id: oldId,
        key: 'taken',
        sent_at: at,
      });
      const items = JSON.stringify([
        { id: 'linear-source', config: { label: 'capy-need' } },
      ]);
      await db('integration_settings').insert({
        id: 1,
        revision: 1,
        items,
        imported: '[]',
      });
      await db('telemetry_outbox').insert({
        span_key: 'existing-span',
        payload: JSON.stringify({
          context: {
            need_id: oldId,
            need_title: title,
            task_id: 'existing-task',
          },
          input: { need_id: 'original prompt data' },
        }),
        created_at: at,
      });

      await migrate(db);
      await migrate(db);

      expect(await db.schema.hasTable('board_needs')).toBe(false);
      expect(await db.schema.hasTable('board_need_sources')).toBe(false);
      expect(await readBoard(db)).toMatchObject({
        goals: [{ id: oldId, title, version: 3, status: 'in_progress' }],
        tasks: [
          { id: 'existing-task', goalId: oldId, waitingOn: `goal:${oldId}` },
        ],
        dependencies: [
          {
            dependent: { kind: 'task', id: 'existing-task' },
            prerequisite: { kind: 'goal', id: oldId },
          },
        ],
      });
      expect(await listEvents(db, { kind: 'goal', id: oldId })).toMatchObject([
        { kind: 'goal.accepted', itemKind: 'goal', data },
      ]);
      expect(await pendingEffects(db)).toMatchObject([
        {
          effect: {
            goalId: oldId,
            dependents: [{ kind: 'goal', id: 'another-goal' }],
          },
        },
      ]);
      expect(await readLinks(db)).toMatchObject([
        { goalId: oldId, sourceId: 'linear-source', ref: 'ref-42' },
      ]);
      expect(await sentReports(db)).toEqual(new Set([`${oldId}/taken`]));
      expect(await db('integration_settings').first('items')).toEqual({
        items,
      });
      expect(await queuedSpans(db, 10)).toMatchObject([
        {
          span: {
            context: {
              goal_id: oldId,
              goal_title: title,
              task_id: 'existing-task',
            },
            input: { need_id: 'original prompt data' },
          },
        },
      ]);
    } finally {
      await db.destroy();
    }
  });
});

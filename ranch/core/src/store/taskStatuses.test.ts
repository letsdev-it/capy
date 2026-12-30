import knex from 'knex';
import { migrate } from './migrate';
import { down, up } from './migrations/20261224000000_task_statuses';

describe('migration of task statuses', () => {
  it('maps every old status and reason, and back', async () => {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    try {
      await migrate(db);
      await down(db);
      const old = [
        ['planned', null, 'not_started'],
        ['ready', null, 'not_started'],
        ['ready', null, 'not_started', 'run'],
        ['in_progress', null, 'in_progress', 'run'],
        ['in_human_review', null, 'in_progress', 'run'],
        ['approved', null, 'in_progress', 'run'],
        ['waiting_for_human', 'question', 'in_progress', 'run'],
        ['waiting_for_human', 'permission', 'in_progress', 'run'],
        ['waiting_for_human', 'decision', 'in_progress', 'run'],
        ['blocked', 'quota', 'in_progress', 'run'],
        ['blocked', 'retry', 'in_progress', 'run'],
        ['blocked', 'host_offline', 'in_progress', 'run'],
        ['blocked', 'error', 'in_progress', 'run'],
        ['done', null, 'completed'],
        ['canceled', null, 'canceled'],
        ['superseded', null, 'canceled'],
      ];
      const now = new Date();
      for (const [i, [status, reason, category, run]] of old.entries()) {
        await db('board_tasks').insert({
          id: `t${i}`,
          goal_id: 'n',
          title: 't',
          description: '',
          category,
          status,
          status_reason: reason,
          version: 1,
          created_at: now,
          updated_at: now,
        });
        if (run) {
          await db('board_runs').insert({
            id: `t${i}:run:1`,
            task_id: `t${i}`,
            number: 1,
            workflow_id: 'development',
            workflow_version: 1,
            state: 'running',
            started_at: now,
          });
        }
      }
      const read = async (...columns: string[]) =>
        (await db('board_tasks').orderByRaw('rowid')).map(r =>
          columns.map(c => r[c]),
        );

      await up(db);
      expect(
        await read('status', 'status_reason', 'category', 'waiting_on'),
      ).toEqual([
        ['planned', null, 'not_started', null],
        ['ready', null, 'not_started', null],
        ['waiting', 'capy', 'in_progress', null],
        ['in_progress', null, 'in_progress', null],
        ['needs_human', 'pr_review', 'in_progress', 'human:maintainer'],
        ['needs_human', 'merge', 'in_progress', 'human:maintainer'],
        ['needs_human', 'question', 'in_progress', 'human:operator'],
        ['needs_human', 'permission', 'in_progress', 'human:operator'],
        ['needs_human', 'decision', 'in_progress', 'human:operator'],
        ['waiting', 'quota', 'in_progress', null],
        ['waiting', 'retry', 'in_progress', null],
        ['waiting', 'host_offline', 'in_progress', null],
        ['needs_human', 'error', 'in_progress', 'human:operator'],
        ['done', null, 'completed', null],
        ['canceled', null, 'canceled', null],
        ['canceled', 'superseded', 'canceled', null],
      ]);

      await down(db);
      expect(await read('status', 'status_reason', 'category')).toEqual(
        old.map(row => row.slice(0, 3)),
      );
    } finally {
      await db.destroy();
    }
  });
});

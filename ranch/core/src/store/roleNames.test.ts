import knex from 'knex';
import { migrate } from './migrate';
import { down, up } from './migrations/20261225000002_role_names';

describe('migration of role names', () => {
  it('moves the ids of actors and the effect, and back', async () => {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    try {
      await migrate(db);
      const at = '2026-12-25T00:00:00.000Z';
      for (const actor of ['cpm', 'cem', 'human']) {
        await db('board_task_events').insert({
          item_kind: 'task',
          item_id: 't',
          kind: 'k',
          actor_kind: actor,
          data: '{"text":"cem"}',
          created_at: at,
        });
      }
      const events = JSON.stringify([
        { status: 'open', actor: 'capy-1', at },
        { status: 'assigned', actor: 'cem', at },
      ]);
      await db('board_escalations').insert({
        id: 'e',
        task_id: 't',
        capy_id: 'capy-1',
        assignment_id: 'a',
        execution_id: 'x',
        category: 'question',
        status: 'assigned',
        request_id: 'r',
        request: '{"title":"cem"}',
        created_at: at,
        target: 'human',
        version: 1,
        events,
      });
      const payload = JSON.stringify({ type: 'notify_cpm', taskId: 't' });
      await db('board_effects').insert({ task_id: 't', version: 1, payload });

      const read = async () => ({
        actors: await db('board_task_events').orderBy('id').pluck('actor_kind'),
        data: await db('board_task_events').distinct().pluck('data'),
        escalation: await db('board_escalations').first('events', 'request'),
        effects: await db('board_effects').pluck('payload'),
      });
      const before = await read();

      await up(db);
      expect(await read()).toEqual({
        actors: ['planner', 'foreman', 'human'],
        data: ['{"text":"cem"}'],
        escalation: {
          events: events.replace('"cem"', '"foreman"'),
          request: '{"title":"cem"}',
        },
        effects: [payload.replace('notify_cpm', 'notify_planner')],
      });

      await down(db);
      expect(await read()).toEqual(before);
    } finally {
      await db.destroy();
    }
  });
});

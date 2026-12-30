import type { Knex } from 'knex';
import type { Pull } from './types';
import type { GoalInput } from './service';

const table = 'spec_goal_links';
export type Link = Pick<
  GoalInput,
  'title' | 'path' | 'revision' | 'pullNumber'
> & { goalId: string };
export type LinkStore = {
  record: (entity: string, link: Link) => Promise<void>;
  list: (entity: string) => Promise<Link[]>;
};
export async function makeLinks(db: Knex): Promise<LinkStore> {
  if (!(await db.schema.hasTable(table))) {
    await db.schema.createTable(table, t => {
      t.text('goal_id').primary();
      t.text('entity').notNullable().index();
      t.text('payload').notNullable();
      t.timestamp('created_at').notNullable().defaultTo(db.fn.now());
    });
  }
  return {
    async record(entity, link) {
      await db(table)
        .insert({ goal_id: link.goalId, entity, payload: JSON.stringify(link) })
        .onConflict('goal_id')
        .ignore();
    },
    async list(entity) {
      const rows = await db(table)
        .select('payload')
        .where({ entity })
        .orderBy('created_at', 'desc');
      return rows.map(({ payload }) => JSON.parse(payload));
    },
  };
}
export function checkLinks(links: Link[], revision: string, pulls: Pull[]) {
  const byNumber = new Map(pulls.map(p => [p.number, p]));
  return links.map(link => {
    const pr = link.pullNumber ? byNumber.get(link.pullNumber) : undefined;
    const now = link.pullNumber ? pr?.revision : revision;
    let status: 'current' | 'unknown' | 'changed' = 'current';
    if (!now) status = 'unknown';
    else if (now !== link.revision || pr?.state === 'closed')
      status = 'changed';
    return { ...link, status } as const;
  });
}

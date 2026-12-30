import type { Knex } from 'knex';
import { markRead } from '../store/notices';

// What the API shows of it; only this layer writes.
export { readInbox } from '../store/notices';

/** Somebody has seen these results. */
export const readNotices = (knex: Knex, ids: readonly string[]) =>
  markRead(knex, ids);

import { createServer, type RequestListener, type Server } from 'node:http';
import knex, { Knex } from 'knex';
import type { HostRegistration, WorkflowDefinition } from './domain';
import { migrate } from './store/migrate';
import { insertVersion } from './store/workflows';

/** An in-memory SQLite database with the Capy tables. */
export async function memoryDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await migrate(db);
  return db;
}

/** New tasks follow this version, as if somebody had published it. */
export const publish = (db: Knex, workflow: WorkflowDefinition) =>
  insertVersion(db, workflow, {}, 'test', new Date());

export const registration = (
  herds: Array<{ name: string; role?: string }> = [{ name: 'herd' }],
): HostRegistration => ({
  host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
  herds: herds.map(h => ({
    name: h.name,
    tool: 'opencode',
    model: 'm',
    tags: [],
    role: h.role ?? 'developer',
    maxCapies: 4,
    maxConcurrency: 2,
  })),
});

const servers = new Set<Server>();

/**
 * An application on a port of its own, for supertest. Given only the
 * application, supertest listens on all addresses, and then another test
 * process may get the same port and answer instead.
 */
export async function serve(app: RequestListener): Promise<Server> {
  const server = createServer(app);
  servers.add(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

export async function closeServers(): Promise<void> {
  const open = [...servers];
  servers.clear();
  await Promise.all(
    open.map(server => {
      server.closeAllConnections();
      return new Promise(resolve => {
        server.close(resolve);
      });
    }),
  );
}

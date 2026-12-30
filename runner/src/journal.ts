import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Reported } from './adapters/opencodeTelemetry.ts';
import type { RunnerObservation, Usage } from './telemetry.ts';

/**
 * Local journal in SQLite: Capies with their sandbox and session, and
 * executions with their state. The centrala stays the source of truth for
 * assignments; the journal lets the runner resume after a restart or sleep.
 */

export type ExecutionState =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'interrupted'
  /** Was running when the runner stopped; resumes if the centrala still wants it. */
  | 'suspended';

/** Why the runner itself ended an execution. */
export type StopReason = 'stuck' | 'time' | 'budget';

/** What an execution has used so far. */
export type ExecutionUsage = {
  tokens: Usage;
  /** Left out when the tool did not report any price: missing is not zero. */
  costUsd?: number;
  /** Time of work, without waiting for people, quota and the provider. */
  workedMs: number;
};

export type CapyRecord = {
  capyId: string;
  name: string;
  herd: string;
  taskId: string;
  /** The assignment the Capy belongs to; one Capy per assignment. */
  assignmentId: string;
  sandbox: string;
  sessionId: string | null;
  boardReady?: true;
  retired: boolean;
  /** Set when the centrala ended the assignment; the data stays. */
  retiredAt: string | null;
};

export type ExecutionRecord = {
  id: string;
  capy: string;
  state: ExecutionState;
  error: string | null;
  stopped?: StopReason;
  usage?: ExecutionUsage;
};

export class Journal {
  readonly db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(
      dataDir === ':memory:' ? ':memory:' : join(dataDir, 'journal.sqlite'),
    );
    this.migrate();
    this.createTables();
    const columns = (this.db.prepare('PRAGMA table_info(capies)').all() as Array<{ name: string }>).map(c => c.name);
    if (!columns.includes('board')) this.db.exec('ALTER TABLE capies ADD COLUMN board INTEGER NOT NULL DEFAULT 0');
    if (!columns.includes('board_ready')) this.db.exec('ALTER TABLE capies ADD COLUMN board_ready INTEGER NOT NULL DEFAULT 0');
    const executions = (this.db.prepare('PRAGMA table_info(executions)').all() as Array<{ name: string }>).map(c => c.name);
    if (!executions.includes('stopped')) this.db.exec('ALTER TABLE executions ADD COLUMN stopped TEXT');
    if (!executions.includes('usage')) this.db.exec('ALTER TABLE executions ADD COLUMN usage TEXT');
    // A name is unique among the host's active board Capies, whatever the herd;
    // historical rows from before the board flow (board = 0) do not take part.
    this.db.exec(`
      DROP INDEX IF EXISTS active_capy_names;
      DROP INDEX IF EXISTS active_capy_host_names;
      CREATE UNIQUE INDEX IF NOT EXISTS active_board_capy_names ON capies(name) WHERE retired = 0 AND board = 1;
    `);
  }

  private createTables() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS capies (
        capy_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        herd TEXT NOT NULL,
        task_id TEXT NOT NULL,
        assignment_id TEXT,
        sandbox TEXT NOT NULL,
        session_id TEXT,
        retired INTEGER NOT NULL DEFAULT 0,
        retired_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS board_refusals (
        capy_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        herd TEXT NOT NULL,
        task_id TEXT NOT NULL,
        assignment_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS answered_requests (
        execution_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        request_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        PRIMARY KEY (execution_id, kind, request_id)
      );
      CREATE TABLE IF NOT EXISTS executions (
        id TEXT PRIMARY KEY,
        capy TEXT NOT NULL REFERENCES capies(capy_id),
        state TEXT NOT NULL,
        error TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE TABLE IF NOT EXISTS telemetry_outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS telemetry_open (
        execution_id TEXT NOT NULL,
        id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (execution_id, id)
      );
      CREATE TABLE IF NOT EXISTS telemetry_usage (
        session_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS telemetry_seen (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        at INTEGER NOT NULL
      );
    `);
  }

  /** Legacy journals: add the new columns; an old task is its own assignment. */
  private migrate() {
    const columns = (this.db.prepare(`PRAGMA table_info(capies)`).all() as Array<{ name: string }>).map(c => c.name);
    if (!columns.length || columns.includes('capy_id')) return;
    this.db.exec('BEGIN');
    try {
      if (!columns.includes('assignment_id')) this.db.exec(`ALTER TABLE capies ADD COLUMN assignment_id TEXT`);
      if (!columns.includes('retired_at')) this.db.exec(`ALTER TABLE capies ADD COLUMN retired_at TEXT`);
      const hasExecutions = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'executions'").get();
      if (hasExecutions) this.db.exec('ALTER TABLE executions RENAME TO legacy_executions');
      this.db.exec('ALTER TABLE capies RENAME TO legacy_capies');
      this.createTables();
      this.db.exec(`
        INSERT INTO capies (capy_id, name, herd, task_id, assignment_id, sandbox, session_id, retired, retired_at, created_at)
        SELECT name, name, herd, task_id, COALESCE(assignment_id, task_id), sandbox, session_id, retired, retired_at, created_at
        FROM legacy_capies
      `);
      if (hasExecutions) this.db.exec(`
        INSERT INTO executions (id, capy, state, error, started_at, ended_at)
        SELECT id, capy, state, error, started_at, ended_at FROM legacy_executions ORDER BY rowid;
        DROP TABLE legacy_executions;
      `);
      this.db.exec('DROP TABLE legacy_capies; COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** After a restart nothing is running yet: mark interrupted work as suspended. */
  suspendRunning() {
    this.db
      .prepare(`UPDATE executions SET state = 'suspended' WHERE state = 'running'`)
      .run();
  }

  /** Every Capy added is a board Capy. */
  addCapy(capy: Omit<CapyRecord, 'retired' | 'retiredAt'>) {
    this.db
      .prepare(
        `INSERT INTO capies (capy_id, name, herd, task_id, assignment_id, sandbox, session_id, board, board_ready, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(capy.capyId, capy.name, capy.herd, capy.taskId, capy.assignmentId, capy.sandbox, capy.sessionId, 1, capy.boardReady ? 1 : 0, now());
  }

  markBoardReady(capy: string) {
    this.db.prepare('UPDATE capies SET board_ready = 1 WHERE capy_id = ?').run(capy);
  }

  refuseBoard(capy: { capyId: string; name: string; herd: string; taskId: string; assignmentId: string }, reason: string) {
    this.db.prepare(`INSERT INTO board_refusals (capy_id, name, herd, task_id, assignment_id, reason) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(capy_id) DO NOTHING`).run(capy.capyId, capy.name, capy.herd, capy.taskId, capy.assignmentId, reason);
  }

  boardRefusals(): Array<{ capyId: string; name: string; herd: string; taskId: string; assignmentId: string; refusal: string }> {
    return this.db.prepare(`SELECT capy_id AS capyId, name, herd, task_id AS taskId,
      assignment_id AS assignmentId, reason AS refusal FROM board_refusals WHERE acknowledged = 0`).all() as any;
  }

  hasBoardRefusal(capy: string | null | undefined) {
    return !!capy && !!this.db.prepare('SELECT 1 FROM board_refusals WHERE capy_id = ?').get(capy);
  }

  clearBoardRefusal(capy: string) {
    return this.db.prepare('UPDATE board_refusals SET acknowledged = 1 WHERE capy_id = ? AND acknowledged = 0').run(capy).changes > 0;
  }

  setSandbox(capy: string, sandbox: string) {
    this.db.prepare(`UPDATE capies SET sandbox = ? WHERE capy_id = ?`).run(sandbox, capy);
  }

  setSession(capy: string, sessionId: string) {
    this.db.prepare(`UPDATE capies SET session_id = ? WHERE capy_id = ?`).run(sessionId, capy);
  }

  retireCapy(capy: string) {
    this.db
      .prepare(`UPDATE capies SET retired = 1, retired_at = COALESCE(retired_at, ?) WHERE capy_id = ?`)
      .run(now(), capy);
  }

  /** A Capy by ID, retired ones included. */
  capy(capyId: string): CapyRecord | undefined {
    const row = this.db.prepare(`SELECT * FROM capies WHERE capy_id = ?`).get(capyId);
    return row ? toCapy(row) : undefined;
  }

  /** The Capy of an assignment (at most one), retired ones included. */
  capyOfAssignment(herd: string, assignmentId: string): CapyRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM capies WHERE herd = ? AND assignment_id = ? AND board = 1 ORDER BY created_at LIMIT 1`)
      .get(herd, assignmentId);
    return row ? toCapy(row) : undefined;
  }

  /**
   * Active board Capies. Rows from before the board flow (board = 0) stay in the
   * journal as history but are never reported, counted or driven.
   */
  activeCapies(): CapyRecord[] {
    return this.db
      .prepare(`SELECT * FROM capies WHERE retired = 0 AND board = 1 ORDER BY created_at`)
      .all()
      .map(toCapy);
  }

  startExecution(id: string, capy: string) {
    this.db
      .prepare(
        `INSERT INTO executions (id, capy, state, started_at) VALUES (?, ?, 'running', ?)
         ON CONFLICT(id) DO UPDATE SET state = 'running', ended_at = NULL`,
      )
      .run(id, capy, now());
  }

  endExecution(id: string, state: ExecutionState, error?: string, stopped?: StopReason) {
    this.db
      .prepare(`UPDATE executions SET state = ?, error = ?, stopped = ?, ended_at = ? WHERE id = ?`)
      .run(state, error ?? null, stopped ?? null, now(), id);
  }

  saveUsage(id: string, usage: ExecutionUsage) {
    this.db.prepare('UPDATE executions SET usage = ? WHERE id = ?').run(JSON.stringify(usage), id);
  }

  answeredRequest(executionId: string, kind: string, requestId: string): string | undefined {
    const row = this.db.prepare('SELECT digest FROM answered_requests WHERE execution_id = ? AND kind = ? AND request_id = ?')
      .get(executionId, kind, requestId) as { digest: string } | undefined;
    return row?.digest;
  }

  recordAnsweredRequest(executionId: string, kind: string, requestId: string, digest: string) {
    this.db.prepare('INSERT INTO answered_requests (execution_id, kind, request_id, digest) VALUES (?, ?, ?, ?)')
      .run(executionId, kind, requestId, digest);
  }

  execution(id: string): ExecutionRecord | undefined {
    const row = this.db.prepare(`SELECT * FROM executions WHERE id = ?`).get(id);
    return row ? toExecution(row) : undefined;
  }

  /** The latest execution of a Capy, whatever its state. */
  lastExecution(capy: string): ExecutionRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM executions WHERE capy = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`)
      .get(capy);
    return row ? toExecution(row) : undefined;
  }

  /** Finished observations wait here until the centrala has stored them. */
  addTelemetry(observation: RunnerObservation) {
    const { lastInsertRowid } = this.db.prepare('INSERT INTO telemetry_outbox (payload) VALUES (?)').run(JSON.stringify(observation));
    // A centrala that is away for very long costs the oldest observations, not the disk.
    this.db.prepare('DELETE FROM telemetry_outbox WHERE seq <= ?').run(Number(lastInsertRowid) - MAX_TELEMETRY);
  }

  telemetryBatch(limit: number): { last: number; observations: RunnerObservation[] } {
    const rows = this.db.prepare('SELECT seq, payload FROM telemetry_outbox ORDER BY seq LIMIT ?').all(limit) as Array<{ seq: number; payload: string }>;
    // The centrala accepts messages of up to 4 MB; one observation always fits.
    let size = 0;
    const batch = rows.filter((r, i) => (size += Buffer.byteLength(r.payload)) <= MAX_BATCH_BYTES || i === 0);
    return { last: batch.at(-1)?.seq ?? 0, observations: batch.map(r => JSON.parse(r.payload)) };
  }

  removeTelemetry(last: number) {
    this.db.prepare('DELETE FROM telemetry_outbox WHERE seq <= ?').run(last);
  }

  clearTelemetry() {
    this.db.exec('DELETE FROM telemetry_outbox; DELETE FROM telemetry_open;');
  }

  /** Observations in progress survive a restart of the runner. */
  openTelemetry(observation: Omit<RunnerObservation, 'end'>) {
    this.db.prepare('INSERT OR REPLACE INTO telemetry_open (execution_id, id, payload) VALUES (?, ?, ?)')
      .run(observation.executionId, observation.id, JSON.stringify(observation));
  }

  closeTelemetry(executionId: string, id: string): Omit<RunnerObservation, 'end'> | undefined {
    const row = this.db.prepare('DELETE FROM telemetry_open WHERE execution_id = ? AND id = ? RETURNING payload').get(executionId, id) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }

  openTelemetries(): Array<Omit<RunnerObservation, 'end'>> {
    return (this.db.prepare('SELECT payload FROM telemetry_open').all() as Array<{ payload: string }>).map(r => JSON.parse(r.payload));
  }

  /** The usage of a session reported so far, to find what a crash has hidden. */
  sessionUsage(sessionId: string): Reported | undefined {
    const row = this.db.prepare('SELECT payload FROM telemetry_usage WHERE session_id = ?').get(sessionId) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }

  saveSessionUsage(sessionId: string, reported: Reported) {
    this.db.prepare('INSERT OR REPLACE INTO telemetry_usage (session_id, payload) VALUES (?, ?)').run(sessionId, JSON.stringify(reported));
  }

  touchTelemetry(at: number) {
    this.db.prepare('INSERT INTO telemetry_seen (id, at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at').run(at);
  }

  telemetrySeen(): number | undefined {
    return (this.db.prepare('SELECT at FROM telemetry_seen WHERE id = 1').get() as { at: number } | undefined)?.at;
  }
}

const MAX_TELEMETRY = 20_000;
const MAX_BATCH_BYTES = 1_500_000;
const now = () => new Date().toISOString();

const toCapy = (r: any): CapyRecord => ({
  capyId: r.capy_id,
  name: r.name,
  herd: r.herd,
  taskId: r.task_id,
  assignmentId: r.assignment_id ?? r.task_id,
  sandbox: r.sandbox,
  sessionId: r.session_id ?? null,
  ...(r.board_ready ? { boardReady: true as const } : {}),
  retired: !!r.retired,
  retiredAt: r.retired_at ?? null,
});

const toExecution = (r: any): ExecutionRecord => ({
  id: r.id,
  capy: r.capy,
  state: r.state,
  error: r.error ?? null,
  ...(r.stopped ? { stopped: r.stopped } : {}),
  ...(r.usage ? { usage: JSON.parse(r.usage) } : {}),
});

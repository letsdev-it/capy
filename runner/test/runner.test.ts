import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentAdapter, AgentEvent } from '../src/adapters/types.ts';
import { Journal } from '../src/journal.ts';
import { Runner, type DesiredState } from '../src/runner.ts';

class FakeAdapter implements AgentAdapter {
  calls: string[] = [];
  private n = 0;
  runner?: Runner;
  /** Confirm interrupts like OpenCode does. */
  async start() {}
  async stop() {}
  async createSession(sandbox: string) {
    this.calls.push(`session ${sandbox}`);
    return `ses-${++this.n}`;
  }
  async prompt(sessionId: string, _sandbox: string, text: string, model?: string) {
    if (model !== undefined) this.calls.push(`model ${sessionId} ${model}`);
    this.calls.push(`prompt ${sessionId} ${text}`);
    this.emit({ sessionId, kind: 'started' });
  }
  async interrupt(sessionId: string) {
    this.calls.push(`interrupt ${sessionId}`);
    setTimeout(() => this.emit({ sessionId, kind: 'interrupted' }), 5);
  }
  emit(event: AgentEvent) {
    this.runner?.onEvent(event, herdConfig.name);
  }
  async *events(): AsyncIterable<AgentEvent> {}
}

const herdConfig = {
  name: 'box-opencode',
  tool: 'opencode' as const,
  model: 'lmstudio/x',
  tags: [],
  role: 'developer',
  maxCapies: 3,
  maxConcurrency: 3,
};

function setup(journal = new Journal(':memory:'), prepareSandbox: (capyId: string, repo?: string, revision?: string) => Promise<string> = async capyId => `/sandboxes/${capyId}`, maxConcurrency = herdConfig.maxConcurrency, role = herdConfig.role) {
  const adapter = new FakeAdapter();
  const runner = new Runner({
    herds: [{ config: { ...herdConfig, maxConcurrency, role }, adapter }],
    journal,
    prepareSandbox,
    onChange: () => {},
    log: () => {},
    interruptTimeoutMs: 30,
  });
  adapter.runner = runner;
  return { adapter, runner, journal };
}

const desired = (...capies: DesiredState['herds'][0]['capies']): DesiredState => ({
  type: 'desired',
  herds: [{ name: 'box-opencode', capies }],
});

const task = (prompt: string, role = 'developer') => ({ title: 't', prompt, role });

const capyOf = (runner: Runner) => runner.heartbeat().herds[0].capies;

/** A board desired entry: the centrala names the Capy. */
const entry = (assignmentId: string, executionId: string | null, t?: NonNullable<DesiredState['herds'][0]['capies'][0]['task']>, extra: Record<string, unknown> = {}) => ({
  board: true as const,
  capyId: `capy-${assignmentId}`,
  name: `name-${assignmentId}`,
  taskId: 'RET-1',
  assignmentId,
  executionId,
  ...(t ? { task: t } : {}),
  ...extra,
});

describe('Runner', () => {
  it('creates a Capy with the centrala-assigned ID and name, its own sandbox and session', async () => {
    const { adapter, runner } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));

    const [capy] = capyOf(runner);
    assert.deepEqual(adapter.calls, ['session /sandboxes/capy-A-1', 'prompt ses-1 Implement']);
    assert.equal(capy.capyId, 'capy-A-1');
    assert.equal(capy.name, 'name-A-1');
    assert.equal(capy.board, true);
    assert.equal(capy.taskId, 'RET-1');
    assert.equal(capy.assignmentId, 'A-1');
    assert.equal(capy.status, 'busy');
    assert.deepEqual(capy.execution, { id: 'e1', state: 'running' });
  });

  it('never starts a second copy of the same execution', async () => {
    const { adapter, runner } = setup();
    const want = desired(entry('A-1', 'e1', task('Implement')));
    await runner.reconcile(want);
    adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    await runner.reconcile(want);
    await runner.reconcile(want);

    assert.equal(adapter.calls.filter(c => c.startsWith('prompt')).length, 1);
    const [capy] = capyOf(runner);
    assert.equal(capy.status, 'idle');
    assert.deepEqual(capy.execution, { id: 'e1', state: 'succeeded' });
  });

  it('runs the next execution of a task in the same Capy and session', async () => {
    const { adapter, runner } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));
    adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });

    await runner.reconcile(desired(entry('A-1', null)));
    assert.equal(capyOf(runner)[0].status, 'idle');

    await runner.reconcile(desired(entry('A-1', 'e2', task('Review fixes'))));
    assert.deepEqual(adapter.calls.slice(-1), ['prompt ses-1 Review fixes']);
    assert.equal(capyOf(runner)[0].name, 'name-A-1');
    assert.deepEqual(capyOf(runner)[0].execution, { id: 'e2', state: 'running' });
  });

  it('passes a model override when replacing an execution and preserves its session', async () => {
    const { adapter, runner, journal } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));
    adapter.emit({ sessionId: 'ses-1', kind: 'waiting-for-retry' });
    await runner.reconcile(desired(entry('A-1', 'e2', { ...task('Resume'), model: 'new-provider/new-model' })));
    assert.deepEqual(adapter.calls.slice(-3), ['interrupt ses-1', 'model ses-1 new-provider/new-model', 'prompt ses-1 Resume']);
    assert.equal(journal.execution('e1')?.state, 'interrupted');
    assert.equal(journal.execution('e2')?.state, 'running');
    adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    await runner.reconcile(desired(entry('A-1', 'e3', task('Follow up'))));
    assert.deepEqual(adapter.calls.slice(-1), ['prompt ses-1 Follow up']);
  });

  it('interrupts the running execution before starting a replacement', async () => {
    const { adapter, runner, journal } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));
    await runner.reconcile(desired(entry('A-1', 'e3', task('Start over'))));

    assert.deepEqual(adapter.calls.slice(-2), ['interrupt ses-1', 'prompt ses-1 Start over']);
    assert.equal(journal.execution('e1')?.state, 'interrupted');
    assert.equal(journal.execution('e3')?.state, 'running');
  });

  it('refuses assignments with a role different from the herd role', async () => {
    const { adapter, runner, journal } = setup();
    await runner.reconcile(desired(
      entry('A-dev', 'e1', task('Implement')),
      entry('A-rev', 'e2', task('Review', 'reviewer')),
    ));
    const reports = capyOf(runner);
    assert.equal(reports.length, 2);
    assert.match(reports.find(c => c.assignmentId === 'A-rev')!.refusal!, /assignment requires reviewer/);
    assert.equal(journal.capyOfAssignment('box-opencode', 'A-rev'), undefined);
    assert.deepEqual(adapter.calls, ['session /sandboxes/capy-A-dev', 'prompt ses-1 Implement']);
  });

  it('does not launch a new execution with a different role for an existing Capy', async () => {
    const { adapter, runner, journal } = setup();
    await runner.reconcile(desired(entry('A', 'e1', task('Implement'))));
    await runner.reconcile(desired(entry('A', 'e1', task('Review', 'reviewer'))));
    assert.equal(journal.execution('e1')?.state, 'running');
    adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    await runner.reconcile(desired(entry('A', 'e2', task('Review', 'reviewer'))));
    assert.equal(journal.execution('e2')?.state, 'failed');
    assert.match(journal.execution('e2')?.error!, /assignment requires reviewer/);
    assert.deepEqual(adapter.calls, ['session /sandboxes/capy-A', 'prompt ses-1 Implement']);
  });

  it('does not resume a suspended legacy assignment with a different role', async () => {
    const journal = new Journal(':memory:');
    const first = setup(journal, undefined, undefined, 'reviewer');
    const want = desired(entry('A', 'e1', task('Review', 'reviewer')));
    await first.runner.reconcile(want);
    journal.suspendRunning();
    const second = setup(journal);
    await second.runner.reconcile(want);
    assert.equal(journal.execution('e1')?.state, 'failed');
    assert.match(journal.execution('e1')?.error!, /assignment requires reviewer/);
    assert.deepEqual(second.adapter.calls, []);
  });

  it('retires a Capy on an explicit retired entry and repeating it is a no-op', async () => {
    const { adapter, runner, journal } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));
    const retire = desired(entry('A-1', null, undefined, { status: 'retired' }));

    await runner.reconcile(retire);
    assert.deepEqual(adapter.calls.slice(-1), ['interrupt ses-1']);
    assert.deepEqual(capyOf(runner), []);
    assert.equal(journal.execution('e1')?.state, 'interrupted');
    const record = journal.capyOfAssignment(herdConfig.name, 'A-1')!;
    assert.equal(record.retired, true);
    assert.ok(record.retiredAt);

    const calls = adapter.calls.length;
    await runner.reconcile(retire);
    assert.equal(adapter.calls.length, calls);
    assert.equal(journal.capy(record.capyId)!.retiredAt, record.retiredAt);

    // events of a retired Capy change nothing
    adapter.emit({ sessionId: 'ses-1', kind: 'busy' });
    assert.deepEqual(capyOf(runner), []);

    // an unknown assignment is ignored
    await runner.reconcile(desired(entry('nope', null, undefined, { status: 'retired' })));
    assert.equal(adapter.calls.length, calls);
  });

  it('does not retire a Capy that is absent from the desired state', async () => {
    const { adapter, runner, journal } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));
    await runner.reconcile(desired());

    assert.deepEqual(adapter.calls.slice(-1), ['interrupt ses-1']);
    assert.equal(journal.execution('e1')?.state, 'interrupted');
    const [capy] = capyOf(runner);
    assert.equal(capy.assignmentId, 'A-1');
    assert.equal(capy.status, 'idle');
    assert.equal(journal.activeCapies().length, 1);
  });

  it('resumes suspended work after a restart only if the centrala still wants it', async () => {
    const journal = new Journal(':memory:');
    const first = setup(journal);
    await first.runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));

    journal.suspendRunning(); // runner restarted
    const second = setup(journal);
    assert.deepEqual(capyOf(second.runner)[0].execution, { id: 'e1', state: 'running' });
    // Suspended work is still owed, so the Capy holds a slot and reports busy.
    assert.equal(capyOf(second.runner)[0].status, 'busy');
    assert.equal(second.runner.heartbeat().herds[0].boardSlots, 2);

    await second.runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));
    assert.equal(second.adapter.calls.length, 1);
    assert.match(second.adapter.calls[0], /^prompt ses-1 Praca nad tym zadaniem została przerwana[^]*\n\nImplement$/);
    assert.equal(journal.execution('e1')?.state, 'running');
  });

  it('reports waiting states and returns to busy', async () => {
    const { adapter, runner } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'))));
    adapter.emit({ sessionId: 'ses-1', kind: 'waiting-for-human', reason: 'permission' });
    assert.equal(capyOf(runner)[0].status, 'waiting-for-human');
    adapter.emit({ sessionId: 'ses-1', kind: 'busy' });
    adapter.emit({ sessionId: 'ses-1', kind: 'waiting-for-quota' });
    assert.equal(capyOf(runner)[0].status, 'waiting-for-quota');
    adapter.emit({ sessionId: 'ses-1', kind: 'waiting-for-retry' });
    assert.equal(capyOf(runner)[0].status, 'waiting-for-retry');
    assert.deepEqual(capyOf(runner)[0].execution, { id: 'e1', state: 'running' });
    adapter.emit({ sessionId: 'ses-1', kind: 'busy' });
    assert.equal(capyOf(runner)[0].status, 'busy');
    assert.deepEqual(capyOf(runner)[0].execution, { id: 'e1', state: 'running' });
    adapter.emit({ sessionId: 'ses-1', kind: 'failed', error: 'quota exhausted' });
    assert.deepEqual(capyOf(runner)[0].execution, { id: 'e1', state: 'failed', error: 'quota exhausted' });
    assert.equal(capyOf(runner)[0].status, 'idle');
  });

  it('ignores herds that are not configured on this host', async () => {
    const { adapter, runner } = setup();
    await runner.reconcile({
      type: 'desired',
      herds: [{ name: 'other', capies: [entry('AX', 'e9', task('x'))] }],
    });
    assert.deepEqual(adapter.calls, []);
  });

  it('ignores a desired entry without board: true and creates nothing', async () => {
    const logs: string[] = [];
    const adapter = new FakeAdapter();
    const journal = new Journal(':memory:');
    const runner = new Runner({
      herds: [{ config: herdConfig, adapter }], journal,
      prepareSandbox: async capyId => `/sandboxes/${capyId}`,
      onChange: () => {}, log: m => logs.push(m), interruptTimeoutMs: 30,
    });
    adapter.runner = runner;
    const old = { name: null, taskId: 'RET-1', assignmentId: 'A-old', executionId: 'e1', task: task('Implement') };
    await runner.reconcile(desired(old));
    await runner.reconcile(desired({ ...old, capyId: 'x', status: 'retired' }));
    assert.deepEqual(adapter.calls, []);
    assert.deepEqual(capyOf(runner), []);
    assert.deepEqual(journal.activeCapies(), []);
    assert.equal(logs.filter(l => /not a board Capy/.test(l)).length, 2);
  });

  it('does not report or count historical non-board journal rows, and keeps them', async () => {
    const journal = new Journal(':memory:');
    journal.db.exec(`INSERT INTO capies (capy_id, name, herd, task_id, assignment_id, sandbox, session_id, board, created_at)
      VALUES ('old-id', 'stara-anna', 'box-opencode', 'RET-9', 'A-old', '/sb/old', 'ses-old', 0, '2026-01-01T00:00:00.000Z')`);
    const { adapter, runner } = setup(journal);
    const hb = runner.heartbeat();
    assert.deepEqual(hb.herds[0].capies, []);
    assert.equal(hb.herds[0].boardSlots, 3);
    await runner.reconcile(desired());
    assert.deepEqual(adapter.calls, []);
    // the row stays readable and the old name does not block a new board Capy
    assert.equal(journal.capy('old-id')?.name, 'stara-anna');
    await runner.reconcile(desired(entry('A-1', 'e1', task('Implement'), { name: 'stara-anna' })));
    assert.equal(capyOf(runner)[0].name, 'stara-anna');
    assert.equal(journal.capy('old-id')?.retired, false);
  });
});

describe('Runner assignments, continued', () => {
  it('migrates a legacy journal and backfills assignment_id', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { DatabaseSync } = await import('node:sqlite');
    const dir = mkdtempSync(join(tmpdir(), 'journal-'));
    const old = new DatabaseSync(join(dir, 'journal.sqlite'));
    old.exec(`
      CREATE TABLE capies (
        name TEXT PRIMARY KEY, herd TEXT NOT NULL, task_id TEXT NOT NULL, sandbox TEXT NOT NULL,
        session_id TEXT, retired INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      INSERT INTO capies (name, herd, task_id, sandbox, session_id, retired, created_at)
        VALUES ('stara-anna', 'h', 'RET-9', '/sb/RET-9', 'ses-9', 0, '2026-01-01T00:00:00.000Z'),
               ('stary-jan', 'h', 'RET-8', '/sb/RET-8', 'ses-8', 1, '2026-01-01T00:00:00.000Z');
    `);
    old.exec(`
      CREATE TABLE executions (
        id TEXT PRIMARY KEY, capy TEXT NOT NULL REFERENCES capies(name),
        state TEXT NOT NULL, error TEXT, started_at TEXT NOT NULL, ended_at TEXT
      );
      INSERT INTO executions VALUES ('old-execution', 'stary-jan', 'succeeded', NULL, '2026-01-01', '2026-01-02');
    `);
    old.close();

    const journal = new Journal(dir);
    // Historical rows stay readable by ID but are not active board Capies.
    assert.equal(journal.capy('stara-anna')!.assignmentId, 'RET-9');
    assert.equal(journal.capy('stara-anna')!.retiredAt, null);
    assert.equal(journal.capyOfAssignment('h', 'RET-9'), undefined);
    assert.equal(journal.capy('stary-jan')!.retired, true);
    assert.equal(journal.capy('stary-jan')!.capyId, 'stary-jan');
    assert.equal(journal.lastExecution('stary-jan')!.id, 'old-execution');
    assert.deepEqual(journal.activeCapies(), []);
    journal.addCapy({ capyId: 'new-id', name: 'stary-jan', herd: 'h', taskId: 'T-new', assignmentId: 'A-new', sandbox: '/new', sessionId: 'new-session' });
    assert.equal(journal.capy('new-id')!.retired, false);
    assert.equal(journal.capy('stary-jan')!.retired, true);
    // A board name is unique per host, whichever herd took it.
    journal.addCapy({ capyId: 'other-id', name: 'nowa-ola', herd: 'other', taskId: 'T-o', assignmentId: 'A-o', sandbox: '/o', sessionId: null });
    assert.throws(() => journal.addCapy({ capyId: 'dup', name: 'nowa-ola', herd: 'h', taskId: 'T', assignmentId: 'A', sandbox: '', sessionId: null }));
    assert.deepEqual(journal.activeCapies().map(c => c.name).sort(), ['nowa-ola', 'stary-jan']);
    journal.db.close();
    new Journal(dir).db.close(); // reopening is harmless
  });

  it('keeps one Capy and session across executions of an assignment', async () => {
    const { adapter, runner } = setup();
    await runner.reconcile(desired(entry('A-1', 'e1', task('One'))));
    adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    await runner.reconcile(desired(entry('A-1', 'e2', task('Two'))));
    assert.equal(adapter.calls.filter(c => c.startsWith('session')).length, 1);
    assert.equal(capyOf(runner).length, 1);
    assert.equal(capyOf(runner)[0].name, 'name-A-1');
  });
});

describe('Runner execution safety', () => {
  it('rejects an assignment whose Capy ID differs from the journal', async () => {
    const { runner, adapter } = setup();
    await runner.reconcile(desired(entry('A', 'e1', task('First'))));
    await runner.reconcile(desired(entry('A', 'e2', task('Second'), { capyId: 'other-id' })));
    assert.equal(adapter.calls.filter(c => c.startsWith('prompt')).length, 1);
  });

  it('keeps the original execution running after an unconfirmed replacement and retries', async () => {
    const { runner, adapter, journal } = setup();
    await runner.reconcile(desired(entry('A', 'e1', task('First'))));
    const replace = desired(entry('A', 'e2', task('Second')));
    const realInterrupt = adapter.interrupt.bind(adapter);
    adapter.interrupt = async () => {};
    await runner.reconcile(replace);
    assert.equal(journal.execution('e1')?.state, 'running');
    assert.equal(journal.execution('e2'), undefined);
    adapter.interrupt = realInterrupt;
    await runner.reconcile(replace);
    assert.equal(journal.execution('e1')?.state, 'interrupted');
    assert.equal(journal.execution('e2')?.state, 'running');
  });

  it('does not retire when the interrupt fails, and retires after a later confirmation', async () => {
    const { runner, adapter, journal } = setup();
    await runner.reconcile(desired(entry('A', 'e1', task('First'))));
    const capyId = capyOf(runner)[0].capyId;
    const retire = desired(entry('A', null, undefined, { status: 'retired' }));
    const realInterrupt = adapter.interrupt.bind(adapter);
    adapter.interrupt = async () => { throw new Error('unavailable'); };
    await runner.reconcile(retire);
    assert.equal(journal.capy(capyId)?.retired, false);
    assert.equal(journal.execution('e1')?.state, 'running');
    adapter.interrupt = realInterrupt;
    await runner.reconcile(retire);
    assert.equal(journal.capy(capyId)?.retired, true);
    assert.equal(journal.execution('e1')?.state, 'interrupted');
  });

  it('refuses the allocation when session creation fails before the first prompt and does not retry it', async () => {
    const { runner, adapter, journal } = setup();
    const createSession = adapter.createSession.bind(adapter);
    adapter.createSession = async () => { throw new Error('unavailable'); };
    const want = desired(entry('A', 'e1', task('First')));
    await runner.reconcile(want);
    assert.match(capyOf(runner)[0].refusal!, /unavailable/);
    assert.equal(journal.capy('capy-A')?.sessionId, null);
    assert.equal(journal.execution('e1'), undefined);
    adapter.createSession = createSession;
    await runner.reconcile(want);
    assert.equal(journal.capy('capy-A')?.sessionId, null);
    assert.equal(journal.execution('e1'), undefined);
  });

  it('prepares the requested revision on every new review execution', async () => {
    const revisions: Array<string | undefined> = [];
    const { runner, adapter } = setup(new Journal(':memory:'), async (capyId, _repo, revision) => {
      revisions.push(revision);
      return `/sandboxes/${capyId}`;
    }, undefined, 'reviewer');
    const want = (executionId: string, revision?: string) => desired(
      entry('A', executionId, { ...task('Review', 'reviewer'), repo: 'repo', revision }),
    );
    await runner.reconcile(want('e1'));
    assert.match(capyOf(runner)[0].refusal!, /requires a revision/);
    await runner.reconcile(desired(entry('A', null, undefined, { status: 'retired' })));
    await runner.reconcile(want('e1', 'a'.repeat(40)));
    assert.equal(capyOf(runner).length, 0); // a refused allocation is not retried
  });
});

it('passes the order of the centrala on unchanged and reports an explicit human escalation', async () => {
  const { adapter, runner } = setup();
  const dev = { baseBranch: 'main', branch: 'capy/example' };
  await runner.reconcile(desired(entry('A-1', 'e1', { ...task('Implement'), repo: 'repo', dev })));
  assert.equal(adapter.calls[1], 'prompt ses-1 Implement');
  adapter.emit({ sessionId: 'ses-1', kind: 'waiting-for-human', reason: 'question', refusalReason: 'Missing acceptance criteria' });
  assert.equal(capyOf(runner)[0].status, 'waiting-for-human');
  assert.deepEqual(capyOf(runner)[0].execution, { id: 'e1', state: 'running', refusalReason: 'Missing acceptance criteria' });
  adapter.emit({ sessionId: 'ses-1', kind: 'busy' });
  assert.equal(capyOf(runner)[0].execution?.refusalReason, undefined);
});

describe('board provisioning', () => {
  const board = {
    board: true as const, capyId: 'board-capy-1', name: 'board-anna',
    taskId: 'board-task', assignmentId: 'board-assignment', executionId: 'board-execution',
    task: task('Implement'),
  };

  it('reserves and reports acceptance before preparing the sandbox, then reports ready', async () => {
    let finish!: (sandbox: string) => void;
    let entered!: () => void;
    const preparing = new Promise<void>(resolve => { entered = resolve; });
    const { runner, adapter, journal } = setup(undefined, async () => {
      entered();
      return new Promise<string>(resolve => { finish = resolve; });
    }, 1);
    assert.equal(runner.heartbeat().herds[0].boardSlots, 1);
    const reconcile = runner.reconcile(desired(board));
    await preparing;
    assert.equal(runner.heartbeat().herds[0].boardSlots, 0);
    assert.deepEqual(capyOf(runner)[0], {
      capyId: board.capyId, name: board.name, board: true, accepted: true,
      taskId: board.taskId, assignmentId: board.assignmentId, status: 'idle', execution: null,
    });
    finish('/sandbox');
    await reconcile;
    assert.equal(capyOf(runner)[0].accepted, undefined);
    assert.equal(capyOf(runner)[0].status, 'busy');
    await runner.reconcile(desired(board));
    assert.equal(adapter.calls.filter(c => c.startsWith('prompt')).length, 1);
    await runner.reconcile(desired({ ...board, status: 'retired', executionId: null }));
    assert.equal(journal.capy(board.capyId)?.retired, true);
    assert.deepEqual(capyOf(runner), []);
    assert.equal(runner.heartbeat().herds[0].boardSlots, 1);
  });

  it('persists provisioning refusal across restarts and does not retry the same allocation', async () => {
    let attempts = 0;
    const { runner, journal } = setup(undefined, async () => { attempts++; throw new Error('clone refused'); }, 1);
    await runner.reconcile(desired(board));
    assert.match(capyOf(runner)[0].refusal!, /clone refused/);
    const restarted = setup(journal, undefined, 1).runner;
    await restarted.reconcile(desired(board));
    assert.match(capyOf(restarted)[0].refusal!, /clone refused/);
    assert.equal(attempts, 1);
    await restarted.reconcile(desired({ ...board, status: 'retired', executionId: null }));
    assert.deepEqual(capyOf(restarted), []);
    assert.equal(restarted.heartbeat().herds[0].boardSlots, 1);
  });

  it('refuses assignments exceeding the local limits', async () => {
    const { runner } = setup(undefined, undefined, 1);
    const first = entry('first', 'first-e', task('First'));
    await runner.reconcile(desired(first));
    assert.equal(runner.heartbeat().herds[0].boardSlots, 0);
    await runner.reconcile(desired(first, board));
    assert.match(capyOf(runner).find(c => c.capyId === board.capyId)!.refusal!, /no free herd slots/);
    await runner.reconcile(desired(first, { ...board, status: 'retired', executionId: null }));
    assert.equal(capyOf(runner).length, 1);
    await runner.reconcile(desired(first));
    assert.equal(capyOf(runner).length, 1);
  });
});

describe('maxConcurrency when work continues', () => {
  const prompts = (adapter: FakeAdapter) => adapter.calls.filter(c => c.startsWith('prompt')).map(c => c.replace(/^prompt \S+ /, ''));
  const slots = (runner: Runner) => runner.heartbeat().herds[0].boardSlots;

  /** A-1 finished its first execution, A-2 took the free place. */
  async function busyHerd() {
    const herd = setup(undefined, undefined, 1);
    await herd.runner.reconcile(desired(entry('A-1', 'a1', task('first A-1'))));
    herd.adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    await herd.runner.reconcile(desired(entry('A-1', null), entry('A-2', 'b1', task('first A-2'))));
    return herd;
  }

  it('a Capy returning to its task waits until the other one stops working', async () => {
    const { adapter, runner, journal } = await busyHerd();
    const want = desired(entry('A-1', 'a2', task('fix A-1')), entry('A-2', 'b1', task('first A-2')));
    await runner.reconcile(want);
    await runner.reconcile(want);
    assert.deepEqual(prompts(adapter), ['first A-1', 'first A-2']);
    assert.equal(journal.execution('a2'), undefined);
    assert.equal(capyOf(runner).filter(c => c.status === 'busy').length, 1);

    adapter.emit({ sessionId: 'ses-2', kind: 'succeeded' });
    assert.equal(slots(runner), 0, 'the free place belongs to the waiting Capy, not to a new assignment');
    await runner.reconcile(desired(entry('A-1', 'a2', task('fix A-1')), entry('A-2', null)));
    assert.deepEqual(prompts(adapter).slice(-1), ['fix A-1']);
    assert.equal(slots(runner), 0);
    adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    assert.equal(slots(runner), 1);
  });

  it('continues waiting Capies one at a time in the order they came', async () => {
    const { adapter, runner } = await busyHerd();
    adapter.emit({ sessionId: 'ses-2', kind: 'succeeded' });
    await runner.reconcile(desired(entry('A-1', null), entry('A-2', null), entry('A-3', 'c1', task('first A-3'))));
    const busy = entry('A-3', 'c1', task('first A-3'));
    await runner.reconcile(desired(entry('A-1', null), entry('A-2', 'b2', task('fix A-2')), busy));
    const both = [entry('A-1', 'a2', task('fix A-1')), entry('A-2', 'b2', task('fix A-2'))];
    await runner.reconcile(desired(...both, busy));
    adapter.emit({ sessionId: 'ses-3', kind: 'succeeded' });
    await runner.reconcile(desired(...both, entry('A-3', null)));
    assert.deepEqual(prompts(adapter).slice(3), ['fix A-2']);
    adapter.emit({ sessionId: 'ses-2', kind: 'succeeded' });
    await runner.reconcile(desired(entry('A-1', 'a2', task('fix A-1')), entry('A-2', null), entry('A-3', null)));
    assert.deepEqual(prompts(adapter).slice(3), ['fix A-2', 'fix A-1']);
  });

  it('frees the reserved place when the waiting work is withdrawn', async () => {
    const { adapter, runner } = await busyHerd();
    await runner.reconcile(desired(entry('A-1', 'a2', task('fix A-1')), entry('A-2', 'b1', task('first A-2'))));
    adapter.emit({ sessionId: 'ses-2', kind: 'succeeded' });
    assert.equal(slots(runner), 0);
    await runner.reconcile(desired(entry('A-1', null), entry('A-2', null)));
    assert.equal(slots(runner), 1);
  });

  it('resumes suspended work after a restart within the limit', async () => {
    const { adapter, runner, journal } = setup(undefined, undefined, 2);
    const want = desired(entry('A-1', 'a1', task('one')), entry('A-2', 'b1', task('two')));
    await runner.reconcile(want);
    assert.equal(prompts(adapter).length, 2);
    journal.suspendRunning();
    const restarted = setup(journal, undefined, 1);
    await restarted.runner.reconcile(want);
    assert.equal(prompts(restarted.adapter).length, 1);
    restarted.adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    await restarted.runner.reconcile(desired(entry('A-1', null), entry('A-2', 'b1', task('two'))));
    assert.equal(prompts(restarted.adapter).length, 2);
  });
});

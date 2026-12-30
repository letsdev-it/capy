import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mapForm, mapMessages, mapPermission, OpenCodeAdapter } from '../src/adapters/opencode.ts';
import type { AgentAdapter, AgentEvent } from '../src/adapters/types.ts';
import { Journal } from '../src/journal.ts';
import { Runner } from '../src/runner.ts';
import type { PendingRequest, Reply, SessionResult, SessionSnapshot } from '../src/session.ts';

class SessionAdapter implements AgentAdapter {
  pendingList: PendingRequest[] = [{ kind: 'permission', id: 'per_1', action: 'shell', resources: ['date'] }];
  replies: unknown[][] = [];
  async start() {}
  async stop() {}
  async createSession() {
    return 'ses-1';
  }
  async prompt() {}
  async interrupt() {}
  async *events(): AsyncIterable<AgentEvent> {}
  async history(): Promise<SessionSnapshot> {
    return {
      entries: [{ kind: 'user', id: 'm1', at: '2026-01-01T00:00:00.000Z', text: 'hi' }],
      pending: this.pendingList,
      truncated: false,
    };
  }
  async pending() {
    return this.pendingList;
  }
  async replyPermission(...args: unknown[]) {
    this.replies.push(args);
  }
  async replyForm(...args: unknown[]) {
    this.replies.push(args);
  }
}

const herdConfig = {
  name: 'h',
  tool: 'opencode' as const,
  model: 'lmstudio/x',
  tags: [],
  role: 'developer',
  maxCapies: 3,
  maxConcurrency: 1,
};

async function setup(adapter: AgentAdapter = new SessionAdapter()) {
  const journal = new Journal(':memory:');
  const runner = new Runner({
    herds: [{ config: herdConfig, adapter }],
    journal,
    prepareSandbox: async a => `/sb/${a}`,
    onChange: () => {},
    log: () => {},
  });
  await runner.reconcile({
    type: 'desired',
    herds: [{ name: 'h', capies: [{ board: true, capyId: 'capy-1', name: 'anna', taskId: 'T-1', assignmentId: 'A-1', executionId: 'e1', task: { title: 't', prompt: 'p', role: 'developer' } }] }],
  });
  return { runner, journal, adapter, capy: runner.heartbeat().herds[0].capies[0].capyId };
}

const permission: Reply = { kind: 'permission', id: 'per_1', decision: 'once' };
const reply = (runner: Runner, capy: string, r: Reply, executionId = 'e1') =>
  runner.handleSession({ type: 'session.reply', requestId: 'r', capy, executionId, reply: r });
const failure = (result: SessionResult) => (result.ok ? '' : result.error);

describe('session history', () => {
  it('returns the history with the running execution', async () => {
    const { runner, capy } = await setup();
    const result = await runner.handleSession({ type: 'session.history', requestId: 'r1', capy });
    assert.ok(result.ok && result.type === 'session.history.result');
    assert.equal(result.requestId, 'r1');
    assert.equal(result.history.taskId, 'T-1');
    assert.equal(result.history.assignmentId, 'A-1');
    assert.equal(result.history.executionId, 'e1');
    assert.equal(result.history.entries.length, 1);
    assert.equal(result.history.pending[0].id, 'per_1');
  });

  it('has no executionId once the execution ended', async () => {
    const { runner, journal, capy } = await setup();
    journal.endExecution('e1', 'succeeded');
    const result = await runner.handleSession({ type: 'session.history', requestId: 'r', capy });
    assert.ok(result.ok && result.type === 'session.history.result');
    assert.equal(result.history.executionId, null);
  });

  it('refuses an unknown Capy', async () => {
    const { runner } = await setup();
    const result = await runner.handleSession({ type: 'session.history', requestId: 'r', capy: 'nobody' });
    assert.deepEqual(result, { type: 'session.history.result', requestId: 'r', ok: false, error: 'no such Capy' });
  });

  it('refuses an adapter without history', async () => {
    const bare = new SessionAdapter();
    delete (bare as Partial<SessionAdapter>).history;
    (bare as any).history = undefined;
    const { runner, capy } = await setup(bare);
    const result = await runner.handleSession({ type: 'session.history', requestId: 'r', capy });
    assert.equal(failure(result), 'not supported by this adapter');
  });

  it('turns an adapter exception into ok:false', async () => {
    const adapter = new SessionAdapter();
    adapter.history = async () => {
      throw new Error('boom');
    };
    const { runner, capy } = await setup(adapter);
    const result = await runner.handleSession({ type: 'session.history', requestId: 'r', capy });
    assert.equal(failure(result), 'boom');
  });
});

describe('retired Capy', () => {
  const retire = (runner: Runner, capy: string): Promise<void> =>
    runner.reconcile({
      type: 'desired',
      herds: [{ name: 'h', capies: [{ board: true, capyId: capy, name: 'anna', taskId: 'T-1', assignmentId: 'A-1', executionId: null, status: 'retired' }] }],
    });

  it('keeps the history readable but refuses replies', async () => {
    const { runner, journal, capy } = await setup();
    journal.endExecution('e1', 'succeeded');
    await retire(runner, capy);
    assert.deepEqual(runner.heartbeat().herds[0].capies, []);

    const history = await runner.handleSession({ type: 'session.history', requestId: 'r', capy });
    assert.ok(history.ok && history.type === 'session.history.result');
    assert.equal(history.history.assignmentId, 'A-1');
    assert.equal(history.history.executionId, null);
    assert.equal(history.history.entries.length, 1);

    assert.equal(failure(await reply(runner, capy, permission)), 'the Capy is retired');
  });
});

describe('pending requests in heartbeats', () => {
  it('distinguishes a live pending list, an empty list and an unavailable adapter', async () => {
    const adapter = new SessionAdapter();
    const { runner } = await setup(adapter);
    runner.onEvent({ sessionId: 'ses-1', kind: 'waiting-for-human', reason: 'permission' }, 'h');
    const report = async () => (await runner.heartbeatWithPending()).herds[0].capies[0];
    assert.equal((await report()).waitingFor, 'permission');
    assert.deepEqual((await report()).pending, adapter.pendingList);
    adapter.pendingList = [{ kind: 'form', id: 'frm_1', title: 'Pick', fields: [] }];
    runner.onEvent({ sessionId: 'ses-1', kind: 'busy' }, 'h');
    assert.equal((await report()).waitingFor, 'question');
    runner.onEvent({ sessionId: 'ses-1', kind: 'waiting-for-human', reason: 'question' }, 'h');
    assert.equal((await report()).waitingFor, 'question');
    assert.deepEqual((await report()).pending, adapter.pendingList);
    adapter.pendingList = [];
    assert.deepEqual((await report()).pending, []);
    adapter.pending = async () => { throw new Error('unavailable'); };
    assert.equal((await report()).pending, undefined);
    runner.onEvent({ sessionId: 'ses-1', kind: 'busy' }, 'h');
    assert.equal((await report()).waitingFor, undefined);
    assert.equal((await report()).pending, undefined);
  });
});

describe('session reply', () => {
  it('passes an accepted permission reply to the adapter', async () => {
    const { runner, adapter, capy } = await setup();
    const result = await reply(runner, capy, { ...permission, message: 'ok' });
    assert.deepEqual(result, { type: 'session.reply.result', requestId: 'r', ok: true });
    assert.deepEqual((adapter as SessionAdapter).replies, [['ses-1', `/sb/${capy}`, 'per_1', 'once', 'ok']]);
  });

  it('answers duplicate concurrent and reconnect retries only once', async () => {
    const adapter = new SessionAdapter();
    const { runner, journal, capy } = await setup(adapter);
    const results = await Promise.all([reply(runner, capy, permission), reply(runner, capy, permission)]);
    assert.ok(results.every(result => result.ok));
    assert.equal(adapter.replies.length, 1);
    adapter.pendingList = [];
    const reconnected = new Runner({
      herds: [{ config: herdConfig, adapter }], journal,
      prepareSandbox: async a => `/sb/${a}`, onChange: () => {}, log: () => {},
    });
    assert.ok((await reply(reconnected, capy, permission)).ok);
    assert.equal(adapter.replies.length, 1);
    assert.match(failure(await reply(reconnected, capy, { ...permission, decision: 'reject' })), /already been answered/);
    assert.match(failure(await reply(reconnected, capy, { ...permission, id: 'stale' })), /no longer pending/);
    journal.endExecution('e1', 'succeeded');
    assert.ok((await reply(reconnected, capy, permission)).ok);
    assert.equal(adapter.replies.length, 1);
  });

  it('passes a form answer to the adapter', async () => {
    const adapter = new SessionAdapter();
    adapter.pendingList = [{ kind: 'form', id: 'frm_1', title: 'Pick', fields: [] }];
    const { runner, capy } = await setup(adapter);
    const result = await reply(runner, capy, { kind: 'form', id: 'frm_1', answer: { a: 'x' } });
    assert.ok(result.ok);
    assert.deepEqual(adapter.replies, [['ses-1', `/sb/${capy}`, 'frm_1', { a: 'x' }]]);
  });

  it('rejects a wrong executionId', async () => {
    const { runner, adapter, capy } = await setup();
    assert.match(failure(await reply(runner, capy, permission, 'e0')), /no longer running/);
    assert.deepEqual((adapter as SessionAdapter).replies, []);
  });

  it('rejects a reply when the execution is not running', async () => {
    const { runner, journal, capy } = await setup();
    journal.endExecution('e1', 'succeeded');
    assert.match(failure(await reply(runner, capy, permission)), /no longer running/);
  });

  it('rejects a request id that is not pending', async () => {
    const { runner, adapter, capy } = await setup();
    assert.match(failure(await reply(runner, capy, { ...permission, id: 'per_9' })), /no longer pending/);
    // a form id cannot answer a permission request
    assert.match(failure(await reply(runner, capy, { kind: 'form', id: 'per_1', answer: {} })), /no longer pending/);
    assert.deepEqual((adapter as SessionAdapter).replies, []);
  });

  it('never forwards "always"', async () => {
    const { runner, adapter, capy } = await setup();
    const result = await reply(runner, capy, { kind: 'permission', id: 'per_1', decision: 'always' as any });
    assert.match(failure(result), /only "once" and "reject"/);
    assert.deepEqual((adapter as SessionAdapter).replies, []);
  });

  it('refuses an adapter without reply support', async () => {
    const bare = new SessionAdapter();
    (bare as any).replyPermission = undefined;
    const { runner, capy } = await setup(bare);
    assert.equal(failure(await reply(runner, capy, permission)), 'not supported by this adapter');
  });

  it('reports a tool error as ok:false', async () => {
    const adapter = new SessionAdapter();
    adapter.replyPermission = async () => {
      throw new Error('opencode 404');
    };
    const { runner, capy } = await setup(adapter);
    assert.equal(failure(await reply(runner, capy, permission)), 'opencode 404');
  });
});

describe('OpenCode mapping', () => {
  it('maps messages to history entries', () => {
    const long = 'x'.repeat(5000);
    const entries = mapMessages([
      { id: 'u1', type: 'user', time: { created: 1_000 }, text: 'Do it' },
      {
        id: 'a1',
        type: 'assistant',
        time: { created: 2_000 },
        content: [
          { type: 'reasoning', text: long },
          { type: 'text', text: 'Working' },
          { type: 'tool', id: 't1', name: 'bash', state: { status: 'streaming', input: {} } },
          { type: 'tool', id: 't2', name: 'bash', state: { status: 'completed', input: { cmd: 'ls' }, content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } },
          { type: 'tool', id: 't3', name: 'read', state: { status: 'error', error: 'nope' } },
        ],
      },
      { id: 's1', type: 'shell', time: { created: 3_000 }, command: 'ls', status: 'exited', exit: 0, output: { output: 'a\n' } },
      { id: 'i1', type: 'idle', time: { created: 4_000 }, outcome: 'succeeded' },
      { id: 'm1', type: 'model-switched', time: { created: 5_000 }, model: { providerID: 'p', id: 'm' } },
      { id: 'x1', type: 'skill', time: { created: 6_000 } },
    ]);
    assert.equal(entries.length, 5);
    assert.deepEqual(entries[0], { kind: 'user', id: 'u1', at: '1970-01-01T00:00:01.000Z', text: 'Do it' });
    const a = entries[1];
    assert.ok(a.kind === 'assistant');
    assert.equal((a.parts[0] as any).text.length, 4001);
    assert.ok((a.parts[0] as any).text.endsWith('…'));
    assert.deepEqual(a.parts.slice(2).map(p => (p as any).status), ['pending', 'completed', 'error']);
    assert.equal((a.parts[3] as any).output, 'a\nb');
    assert.equal((a.parts[4] as any).error, 'nope');
    assert.deepEqual(entries[2], { kind: 'shell', id: 's1', at: '1970-01-01T00:00:03.000Z', command: 'ls', status: 'exited', exit: 0, output: 'a\n' });
    assert.equal((entries[3] as any).text, 'Execution succeeded');
    assert.equal((entries[4] as any).text, 'Model: p/m');
  });

  it('maps pending permissions and forms', () => {
    assert.deepEqual(
      mapPermission({ id: 'per_1', action: 'shell', resources: ['date'], save: ['x'], source: { type: 'tool', messageID: 'm', id: 'call_1' } }),
      { kind: 'permission', id: 'per_1', action: 'shell', resources: ['date'], toolCallId: 'call_1' },
    );
    const form = mapForm({
      id: 'frm_1',
      sessionID: 'ses',
      title: 'Pick',
      fields: [
        { key: 'a', type: 'string', title: 'A', when: { x: 1 }, options: [{ value: 'x', label: 'X', extra: 1 }] },
        { key: 'h', type: 'boolean', hidden: true },
        { key: 'b', type: 'boolean', default: true },
        { key: 'z', type: 'weird' },
      ],
    });
    assert.deepEqual(form, {
      kind: 'form',
      id: 'frm_1',
      title: 'Pick',
      fields: [
        { key: 'a', title: 'A', type: 'string', options: [{ value: 'x', label: 'X' }] },
        { key: 'b', type: 'boolean', default: true },
      ],
    });
  });

  it('takes the session id of form.created from data.form (OpenCode 2.5.1)', async () => {
    const adapter = new OpenCodeAdapter({ model: 'p/m', log: () => {} });
    adapter.onEvent({ type: 'form.created', data: { form: { id: 'frm_1', sessionID: 'ses_1' } } });
    adapter.onEvent({ type: 'permission.asked', data: { sessionID: 'ses_2' } });
    adapter.onEvent({ type: 'form.replied', data: { sessionID: 'ses_1' } });
    const seen: AgentEvent[] = [];
    for await (const event of adapter.events()) {
      seen.push(event);
      if (seen.length === 3) break;
    }
    assert.deepEqual(seen, [
      { sessionId: 'ses_1', kind: 'waiting-for-human', reason: 'question' },
      { sessionId: 'ses_2', kind: 'waiting-for-human', reason: 'permission' },
      { sessionId: 'ses_1', kind: 'busy' },
    ]);
  });
});


it('maps the explicit refusal reason from the pending OpenCode form title', async () => {
  const adapter = new OpenCodeAdapter({ model: 'lmstudio/x', log: () => {} });
  adapter.onEvent({ type: 'form.created', data: { form: { id: 'frm_refusal', sessionID: 'ses_refusal', title: 'DEV refusal: Missing credentials' } } });
  const events = adapter.events()[Symbol.asyncIterator]();
  assert.deepEqual((await events.next()).value, { sessionId: 'ses_refusal', kind: 'waiting-for-human', reason: 'question', refusalReason: 'Missing credentials' });
  await adapter.stop();
});

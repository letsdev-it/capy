import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OpenCodeTelemetry } from '../src/adapters/opencodeTelemetry.ts';
import type { AgentAdapter, AgentEvent } from '../src/adapters/types.ts';
import { Journal } from '../src/journal.ts';
import { Redactor } from '../src/redact.ts';
import { Runner, type DesiredState } from '../src/runner.ts';
import { ExecutionTelemetry, TelemetryShipper, type Observation, type RunnerObservation, type TelemetryMessage } from '../src/telemetry.ts';

const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const model = { providerID: 'openrouter', id: 'anthropic/claude-haiku-5.5', variant: 'default' };
const tokens = (input: number, output: number, reasoning = 0, read = 0, write = 0) => ({ input, output, reasoning, cache: { read, write } });

function openCode() {
  const seen: Array<Observation & { root: string; origin: string }> = [];
  const telemetry = new OpenCodeTelemetry((root, origin, o) => seen.push({ ...o, root, origin }), () => 9999);
  let n = 0;
  const event = (created: number, type: string, data: object, sessionID = 's1') =>
    telemetry.onEvent({ id: `evt-${++n}`, created, type, data: { sessionID, ...data } });
  const named = (name: string) => seen.filter(o => o.name === name);
  return { telemetry, seen, event, named };
}

describe('OpenCode events as observations', () => {
  it('separates the model call, the tool and the wait for a human', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    event(100, 'session.step.started', { assistantMessageID: 'm1', agent: 'build', model });
    event(150, 'session.step.first-token', { assistantMessageID: 'm1' });
    event(180, 'session.tool.input.started', { id: 't1', name: 'shell' });
    event(200, 'session.tool.called', { id: 't1', input: { command: `echo ${SECRET}` } });
    event(210, 'session.step.streamed', { assistantMessageID: 'm1' });
    event(220, 'permission.asked', { id: 'p1', action: 'shell', resources: [SECRET], source: { type: 'tool', id: 't1' } });
    event(720, 'permission.replied', { requestID: 'p1', reply: 'once' });
    event(800, 'session.tool.success', { id: 't1', content: [{ type: 'text', text: SECRET }], metadata: { exit: 0 } });
    event(810, 'session.step.ended', { assistantMessageID: 'm1', finish: 'tool-calls', cost: 0.001, tokens: tokens(4, 149, 7, 1385, 10145) });

    const [step] = named('llm.step');
    assert.deepEqual([step.id, step.start, step.firstTokenAt, step.end], ['step:m1', 100, 150, 210]);
    assert.deepEqual(step.usage, { input: 4, output: 149, reasoning: 7, cacheRead: 1385, cacheWrite: 10145 });
    assert.deepEqual(step.model, { provider: 'openrouter', id: 'anthropic/claude-haiku-5.5', variant: 'default' });
    assert.equal(step.costUsd, 0.001);
    const [tool] = named('tool.shell');
    assert.deepEqual([tool.start, tool.end, tool.attributes?.exit_code], [200, 800, 0]);
    const [wait] = named('wait.human');
    assert.deepEqual([wait.start, wait.end, wait.parentId, wait.attributes?.resolution], [220, 720, 'tool:t1', 'once']);
  });

  it('reports the cost of the title once and nothing twice in a continued session', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    // Values of a real session: the title appears only in the running total.
    event(10, 'session.usage.updated', { cost: 0.0003, tokens: tokens(3017, 34) });
    event(20, 'session.step.started', { assistantMessageID: 'm1', model });
    event(30, 'session.step.ended', { assistantMessageID: 'm1', cost: 0.001, tokens: tokens(4, 149, 0, 1385, 10145) });
    event(31, 'session.usage.updated', { cost: 0.0013, tokens: tokens(3021, 183, 0, 1385, 10145) });
    event(40, 'session.execution.succeeded', {});
    event(50, 'session.step.started', { assistantMessageID: 'm2', model });
    event(60, 'session.step.ended', { assistantMessageID: 'm2', cost: 0.002, tokens: tokens(2, 5) });
    event(61, 'session.usage.updated', { cost: 0.0033, tokens: tokens(3023, 188, 0, 1385, 10145) });

    assert.equal(named('llm.auxiliary').length, 1);
    assert.equal(named('llm.auxiliary')[0].usage?.input, 3017);
    const sum = [...named('llm.step'), ...named('llm.auxiliary')].reduce((s, o) => s + (o.costUsd ?? 0), 0);
    assert.ok(Math.abs(sum - 0.0033) < 1e-9);
  });

  it('does not charge the past of a session taken over after a restart', () => {
    const { telemetry, event, seen } = openCode();
    telemetry.track('s1');
    event(10, 'session.usage.updated', { cost: 5, tokens: tokens(1000, 1000) });
    assert.equal(seen.length, 0);
  });

  it('finds the cost of a call that ended after the runner died', () => {
    const journal = new Journal(':memory:');
    const store = {
      load: (id: string) => journal.sessionUsage(id),
      save: (id: string, r: NonNullable<ReturnType<Journal['sessionUsage']>>) => journal.saveSessionUsage(id, r),
    };
    const before = new OpenCodeTelemetry(() => {}, Date.now, store);
    before.track('s1', true);
    before.onEvent({ type: 'session.usage.updated', data: { sessionID: 's1', cost: 0.0004, tokens: tokens(4000, 30) } });

    const seen: Observation[] = [];
    const after = new OpenCodeTelemetry((_root, _origin, o) => seen.push(o), Date.now, store);
    after.track('s1');
    after.onEvent({ type: 'session.step.started', data: { sessionID: 's1', assistantMessageID: 'm2', model } });
    after.onEvent({ type: 'session.step.ended', data: { sessionID: 's1', assistantMessageID: 'm2', cost: 0.0005, tokens: tokens(4, 200) } });
    after.onEvent({ type: 'session.usage.updated', data: { sessionID: 's1', cost: 0.002, tokens: tokens(4010, 380) } });
    after.onEvent({ type: 'session.execution.succeeded', data: { sessionID: 's1' } });
    assert.deepEqual(seen.map(o => o.name), ['llm.step', 'llm.auxiliary']);
    assert.ok(Math.abs(seen[1].costUsd! - 0.0011) < 1e-9);
    assert.equal(seen[1].usage?.output, 150);
  });

  it('tells missing usage and price from zero', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    event(1, 'session.step.started', { assistantMessageID: 'm1', model });
    event(2, 'session.step.ended', { assistantMessageID: 'm1', cost: 0, tokens: tokens(0, 0) });
    const [step] = named('llm.step');
    assert.equal(step.usage, undefined);
    assert.equal(step.costUsd, undefined);
    assert.equal(step.attributes?.usage_reported, false);
    assert.equal(step.attributes?.cost_source, 'unreported');
  });

  it('counts a subagent in its own session below the call that started it', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    event(1, 'session.tool.input.started', { id: 't1', name: 'subagent' });
    event(2, 'session.tool.called', { id: 't1' });
    event(3, 'session.created', { parentID: 's1' }, 's2');
    event(4, 'session.tool.success', { id: 't1' });
    event(5, 'session.step.started', { assistantMessageID: 'm9', model }, 's2');
    event(6, 'session.step.ended', { assistantMessageID: 'm9', cost: 0.1, tokens: tokens(1, 1) }, 's2');
    event(7, 'session.step.started', { assistantMessageID: 'x', model }, 'unrelated');
    const [step] = named('llm.step');
    assert.deepEqual([step.root, step.origin, step.parentId, step.attributes?.subagent], ['s1', 's2', 'tool:t1', true]);
  });

  it('measures retries and closes interrupted work, with the reason', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    event(1, 'session.step.started', { assistantMessageID: 'm1', model });
    event(5, 'session.retry.scheduled', { assistantMessageID: 'm1', attempt: 1, at: 50, error: { type: 'provider', message: SECRET, status: 429 } });
    event(55, 'session.step.started', { assistantMessageID: 'm1', model });
    event(60, 'session.tool.input.started', { id: 't1', name: 'shell' });
    event(70, 'session.execution.interrupted', { reason: 'user' });
    const [retry] = named('wait.retry');
    assert.deepEqual([retry.start, retry.end, retry.attributes?.http_status], [5, 55, 429]);
    assert.equal(named('llm.step')[0].status, 'interrupted');
    assert.equal(named('tool.shell')[0].status, 'interrupted');
  });
});

describe('Content of observations', () => {
  it('gives the whole conversation, each message once', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    event(1, 'session.inbox.enqueued', { inboxID: 'i1', item: { type: 'user', payload: { text: 'Say hi' } } });
    event(2, 'session.inbox.delivered', { inboxID: 'i1' });
    event(3, 'session.step.started', { assistantMessageID: 'm1', model });
    event(4, 'session.reasoning.ended', { assistantMessageID: 'm1', text: 'I should run it' });
    event(5, 'session.tool.input.started', { assistantMessageID: 'm1', id: 't1', name: 'shell' });
    event(6, 'session.tool.called', { assistantMessageID: 'm1', id: 't1', input: { command: 'echo hi' } });
    event(7, 'session.usage.updated', { cost: 0.1, tokens: tokens(10, 1) });
    event(8, 'session.renamed', { title: 'Greeting' });
    event(9, 'session.tool.success', { assistantMessageID: 'm1', id: 't1', content: [{ type: 'text', text: 'hi' }] });
    event(10, 'session.step.ended', { assistantMessageID: 'm1', cost: 0.1, tokens: tokens(1, 1) });
    event(11, 'session.step.started', { assistantMessageID: 'm2', model });
    event(12, 'session.text.ended', { assistantMessageID: 'm2', text: 'Done' });
    event(13, 'session.step.ended', { assistantMessageID: 'm2', cost: 0.1, tokens: tokens(1, 1) });

    const [first, second] = named('llm.step');
    assert.deepEqual(first.input, [{ role: 'user', content: 'Say hi' }]);
    assert.deepEqual(first.output, {
      role: 'assistant', content: '', reasoning: 'I should run it',
      tool_calls: [{ id: 't1', type: 'function', function: { name: 'shell', arguments: '{"command":"echo hi"}' } }],
    });
    assert.deepEqual(second.input, [{ role: 'tool', tool_call_id: 't1', name: 'shell', content: 'hi' }]);
    assert.deepEqual(second.output, { role: 'assistant', content: 'Done' });
    const [tool] = named('tool.shell');
    assert.deepEqual([tool.input, tool.output], [{ command: 'echo hi' }, 'hi']);
    assert.deepEqual([first.label, second.label], ['Generation 1', 'Generation 2']);
    assert.equal(tool.label, 'Shell · echo hi');
    assert.equal(tool.parentId, first.id);
    const [title] = named('llm.title');
    assert.deepEqual([title.input, title.output], ['Say hi', 'Greeting']);
  });

  it('names tools by what they did', () => {
    const { telemetry, event, seen } = openCode();
    telemetry.track('s1', true, '/work/c1');
    const call = (name: string, input: object) => {
      event(1, 'session.tool.input.started', { id: 't', name });
      event(2, 'session.tool.called', { id: 't', input });
      event(3, 'session.tool.success', { id: 't' });
      return seen.at(-1)!.label;
    };
    assert.equal(call('shell', { command: 'cd /work/c1 && git status\necho more' }), 'Shell · git status');
    assert.equal(call('read', { path: '/work/c1/docs/AGENTS.md' }), 'Read · docs/AGENTS.md');
    assert.equal(call('write', { path: '/private/work/c1/colour.txt' }), 'Write · colour.txt');
    assert.equal(call('shell', { command: 'export PATH=/usr/bin:$PATH; cd /work/c1 && npm test' }), 'Shell · npm test');
    assert.equal(call('question', { questions: [{ question: 'Which colour?' }] }), 'Question · Which colour?');
    assert.equal(call('todo_list', { items: [] }), 'Todo list');
  });

  it('shows the system prompt once, in the call that used it, until it changes', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    for (const [id, prompt] of [['m1', 'A'], ['m2', 'A'], ['m3', 'B']]) {
      event(1, 'session.step.started', { assistantMessageID: id, model });
      telemetry.systemPrompt('s1', prompt);
      event(2, 'session.step.ended', { assistantMessageID: id, cost: 0, tokens: tokens(1, 1) });
    }
    assert.deepEqual(named('llm.step').map(s => (s.input as Array<{ content: string }>).map(m => m.content)), [['A'], [], ['B']]);
  });

  it('shows what a human was asked and answered, and why a tool failed', () => {
    const { telemetry, event, named } = openCode();
    telemetry.track('s1', true);
    event(1, 'form.created', { form: { id: 'f1', sessionID: 's1', title: 'Colour?', fields: [] } });
    event(2, 'form.replied', { id: 'f1', answer: { q0: 'Blue' } });
    event(3, 'session.tool.input.started', { id: 't1', name: 'read' });
    event(4, 'session.tool.failed', { id: 't1', error: { type: 'tool', message: 'no such file' } });
    const [wait] = named('wait.human');
    assert.deepEqual([wait.input, wait.output], [{ title: 'Colour?', fields: [] }, { q0: 'Blue' }]);
    assert.equal(named('tool.read')[0].error, 'no such file');
  });

  it('hides secrets by form, by name and by value, and keeps the rest', () => {
    const redactor = new Redactor({ MY_API_KEY: 'plain-looking-value', HOME: '/Users/somebody' });
    redactor.add('issued-token-without-a-prefix');
    const clean = JSON.stringify(redactor.content({
      a: `git push https://x:${SECRET}@github.com/a/b`,
      b: ['plain-looking-value', 'issued-token-without-a-prefix'],
      c: 'DB_PASSWORD=hunter2hunter2 and const token = readToken();',
      password: 'short',
      d: 'basic functionality of /Users/somebody',
      e: 'GH_TOKEN=$OTHER',
    }));
    for (const secret of [SECRET, 'plain-looking', 'issued-token', 'hunter2', 'short']) assert.ok(!clean.includes(secret), secret);
    for (const kept of ['github.com/a/b', 'const token = readToken();', 'basic functionality of /Users/somebody', 'GH_TOKEN=$OTHER']) {
      assert.ok(clean.includes(kept), kept);
    }
  });

  it('cuts very long output', () => {
    const cut = new Redactor().content('x'.repeat(300_000)) as string;
    assert.ok(cut.length < 101_000 && cut.includes('more characters'));
  });
});

const herd = { name: 'h', tool: 'opencode' as const, model: 'p/m', tags: [], role: 'developer', maxCapies: 3, maxConcurrency: 3 };

class ScriptAdapter implements AgentAdapter {
  runner?: Runner;
  fail = false;
  async start() {}
  async stop() {}
  async createSession() { return 's1'; }
  async prompt() { if (this.fail) throw new TypeError(`fetch failed ${SECRET}`); }
  async interrupt(sessionId: string) { setTimeout(() => this.emit({ sessionId, kind: 'interrupted' }), 1); }
  async *events(): AsyncIterable<AgentEvent> {}
  emit(event: AgentEvent) { this.runner!.onEvent(event, 'h'); }
}

function host(journal = new Journal(':memory:'), clock = { now: 1000 }) {
  const adapter = new ScriptAdapter();
  const telemetry = new ExecutionTelemetry({ journal, log: () => {}, now: () => clock.now });
  const runner = new Runner({
    herds: [{ config: herd, adapter }], journal, telemetry,
    prepareSandbox: async id => { clock.now += 50; return `/s/${id}`; },
    onChange: () => {}, log: () => {}, interruptTimeoutMs: 50,
  });
  adapter.runner = runner;
  const recorded = () => journal.telemetryBatch(1000).observations;
  return { adapter, telemetry, runner, journal, clock, recorded };
}

const want = (executionId: string): DesiredState => ({
  type: 'desired',
  herds: [{ name: 'h', capies: [{ board: true, capyId: 'c1', name: 'anna', taskId: 'T', assignmentId: 'A', executionId, task: { title: 't', prompt: `do ${SECRET}`, role: 'developer' } }] }],
});
const step = (id: string): Observation => ({ id, kind: 'span', name: 'script.build', start: 1, end: 2 });

describe('Runner telemetry', () => {
  it('measures an execution without any model call', async () => {
    const { adapter, runner, clock, recorded } = host();
    await runner.reconcile(want('e1'));
    adapter.emit({ sessionId: 's1', kind: 'observation', origin: 's1', observation: step('b1') });
    clock.now += 100;
    adapter.emit({ sessionId: 's1', kind: 'succeeded' });
    assert.deepEqual(recorded().map(o => o.name), ['sandbox.prepare', 'session.create', 'script.build', 'agent.run']);
    const [sandbox, , build, run] = recorded();
    assert.equal(sandbox.end - sandbox.start, 50);
    assert.equal(run.end - run.start, 100);
    assert.equal(build.parentId, run.id);
    assert.equal(run.label, 'Agent run');
    assert.ok(recorded().every(o => o.executionId === 'e1' && o.capyId === 'c1'));
    assert.equal(run.input, 'do [redacted]');
    assert.deepEqual(sandbox.output, { directory: '/s/c1' });
    assert.ok(!JSON.stringify(recorded()).includes('ghp_'));
  });

  it('cuts a label only after its secret was hidden', async () => {
    const { adapter, runner, recorded } = host();
    await runner.reconcile(want('e1'));
    adapter.emit({
      sessionId: 's1', kind: 'observation', origin: 's1',
      observation: { ...step('x'), label: `Shell · ${'a'.repeat(50)} ${SECRET}` },
    });
    const { label } = recorded().find(o => o.id === 'x')!;
    assert.ok(label!.length <= 80 && !label!.includes('ghp_'), label);
  });

  it('reports the final answer of the agent with the result', async () => {
    const { adapter, runner } = host();
    await runner.reconcile(want('e1'));
    const answer: Observation = { ...step('g'), kind: 'generation', output: { role: 'assistant', content: `Done, ${SECRET}` } };
    adapter.emit({ sessionId: 's1', kind: 'observation', origin: 's1', observation: answer });
    const execution = () => runner.heartbeat().herds[0].capies[0].execution;
    assert.equal(execution()?.summary, undefined);
    adapter.emit({ sessionId: 's1', kind: 'succeeded' });
    assert.equal(execution()?.summary, 'Done, [redacted]');
  });

  it('keeps late work of a subagent in the execution that started it', async () => {
    const { adapter, runner, recorded } = host();
    await runner.reconcile(want('e1'));
    const observe = (id: string, origin: string) => adapter.emit({ sessionId: 's1', kind: 'observation', origin, observation: step(id) });
    observe('a', 'child');
    adapter.emit({ sessionId: 's1', kind: 'succeeded' });
    await runner.reconcile(want('e2'));
    observe('b', 'child');
    observe('c', 's1');
    const executionOf = (id: string) => recorded().find(o => o.id === id)?.executionId;
    assert.deepEqual([executionOf('a'), executionOf('b'), executionOf('c')], ['e1', 'e1', 'e2']);
  });

  it('continues the same execution after a crash and shows the gap', async () => {
    const journal = new Journal(':memory:');
    const before = host(journal);
    await before.runner.reconcile(want('e1'));
    before.clock.now = 5000;
    before.telemetry.touch();

    journal.suspendRunning();
    const after = host(journal, { now: 60_000 });
    after.telemetry.recover();
    await after.runner.reconcile(want('e1'));
    after.clock.now = 70_000;
    after.adapter.emit({ sessionId: 's1', kind: 'succeeded' });

    const runs = after.recorded().filter(o => o.name === 'agent.run');
    assert.deepEqual(runs.map(r => [r.end, r.status, r.attributes?.resumed]), [[5000, 'interrupted', false], [70_000, undefined, true]]);
    assert.deepEqual(runs.map(r => r.label), ['Agent run · interrupted', 'Agent run · resumed']);
    const [gap] = after.recorded().filter(o => o.name === 'wait.runner');
    assert.deepEqual([gap.start, gap.end], [5000, 60_000]);
    assert.ok(after.recorded().every(o => o.executionId === 'e1'));
    assert.equal(new Set(after.recorded().map(o => o.id)).size, after.recorded().length);
  });

  it('does not change the result of the work when the journal of telemetry fails', async () => {
    const { adapter, runner, journal } = host();
    journal.db.exec('DROP TABLE telemetry_outbox; DROP TABLE telemetry_open;');
    await runner.reconcile(want('e1'));
    adapter.emit({ sessionId: 's1', kind: 'observation', origin: 's1', observation: step('x') });
    adapter.emit({ sessionId: 's1', kind: 'succeeded' });
    assert.equal(journal.execution('e1')?.state, 'succeeded');
  });

  it('records why a start failed, without the secret', async () => {
    const { adapter, runner, recorded } = host();
    adapter.fail = true;
    await runner.reconcile(want('e1'));
    assert.equal(recorded().find(o => o.name === 'agent.run')?.status, 'error');
    assert.equal(recorded().find(o => o.name === 'agent.run')?.error, 'fetch failed [redacted]');
    assert.ok(!JSON.stringify(recorded()).includes('ghp_'));
  });
});

describe('TelemetryShipper', () => {
  const observation = (id: string): RunnerObservation => ({ ...step(id), executionId: 'e', capyId: 'c' });

  it('keeps a batch until it is acknowledged and sends it again after a reconnect', () => {
    const journal = new Journal(':memory:');
    const sent: TelemetryMessage[] = [];
    const shipper = new TelemetryShipper({ journal, send: m => sent.push(m) });
    journal.addTelemetry(observation('1'));
    shipper.ship();
    assert.equal(sent.length, 0); // an older centrala never says it is ready
    shipper.connected();
    journal.addTelemetry(observation('2'));
    shipper.ship();
    assert.equal(sent.length, 1);
    shipper.disconnected();
    shipper.connected();
    assert.deepEqual(sent[1].observations.map(o => o.id), ['1', '2']);
    shipper.acknowledged(sent[0].batchId); // a late one
    assert.equal(journal.telemetryBatch(10).observations.length, 2);
    shipper.acknowledged(sent[1].batchId);
    assert.equal(journal.telemetryBatch(10).observations.length, 0);
    shipper.disconnected();
  });

  it('collects nothing when the centrala does not export', () => {
    const journal = new Journal(':memory:');
    const telemetry = new ExecutionTelemetry({ journal, log: () => {} });
    telemetry.record('e', 'c', step('1'));
    telemetry.setEnabled(false);
    telemetry.record('e', 'c', step('2'));
    assert.equal(journal.telemetryBatch(10).observations.length, 0);
  });

  it('gives the whole answer to the workflow, also when nothing is measured', () => {
    const telemetry = new ExecutionTelemetry({ journal: new Journal(':memory:'), log: () => {} });
    telemetry.setEnabled(false);
    const text = 'x'.repeat(20_000);
    telemetry.record('e', 'c', { ...step('1'), kind: 'generation', output: { content: text } });
    telemetry.endRun('e', 'succeeded');
    assert.equal(telemetry.summary('c', 'e'), text);
    assert.equal(telemetry.summary('c', 'other'), undefined);
  });
});

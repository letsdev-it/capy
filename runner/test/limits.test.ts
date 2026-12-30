import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentAdapter, AgentEvent } from '../src/adapters/types.ts';
import { OpenCodeAdapter } from '../src/adapters/opencode.ts';
import { Journal } from '../src/journal.ts';
import { Runner, type DesiredState, type Limits } from '../src/runner.ts';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const MIN = 60_000;
const limits: Limits = { silenceMs: 5 * MIN, workMs: 30 * MIN };

/** `hangs`: the tool never confirms an interrupt. */
class FakeAdapter implements AgentAdapter {
  runner?: Runner;
  interrupts = 0;
  prompts = 0;
  hangs = false;
  async start() {}
  async stop() {}
  async createSession() { return 'ses'; }
  async prompt() { this.prompts++; this.emit({ sessionId: 'ses', kind: 'started' }); }
  async interrupt() {
    this.interrupts++;
    if (!this.hangs) setTimeout(() => this.emit({ sessionId: 'ses', kind: 'interrupted' }), 1);
  }
  emit(event: AgentEvent) { this.runner?.onEvent(event, 'herd'); }
  used(costUsd: number | undefined, output = 10, origin = 'ses') {
    this.emit({ sessionId: 'ses', kind: 'observation', origin, observation: {
      id: `g${Math.random()}`, kind: 'generation', name: 'llm.step', start: 1, end: 2,
      usage: { input: 5, output, reasoning: 0, cacheRead: 1000, cacheWrite: 0 }, ...(costUsd ? { costUsd } : {}),
    } });
  }
  async *events(): AsyncIterable<AgentEvent> {}
}

const want = (executionId: string, l?: Limits): DesiredState => ({ type: 'desired', herds: [{ name: 'herd', capies: [{
  board: true, capyId: 'c', name: 'n', taskId: 't', assignmentId: 'a', executionId,
  task: { title: 't', prompt: 'p', role: 'developer', ...(l ? { limits: l } : {}) },
}] }] });

async function setup(l: Limits | undefined = limits, journal = new Journal(':memory:')) {
  const adapter = new FakeAdapter();
  const runner = new Runner({
    herds: [{ config: { name: 'herd', tool: 'opencode', model: 'x/y', tags: [], role: 'developer', maxCapies: 3, maxConcurrency: 3 }, adapter }],
    journal, prepareSandbox: async () => '/s', onChange: () => {}, log: () => {}, interruptTimeoutMs: 15,
  });
  adapter.runner = runner;
  await runner.reconcile(want('e1', l));
  let at = 1_000_000;
  runner.checkLimits(at);
  /** Time passes in the small steps in which the runner looks. */
  const pass = (ms: number, each: () => void = () => {}) => {
    for (let left = ms; left > 0; left -= 30_000) {
      each();
      runner.checkLimits((at += 30_000));
    }
  };
  const jump = (ms: number) => runner.checkLimits((at += ms));
  const exec = () => runner.heartbeat().herds[0].capies[0].execution as any;
  return { adapter, runner, journal, pass, jump, exec };
}

describe('limits of an execution', () => {
  it('ends an agent that shows no sign of life', async () => {
    const { adapter, pass, exec } = await setup();
    pass(4 * MIN);
    assert.equal(adapter.interrupts, 0);
    adapter.emit({ sessionId: 'ses', kind: 'alive' });
    pass(4 * MIN);
    assert.equal(adapter.interrupts, 0);
    pass(MIN);
    await wait(5);
    assert.equal(adapter.interrupts, 1);
    assert.equal(exec().state, 'failed');
    assert.equal(exec().stopped, 'stuck');
    assert.match(exec().error, /No sign of life for 5 min/);
    assert.equal(exec().usage.workedMs, 9 * MIN);
  });

  it('ends it although the tool does not confirm the interrupt, and may go on', async () => {
    const { adapter, runner, pass, exec } = await setup();
    adapter.hangs = true;
    pass(6 * MIN);
    await wait(5);
    assert.equal(exec().state, 'running');
    await wait(30);
    assert.equal(exec().stopped, 'stuck');
    assert.equal(adapter.interrupts, 1);
    await runner.reconcile(want('e2', limits));
    assert.equal(adapter.prompts, 2);
    assert.equal(exec().id, 'e2');
    assert.equal(exec().stopped, undefined);
  });

  it('ends work that takes too long, however lively it is', async () => {
    const { adapter, pass, exec } = await setup();
    pass(30 * MIN, () => adapter.emit({ sessionId: 'ses', kind: 'alive' }));
    await wait(5);
    assert.equal(exec().stopped, 'time');
  });

  it('does not count waiting for people, quota and the provider, or a host that slept', async () => {
    const { adapter, pass, jump, exec } = await setup();
    for (const event of [
      { kind: 'waiting-for-human', reason: 'question' }, { kind: 'waiting-for-quota' }, { kind: 'waiting-for-retry' },
    ] as const) {
      adapter.emit({ sessionId: 'ses', ...event });
      pass(60 * MIN);
      adapter.emit({ sessionId: 'ses', kind: 'busy' });
      pass(MIN);
    }
    jump(8 * 60 * MIN);
    pass(MIN);
    await wait(5);
    assert.equal(adapter.interrupts, 0);
    adapter.emit({ sessionId: 'ses', kind: 'succeeded' });
    assert.equal(exec().usage.workedMs, 4 * MIN);
  });

  it('ends work over the budget, subagents included, and says what was used', async () => {
    const { adapter, exec } = await setup({ ...limits, costUsd: 0.5 });
    adapter.used(0.2);
    adapter.used(0.2, 10, 'child');
    assert.equal(adapter.interrupts, 0);
    adapter.used(0.2);
    await wait(5);
    assert.equal(exec().stopped, 'budget');
    assert.match(exec().error, /Used \$0\.60, and \$0\.50 was left/);
    assert.ok(Math.abs(exec().usage.costUsd - 0.6) < 1e-9);
    assert.deepEqual(exec().usage.tokens, { input: 15, output: 30, reasoning: 0, cacheRead: 3000, cacheWrite: 0 });
  });

  it('says parts of a cent as they are', async () => {
    const { adapter, exec } = await setup({ ...limits, costUsd: 0.00003 });
    adapter.used(0.000042);
    await wait(5);
    assert.equal(exec().error, 'Used $0.000042, and $0.000030 was left of the budget');
  });

  it('counts tokens without the cache, for models without a price', async () => {
    const { adapter, exec } = await setup({ ...limits, costUsd: 1, tokens: 100 });
    adapter.used(undefined, 50);
    assert.equal(adapter.interrupts, 0);
    adapter.used(undefined, 50);
    await wait(5);
    assert.equal(exec().stopped, 'budget');
    assert.equal(exec().usage.costUsd, undefined);
  });

  it('starts nothing long when nothing is left of the budget', async () => {
    const { pass, exec } = await setup({ ...limits, costUsd: 0 });
    pass(30_000);
    await wait(5);
    assert.equal(exec().stopped, 'budget');
  });

  it('keeps a success that came before the interrupt', async () => {
    const { adapter, exec } = await setup({ ...limits, costUsd: 0.1 });
    adapter.used(0.2);
    adapter.emit({ sessionId: 'ses', kind: 'succeeded' });
    await wait(30);
    assert.equal(exec().state, 'succeeded');
    assert.equal(exec().stopped, undefined);
    assert.equal(exec().usage.costUsd, 0.2);
  });

  it('measures but never ends work without limits', async () => {
    const { adapter, pass, exec } = await setup({} as Limits);
    // An older centrala sends none.
    void adapter;
    pass(3 * MIN);
    assert.equal(exec().state, 'running');
  });

  it('goes on counting after a restart of the runner', async () => {
    const first = await setup();
    first.adapter.used(0.2);
    first.pass(2 * MIN);
    first.journal.suspendRunning();
    const { adapter, pass, exec } = await setup(limits, first.journal);
    adapter.used(0.1);
    pass(MIN);
    adapter.emit({ sessionId: 'ses', kind: 'succeeded' });
    assert.ok(Math.abs(exec().usage.costUsd - 0.3) < 1e-9);
    assert.equal(exec().usage.workedMs, 3 * MIN);
  });
});

describe('signs of life of OpenCode', () => {
  it('come from the session and its subagents, now and then', async () => {
    const adapter = new OpenCodeAdapter({ model: 'p/m', log: () => {} });
    (adapter as any).call = async () => ({ data: [] });
    const signs = () => (adapter as any).queue.filter((e: any) => e.kind === 'alive').map((e: any) => e.sessionId);
    await adapter.prompt('ses_1', '/work', 'go');
    adapter.onEvent({ type: 'session.text.delta', data: { sessionID: 'ses_1' } });
    adapter.onEvent({ type: 'session.text.delta', data: { sessionID: 'ses_1' } });
    adapter.onEvent({ type: 'session.text.delta', data: { sessionID: 'somebody else' } });
    assert.deepEqual(signs(), ['ses_1']);
    (adapter as any).signs.clear();
    adapter.onEvent({ type: 'session.created', data: { sessionID: 'child', parentID: 'ses_1' } });
    adapter.onEvent({ type: 'session.text.delta', data: { sessionID: 'child' } });
    assert.deepEqual(signs(), ['ses_1', 'ses_1']);
  });
});

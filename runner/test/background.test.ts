import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OpenCodeAdapter } from '../src/adapters/opencode.ts';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** The adapter with OpenCode's HTTP API replaced; `state` is what the API reports. */
async function setup(options: { jobs?: string[] | Error; active?: boolean; limit?: number } = {}) {
  const adapter = new OpenCodeAdapter({ model: 'p/m', log: () => {}, backgroundPollMs: 5, backgroundLimitMs: options.limit ?? 10_000 });
  const state = { jobs: options.jobs ?? [], active: options.active ?? false };
  const calls: string[] = [];
  (adapter as any).call = async (method: string, path: string) => {
    calls.push(`${method} ${path}`);
    if (path.startsWith('/api/experimental/job?')) {
      if (state.jobs instanceof Error) throw state.jobs;
      return { data: state.jobs.map(id => ({ id })) };
    }
    if (path === '/api/session/active') return { data: state.active ? { ses_1: {} } : {} };
    return {};
  };
  const kinds = () => (adapter as any).queue.filter((e: any) => !['observation', 'alive'].includes(e.kind)).map((e: any) => e.kind) as string[];
  const event = (type: string) => adapter.onEvent({ type, data: { sessionID: 'ses_1' } });
  await adapter.prompt('ses_1', '/work', 'go');
  event('session.execution.started');
  return { adapter, state, calls, kinds, event };
}

describe('OpenCode background jobs', () => {
  it('ends the execution with the turn when nothing runs in the background', async () => {
    const { event, kinds } = await setup();
    event('session.execution.succeeded');
    await wait(3);
    assert.deepEqual(kinds(), ['started', 'succeeded']);
  });

  it('keeps the execution open until the resumed turn ends', async () => {
    const { event, kinds, state } = await setup({ jobs: ['sh_1'] });
    event('session.execution.succeeded');
    await wait(30);
    assert.deepEqual(kinds(), ['started']);
    state.jobs = [];
    event('session.execution.started');
    await wait(30);
    assert.deepEqual(kinds(), ['started', 'started']);
    event('session.execution.succeeded');
    await wait(5);
    assert.deepEqual(kinds(), ['started', 'started', 'succeeded']);
  });

  it('ends the execution when the jobs are gone and the session was not resumed', async () => {
    const { event, kinds, state } = await setup({ jobs: ['sh_1'] });
    event('session.execution.succeeded');
    await wait(15);
    state.jobs = [];
    await wait(40);
    assert.deepEqual(kinds(), ['started', 'succeeded']);
  });

  it('cancels jobs over the limit', async () => {
    const { event, kinds, calls } = await setup({ jobs: ['sh_1'], limit: 0 });
    event('session.execution.succeeded');
    await wait(3);
    assert.ok(calls.includes('POST /api/experimental/job/sh_1/cancel'));
    event('session.execution.started');
    assert.deepEqual(kinds(), ['started', 'started']);
  });

  it('works as before when OpenCode does not list background jobs', async () => {
    const { event, kinds } = await setup({ jobs: new Error('404') });
    event('session.execution.succeeded');
    await wait(3);
    assert.deepEqual(kinds(), ['started', 'succeeded']);
  });

  it('confirms an interrupt between turns itself and cancels the jobs', async () => {
    const { adapter, event, kinds, calls } = await setup({ jobs: ['sh_1'] });
    event('session.execution.succeeded');
    await wait(3);
    await adapter.interrupt('ses_1', '/work');
    assert.ok(calls.includes('POST /api/experimental/job/sh_1/cancel'));
    assert.ok(!calls.includes('POST /api/session/ses_1/interrupt'));
    await wait(20);
    assert.deepEqual(kinds(), ['started', 'interrupted']);
  });

  it('leaves the confirmation to OpenCode when cancelling resumed the session', async () => {
    const { adapter, event, kinds, calls } = await setup({ jobs: ['sh_1'], active: true });
    event('session.execution.succeeded');
    await wait(3);
    await adapter.interrupt('ses_1', '/work');
    assert.ok(calls.includes('POST /api/session/ses_1/interrupt'));
    assert.deepEqual(kinds(), ['started']);
  });
});

import { EVIDENCE_LIMIT_MS } from '../domain';
import { commitSpans } from '../telemetry/boardSpans';
import { executionTraceId } from '../telemetry/observation';
import { World } from './world';

jest.setTimeout(30_000);

describe('telemetry of the workflow', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
    await w.plan({ one: [] });
    await w.sync();
  });
  afterEach(() => w.close());

  const spans = () => w.commits.flatMap(commitSpans);
  /** The list of traces in the session, without the names of the Capies. */
  const session = async () => {
    const names = (await w.board()).capies.map(c => c.name);
    return spans()
      .filter(s => !s.parentSpanId)
      .sort((a, b) => a.start - b.start)
      .map(s =>
        names.reduce((l, name) => l.replace(` · ${name}`, ''), s.label!),
      );
  };

  it('reads like the history of the task', async () => {
    await w.develops('one', 'a');
    await w.reviewsAs('one', 'CHANGES_REQUESTED', 'Add a test');
    await w.develops('one', 'b');
    await w.reviewsAs('one', 'APPROVED');
    w.humanApproves('one');
    await w.sync();
    w.settle('one', 'merged');
    await w.sync();
    expect(await session()).toEqual([
      '📥 Task accepted',
      '👤 DEV assigned',
      '🛠 DEV',
      '🔀 Pull request opened · #1',
      '👤 REV assigned',
      '🔍 REV',
      '↩️ Returned to DEV · #1',
      '▶️ DEV continues',
      '🛠 DEV',
      '📋 Review ready · #1',
      '▶️ REV continues',
      '🔍 REV · review 2',
      '⏳ Awaiting human review · #1',
      '✅ Review approved · #1',
      '🏁 Pull request merged · #1 · Task done',
    ]);
  });

  it('names the step, round, attempt and causes without their text', async () => {
    await w.develops('one', 'a');
    await w.reviewsAs('one', 'CHANGES_REQUESTED', 'Secret plan');
    const { executionId } = w.work('one');
    w.end('one', 'failed');
    await w.sync();
    await w.decide('retry', 'one');
    await w.sync();
    const again = w.work('one').executionId;
    await w.develops('one', 'b');

    const execution = (id: string) =>
      spans().find(
        s => s.name === 'execution' && s.traceId === executionTraceId(id),
      )!;
    const step = { step_id: 'one:3', step: 'fix', step_iteration: 1 };
    expect(execution(executionId)).toMatchObject({
      status: 'error',
      context: { ...step, step_attempt: 1 },
      attributes: { causes: expect.stringMatching(/^reviewer:\d+$/) },
    });
    expect(execution(again)).toMatchObject({
      label: expect.stringContaining('attempt 2'),
      context: { ...step, step_attempt: 2 },
    });
    // The text belongs to the content of the span, not to its metadata.
    expect(execution(again).input).toContain('Secret plan');
    for (const { attributes, context } of spans()) {
      expect(JSON.stringify([attributes, context])).not.toContain('Secret');
    }
    // Repairs are counted apart from the decisions the workflow asks for.
    const retry = spans().filter(s => s.attributes?.intervention);
    expect(retry.map(s => [s.name, s.attributes!.intervention])).toEqual([
      ['foreman.human_decision', 'repair'],
    ]);
  });

  it('counts an accepted absence of changes as a planned decision', async () => {
    w.end('one');
    await w.sync();
    w.advance(EVIDENCE_LIMIT_MS / 1000);
    await w.poll();
    expect((await session()).at(-1)).toBe('🧑 Needs a decision');
    await w.decide('no_change', 'one');
    expect(
      spans().find(s => s.name === 'foreman.human_decision'),
    ).toMatchObject({
      label: '🧑 Human decision · no change',
      attributes: { intervention: 'planned', outcome: 'no_change' },
    });
  });
});

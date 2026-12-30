import { workView } from '../views';
import type { WorkflowBlock, WorkflowDefinition } from './definition';
import { workflowProblems } from './definition';
import { fillIn } from './fill';
import { continueRun, stepActions } from './operator';
import { awaitedSignal, endWaiting, receiveSignal } from './receive';
import { isTokenOf, signalUrl } from './signals';
import { A, B, request, Sim } from './sim';
import { stepsOf } from './state';
import { developmentV4, reviewedTextV3 } from './workflows';

const copy = (w: WorkflowDefinition): WorkflowDefinition =>
  JSON.parse(JSON.stringify(w));
const DAY = 24 * 3600;
const signal = (
  next: Record<string, string>,
  config: object = { data: { type: 'json', schema: { type: 'object' } } },
): WorkflowBlock =>
  ({ type: 'signal', version: 1, title: 'Deployed', config, next } as any);

/** An accepted text waits for a signal before the task is done. */
const text = (block = signal({ done: 'done' })) => {
  const w = copy(reviewedTextV3);
  w.blocks.critic.next.accept = 'deployed';
  w.blocks.deployed = block;
  return w;
};
const waiting = (w = text()) => {
  expect(workflowProblems(w)).toEqual([]);
  const s = new Sim({ t: [] }, w, 'reviewed_text');
  s.issue();
  s.report('succeeded', { answer: JSON.stringify({ result: 'A text' }) });
  accept(s);
  return s;
};
function accept(s: Sim) {
  s.issue();
  s.report('succeeded', {
    answer: JSON.stringify({ result: 'accept', reason: 'Fine.' }),
  });
}
/** The parts of an address as the API takes them. */
const parts = (url: string) => {
  const [run, block, round, token] = url
    .slice('https://capy.test/signals/'.length)
    .split('/');
  return {
    runId: decodeURIComponent(run),
    block,
    round: Number(round),
    token,
  };
};
const urlOf = (s: Sim, round = 1, block = 'deployed') =>
  signalUrl(s.board.runs![0], { block, round })!;
const send = (s: Sim, body: unknown, url = urlOf(s)) =>
  s.command((b, now) => receiveSignal(b, { ...parts(url), body }, now));

describe('a block that waits for a signal', () => {
  it('waits at its address and goes on with what comes', () => {
    const s = waiting();
    expect(s.step).toMatchObject({ definition: 'deployed', state: 'settling' });
    expect(s.task).toMatchObject({
      status: 'waiting',
      statusReason: 'signal',
      waitingOn: 'signal:Deployed',
    });
    expect(workView(s.board, [], [], 1, s.now)[0]).toMatchObject({
      order: 'signal',
      role: null,
    });
    expect(awaitedSignal(s.board, 't')).toBe(urlOf(s));
    expect(send(s, { version: '1.2' })).toEqual([]);
    expect(s.task.status).toBe('done');
    expect(stepsOf(s.board, 't').at(-1)!.variables).toEqual({
      result: { version: '1.2' },
      results: [{ version: '1.2' }],
      received_at: s.now.toISOString(),
    });
    expect(awaitedSignal(s.board, 't')).toBeUndefined();
  });

  it('leads on by a yes or no and by a choice', () => {
    const both = text(
      signal({ yes: 'done', no: 'rework' }, { data: { type: 'boolean' } }),
    );
    const good = waiting(both);
    send(good, { result: true });
    expect(good.task.status).toBe('done');
    const bad = waiting(both);
    send(bad, { result: false });
    expect(bad.step!.definition).toBe('rework');
  });

  it('refuses what is not in the form it waits for', () => {
    const s = waiting(
      text(signal({ done: 'done' }, { data: { type: 'number' } })),
    );
    for (const body of [undefined, null, 7, {}, { result: '7' }])
      expect(send(s, body)).toEqual(['invalid_signal']);
    expect(s.step!.definition).toBe('deployed');
    expect(send(s, { result: 7 })).toEqual([]);
  });

  it('takes an empty signal when any JSON will do', () => {
    const s = waiting();
    expect(send(s, undefined)).toEqual([]);
    expect(s.task.status).toBe('done');
  });

  it('knows no address that was made up', () => {
    const s = waiting();
    const url = urlOf(s);
    for (const wrong of [
      `${url}x`,
      url.replace('/1/', '/2/'),
      url.replace('deployed', 'writer'),
      url.replace('run%3A1', 'run%3A9'),
      urlOf(s).replace(/[^/]+$/, ''),
    ])
      expect(send(s, {}, wrong)).toEqual(['unknown_signal']);
    // A token for a block that takes no signals opens nothing either.
    expect(send(s, {}, urlOf(s, 1, 'writer'))).toEqual(['unknown_signal']);
    expect(isTokenOf({}, { block: 'deployed', round: 1 }, '')).toBe(false);
  });

  it('keeps one that comes before the run is there', () => {
    const w = text();
    const s = new Sim({ t: [] }, w, 'reviewed_text');
    expect(send(s, { early: true })).toEqual([]);
    expect(s.step!.definition).not.toBe('deployed');
    s.issue();
    s.report('succeeded', { answer: JSON.stringify({ result: 'A text' }) });
    accept(s);
    expect(s.task.status).toBe('done');
    expect(stepsOf(s.board, 't').at(-1)!.output).toMatchObject({
      value: { early: true },
    });
  });

  it('changes nothing when it comes twice, and refuses another one', () => {
    const w = text(
      signal({ yes: 'ask', no: 'done' }, { data: { type: 'boolean' } }),
    );
    w.blocks.ask = {
      type: 'human',
      version: 1,
      title: 'Ask',
      config: {
        question: 'Fine?',
        answer: { type: 'boolean' },
        comment: 'none',
      },
      next: { yes: 'done', no: 'done' },
    } as any;
    const s = waiting(w);
    send(s, { result: true });
    const steps = s.steps;
    expect(send(s, { result: true })).toEqual([]);
    expect(s.steps).toEqual(steps);
    expect(s.board.signals).toHaveLength(1);
    expect(send(s, { result: false })).toEqual(['signal_taken']);
  });

  it('has another address each time the run waits, and one for later', () => {
    const w = text(
      signal({ yes: 'done', no: 'rework' }, { data: { type: 'boolean' } }),
    );
    const s = waiting(w);
    const tell = () =>
      fillIn(w, '{{deployed.url}}', {
        task: s.task,
        run: s.board.runs![0],
        steps: stepsOf(s.board, 't'),
      });
    expect(tell()).toBe(urlOf(s, 1));
    send(s, { result: false });
    expect(tell()).toBe(urlOf(s, 2));
    s.issue();
    s.report('succeeded', { answer: JSON.stringify({ result: 'Better' }) });
    accept(s);
    expect(send(s, { result: false }, urlOf(s, 1))).toEqual([]);
    expect(s.step!.definition).toBe('deployed');
    expect(send(s, { result: true }, urlOf(s, 2))).toEqual([]);
    expect(s.task.status).toBe('done');
  });

  it('is told that nobody waits after the run has ended', () => {
    const s = waiting();
    send(s, {});
    expect(send(s, {}, urlOf(s, 2))).toEqual(['signal_late']);
  });

  it('has to be able to say that nothing came', () => {
    const options = [
      { id: 'late', label: 'Late' },
      { id: 'ok', label: 'OK' },
    ];
    expect(
      workflowProblems(
        text(signal({ ok: 'done' }, { data: { type: 'choice', options } })),
      ).join(),
    ).toContain('late is the way out');
  });
});

describe('a signal that does not come', () => {
  const day = { data: { type: 'json', schema: {} }, limit: '1440' };
  const pass = (s: Sim, seconds: number) => {
    s.seconds += seconds;
    return s.command(endWaiting);
  };

  it('goes its own way when there is one', () => {
    const s = waiting(text(signal({ done: 'done', late: 'rework' }, day)));
    pass(s, DAY - 60);
    expect(s.step!.definition).toBe('deployed');
    pass(s, 60);
    expect(s.step!.definition).toBe('rework');
    expect(send(s, {})).toEqual(['signal_late']);
  });

  it('asks a person otherwise, who may wait on; it still counts meanwhile', () => {
    const s = waiting(text(signal({ done: 'done' }, day)));
    pass(s, DAY);
    expect(s.step).toMatchObject({
      state: 'waiting_for_human',
      problem: 'late',
      problemDetail: 'No signal came within 1 day',
    });
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'decision',
    });
    expect(stepActions(s.board, s.task)).toEqual(['continue']);
    pass(s, 60);
    expect(s.step!.problem).toBe('late');
    const by = { kind: 'human' as const, id: 'anna' };
    s.command((b, now) =>
      continueRun(
        b,
        { taskId: 't', version: s.task.version, stepId: s.step!.id },
        by,
        now,
      ),
    );
    expect(s.step).toMatchObject({ state: 'settling', problem: null });
    pass(s, DAY - 60);
    expect(s.step!.problem).toBeNull();
    pass(s, 60);
    expect(s.step!.problem).toBe('late');
    expect(send(s, {})).toEqual([]);
    expect(s.task.status).toBe('done');
  });

  it('is waited for without an end when no limit is set', () => {
    const s = waiting();
    pass(s, 400 * DAY);
    expect(s.step!.state).toBe('settling');
  });
});

describe('a signal around a pull request', () => {
  /** A change waits for its test environment before REV looks at it. */
  const code = () => {
    const w = copy(developmentV4);
    w.blocks.developer.next.changed = 'deployed';
    w.blocks.pull_request.next.updated = 'deployed';
    w.blocks.deployed = signal({ done: 'review' });
    expect(workflowProblems(w)).toEqual([]);
    const s = new Sim({ t: [] }, w);
    s.develop(A);
    return s;
  };

  it('goes on to REV with the same commit', () => {
    const s = code();
    expect(s.step).toMatchObject({
      definition: 'deployed',
      input: { revision: A },
    });
    send(s, {});
    s.sees(A);
    expect(s.step).toMatchObject({
      definition: 'review',
      input: { revision: A },
    });
  });

  it('is not satisfied by a signal about an earlier commit', () => {
    const s = code();
    s.sees(B);
    expect(s.step).toMatchObject({
      definition: 'deployed',
      input: { revision: B },
    });
    expect(send(s, {}, urlOf(s, 1))).toEqual(['signal_late']);
    expect(send(s, {}, urlOf(s, 2))).toEqual([]);
  });

  it('gives way to people and to a merge', () => {
    const asked = code();
    asked.sees(A, { requests: [request('h1')] });
    expect(asked.step!.definition).toBe('fix');
    const merged = code();
    merged.sees(A, { state: 'merged' });
    expect(merged.task.status).toBe('done');
    expect(send(merged, {})).toEqual(['signal_late']);
  });
});

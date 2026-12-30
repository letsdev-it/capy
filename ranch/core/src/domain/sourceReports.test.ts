import { sourceReports } from './sourceReports';
import { Sim } from './workflow/sim';
import { planWithoutCode } from './workflow/workflows';

const task = (id: string, more: object) => ({
  id,
  goalId: 'n',
  title: `Do ${id}`,
  description: '',
  repo: 'acme/api',
  baseBranch: null,
  statusReason: null,
  outcome: null,
  supersededBy: null,
  version: 1,
  status: 'waiting',
  ...more,
});

describe('what is said at the board of a goal', () => {
  const board = (tasks: object[], status = 'in_progress') => {
    const s = new Sim({ t: [] }, planWithoutCode, 'plan_without_code');
    return {
      ...s.board,
      goals: [{ ...s.board.goals[0], status }],
      tasks: [...s.board.tasks, ...tasks],
    } as Sim['board'];
  };
  const of = (b: Sim['board'], link = () => undefined as string | undefined) =>
    sourceReports(b, { goalId: 'n', taskId: 't' }, link);

  it('names the tasks and the pull requests to be looked at', () => {
    const pr = {
      number: 7,
      sha: 'x',
      url: 'https://git.example/7',
      state: 'open',
    };
    const { reports, stage } = of(
      board([task('a', { status: 'needs_human', pr }), task('b', {})]),
    );
    expect(reports).toEqual([
      { key: 'taken', text: 'Capy has taken this as a goal.' },
      {
        key: 'divided:2',
        text: 'Divided into 2 tasks:\n- Do a (acme/api)\n- Do b (acme/api)',
      },
      {
        key: 'pr:a:7',
        text: 'Pull request ready for review: [#7 Do a](https://git.example/7)',
      },
    ]);
    expect(stage).toBe('started');
  });

  it('says that it is done, or that it is not', () => {
    const last = (status: string, tasks: object[] = []) => {
      const { reports, stage } = of(board(tasks, status));
      return [reports.at(-1)!.text, stage];
    };
    expect(last('done')).toEqual(['Done.', 'done']);
    expect(last('canceled')).toEqual([
      'Capy does not work on this any more.',
      null,
    ]);
    expect(last('canceled', [task('a', { status: 'failed' })])).toEqual([
      'Capy could not finish this.',
      null,
    ]);
  });
});

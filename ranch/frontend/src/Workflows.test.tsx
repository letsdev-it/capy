import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TaskWorkflowSection } from './TaskWorkflowSection';
import { Workflows } from './Workflows';
import { layoutWorkflow, START } from './workflowLayout';
import type { WorkflowView } from './workflowTypes';

const fetchMock = jest.fn();
jest.mock('@backstage/core-components', () => ({ Link: 'a' }));
jest.mock('@backstage/core-plugin-api', () => {
  // The same objects every time, as in Backstage.
  const apis: Record<string, object> = {
    discovery: { getBaseUrl: async () => '/api/capy' },
    fetch: { fetch: (...args: unknown[]) => fetchMock(...args) },
  };
  return {
    discoveryApiRef: 'discovery',
    fetchApiRef: 'fetch',
    useApi: (ref: string) => apis[ref],
  };
});

const block = (id: string, type = 'prompt') => ({
  id,
  type,
  typeTitle: type,
  ends: null,
  title: `The ${id}`,
  settings: [],
});
const way = (from: string, label: string, to: string) => ({
  from,
  output: label,
  label,
  to,
});
const workflow: WorkflowView = {
  id: 'development',
  version: 2,
  title: 'Development',
  start: 'order',
  usesRepository: true,
  blocks: [
    block('order'),
    {
      ...block('dev', 'capy'),
      typeTitle: 'Capy',
      look: { icon: 'M0 0h1v1z', color: 'blue', capy: true },
      settings: [{ label: 'Role', value: 'DEV' }],
    },
    block('people'),
    block('fix'),
    { ...block('done', 'end'), ends: 'done' },
  ],
  triggers: [{ id: 'merged', title: 'Merged', to: 'people' }],
  ways: [
    way('order', '', 'dev'),
    way('dev', 'Changed', 'people'),
    way('people', 'Changes requested', 'fix'),
    way('people', 'Conflict', 'fix'),
    way('fix', '', 'dev'),
    way('dev', 'No change', 'done'),
  ],
};

beforeAll(() => {
  // Not in jsdom; the drawing asks for its size.
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (global as any).DOMMatrixReadOnly = class {
    m22 = 1;
  };
});

describe('layoutWorkflow', () => {
  it('keeps blocks apart and joins ways between the same blocks', () => {
    const { blocks, ways } = layoutWorkflow(workflow);
    const places = [...blocks.values()];
    for (const a of places) {
      for (const b of places) {
        if (a === b) continue;
        expect(
          a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y,
        ).toBe(true);
      }
    }
    expect(ways).toHaveLength(7);
    // The start stands above the first block.
    expect(blocks.get(START)!.y).toBeLessThan(blocks.get('order')!.y);
    expect(ways.find(w => w.id === 'people>fix')?.labels).toEqual([
      'Changes requested',
      'Conflict',
    ]);
  });
});

it('leaves blocks where people have put them', () => {
  const layout = { order: { x: 5, y: 300 }, dev: { x: 0, y: 0 } };
  const { blocks, ways } = layoutWorkflow({ ...workflow, layout });
  expect(blocks.get('order')).toMatchObject(layout.order);
  expect(blocks.get('dev')).toMatchObject(layout.dev);
  // Straight up, as nothing is between them.
  const { points } = ways.find(w => w.id === 'order>dev')!;
  expect(points).toHaveLength(2);
  expect([points[0].y, points[1].y]).toEqual([300, 74]);
  // The rest is led as before.
  const before = layoutWorkflow(workflow).ways;
  const others = ways.filter(w => !w.led);
  expect(others.length).toBeGreaterThan(0);
  for (const other of others) expect(before).toContainEqual(other);
});

const renderTab = (path = '/capy?tab=workflows') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Workflows />
    </MemoryRouter>,
  );

describe('Workflows', () => {
  const other = {
    ...workflow,
    id: 'other',
    title: 'Other',
    folder: 'f2',
    openTasks: 2,
    canDelete: true,
    blocks: workflow.blocks.map(b =>
      b.id === 'fix' ? { ...b, title: 'Something else' } : b,
    ),
  };
  const list = {
    workflows: [{ ...workflow, folder: null, canDelete: false }, other],
    drafts: [
      {
        id: 'opis_zmian',
        title: 'Opis zmian',
        base: null,
        folder: 'f1',
        updatedBy: '',
        updatedAt: new Date().toISOString(),
      },
    ],
    folders: [
      { id: 'f1', name: 'Analyses', parent: null },
      { id: 'f2', name: 'Reports', parent: 'f1' },
    ],
    deleted: [{ id: 'old', title: 'Old one', version: 1 }],
  };
  const sent = () =>
    fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([url, init]) => [
        url.replace('/api/capy', ''),
        JSON.parse(init.body),
      ]);
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => ({
      ok: !!init || url.endsWith('/workflows'),
      status: 404,
      json: async () => (init ? { id: 'made' } : list),
    }));
  });
  const button = (name: string | RegExp) =>
    screen.getByRole('button', { name });
  const dialog = async () => within(await screen.findByRole('dialog'));

  it('shows workflows in their folders and the picked one beside them', async () => {
    renderTab();
    expect(await screen.findByText('The fix')).toBeInTheDocument();
    const names = within(screen.getByRole('navigation', { name: 'Workflows' }))
      .getAllByRole('button')
      .map(b => b.textContent);
    expect(names).toEqual([
      'Analyses1',
      'Reports1',
      'Otherv2',
      'Opis zmiandraft',
      'Developmentv2',
    ]);
    // The others fall back to it.
    expect(button('Delete')).toBeDisabled();
    fireEvent.click(button(/^Other/));
    expect(await screen.findByText('Something else')).toBeInTheDocument();
    expect(screen.queryByText('The fix')).not.toBeInTheDocument();
    fireEvent.click(button(/^Opis zmian/));
    expect(await screen.findByText(/only a draft so far/)).toBeInTheDocument();
  });

  it('folds a folder and lists what is in it', async () => {
    renderTab('/capy?tab=workflows&folder=f2');
    expect(await screen.findByRole('table')).toHaveTextContent('Other');
    expect(button(/^Reports/)).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(button(/^Reports/));
    expect(screen.queryByRole('button', { name: /^Otherv2/ })).toBeNull();
    // The first click on another one only picks it.
    fireEvent.click(button(/^Analyses/));
    expect(button(/^Analyses/)).toHaveAttribute('aria-expanded', 'true');
  });

  it('makes a workflow in the picked folder, with an id of its name', async () => {
    renderTab('/capy?tab=workflows&folder=f1');
    await screen.findByRole('heading', { name: 'Analyses' });
    fireEvent.click(button('New'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Workflow' }));
    const form = await dialog();
    fireEvent.change(form.getByLabelText('Name'), {
      target: { value: 'Opis zmian' },
    });
    fireEvent.click(form.getByRole('button', { name: 'Create' }));
    expect(
      await screen.findByRole('dialog', { name: 'Workflow editor' }),
    ).toBeInTheDocument();
    expect(sent()[0]).toEqual([
      '/workflows',
      { id: 'opis_zmian_2', title: 'Opis zmian', folder: 'f1' },
    ]);
  });

  it('renames a folder, but never puts it into itself', async () => {
    renderTab('/capy?tab=workflows&folder=f1');
    await screen.findByRole('heading', { name: 'Analyses' });
    fireEvent.click(button('Edit'));
    const form = await dialog();
    fireEvent.mouseDown(form.getByLabelText('Inside of'));
    expect(
      (await screen.findAllByRole('option')).map(o => o.textContent),
    ).toEqual(['No folder']);
    fireEvent.click(screen.getByRole('option', { name: 'No folder' }));
    fireEvent.change(form.getByLabelText('Name'), {
      target: { value: 'Analizy' },
    });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        ['/workflow-folders/f1', { name: 'Analizy', parent: null }],
      ]),
    );
  });

  it('says what stays before it deletes, and restores', async () => {
    renderTab('/capy?tab=workflows&workflow=other');
    await screen.findByText('Something else');
    fireEvent.click(button('Delete'));
    const asked = await dialog();
    expect(asked.getByText(/2 open tasks go on with it/)).toBeInTheDocument();
    fireEvent.click(asked.getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(sent()).toEqual([['/workflows/other/delete', {}]]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(button('Deleted (1)'));
    fireEvent.click(button('Restore Old one'));
    await waitFor(() =>
      expect(sent().at(-1)).toEqual(['/workflows/old/restore', {}]),
    );
  });

  it('moves a workflow that is dropped on a folder, or out of all', async () => {
    renderTab();
    await screen.findByText('The fix');
    const data: Record<string, string> = {};
    const dataTransfer = {
      setData: (k: string, v: string) => {
        data[k] = v;
      },
      getData: (k: string) => data[k],
    };
    fireEvent.dragStart(button(/^Development/), { dataTransfer });
    fireEvent.drop(button(/^Reports/), { dataTransfer });
    fireEvent.dragStart(button(/^Reports/), { dataTransfer });
    fireEvent.drop(screen.getByRole('navigation', { name: 'Workflows' }), {
      dataTransfer,
    });
    await waitFor(() =>
      expect(sent()).toEqual([
        ['/workflows/development/move', { folder: 'f2' }],
        ['/workflow-folders/f2', { name: 'Reports', parent: null }],
      ]),
    );
  });
});

describe('TaskWorkflowSection', () => {
  beforeEach(() => fetchMock.mockReset());

  const answer = (value: object) =>
    fetchMock.mockResolvedValue({ ok: true, json: async () => value });

  it.each(['busy', 'idle', 'retired', 'waiting_for_human'])(
    'draws a Capy that is %s in its pose',
    async status => {
      answer({
        workflow,
        run: { id: 'r', number: 1, state: 'running' },
        current: 'dev',
        waiting: false,
        visits: {},
        moves: [],
        steps: [
          {
            id: '1',
            block: 'order',
            worker: 'dev',
            iteration: 1,
            state: 'active',
            answer: null,
            capy: { name: 'cicha-ewa', status },
          },
        ],
      });
      render(<TaskWorkflowSection taskId="t1" />);
      await screen.findByText('Cicha Ewa');
      expect(document.querySelector('img')!.getAttribute('src')).toContain(
        `${status.replace(/_/g, '-')}.png`,
      );
    },
  );

  it('shows the type of a block above everything else on it', async () => {
    answer({
      workflow,
      run: null,
      current: null,
      waiting: false,
      visits: {},
      moves: [],
      steps: [],
    });
    render(<TaskWorkflowSection taskId="t1" />);
    const name = await screen.findByText('The order');
    expect(name.closest('.react-flow__node')).toHaveTextContent(
      /^promptThe order/,
    );
  });

  it('marks the block the task is at and counts the rounds', async () => {
    const step = (id: string, name: string, state: string) => ({
      id,
      block: name,
      worker: 'dev',
      iteration: 1,
      state,
      answer: null,
      capy: { name: 'ciekawska-roza', status: 'busy' },
    });
    answer({
      workflow,
      run: { id: 'r', number: 2, state: 'running' },
      current: 'dev',
      waiting: false,
      visits: { order: 1, dev: 2, fix: 1 },
      moves: [],
      steps: [step('1', 'order', 'completed'), step('2', 'fix', 'active')],
    });
    render(<TaskWorkflowSection taskId="t1" />);
    expect(
      await screen.findByText('Development, version 2 · now at The dev (DEV)'),
    ).toBeInTheDocument();
    expect(await screen.findByTitle('2 times')).toBeInTheDocument();
    expect(screen.getAllByTitle('Once')).toHaveLength(2);
    const marked = document.querySelectorAll('[aria-current="step"]');
    expect([...marked].map(m => m.textContent)).toEqual([
      '2CapyCiekawska RóżaThe dev · DEV',
    ]);
    expect(screen.getByText('Start')).toBeInTheDocument();
    expect(screen.getByText('Ciekawska Róża')).toBeInTheDocument();
    expect(document.querySelectorAll('img')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/capy/board/tasks/t1/workflow');
  });

  describe('replay', () => {
    const move = (name: string, second: number, stepId: string | null) => ({
      block: name,
      at: new Date(Date.UTC(2026, 11, 23, 10, 0, second)).toISOString(),
      stepId,
    });
    const marked = () =>
      [...document.querySelectorAll('[aria-current="step"]')].map(
        m => m.textContent,
      );
    beforeEach(() =>
      answer({
        workflow,
        run: { id: 'r', number: 1, state: 'completed' },
        current: 'done',
        waiting: false,
        visits: { order: 1, dev: 1, done: 1 },
        moves: [
          move('order', 0, '1'),
          {
            ...move('dev', 5, '1'),
            workedFrom: move('dev', 15, null).at,
          },
          move('done', 95, null),
        ],
        steps: [
          {
            id: '1',
            block: 'order',
            worker: 'dev',
            iteration: 1,
            state: 'completed',
            answer: 'Because.',
            usage: { costUsd: 0.0421, tokens: 12345 },
            capy: { name: 'cicha-ewa', status: 'retired' },
          },
        ],
      }),
    );
    afterEach(() => jest.useRealTimers());

    it('goes through the moves and stops at the last one', async () => {
      render(<TaskWorkflowSection taskId="t1" />);
      const start = await screen.findByRole('button', { name: 'Replay' });
      await screen.findByText('Cicha Ewa');
      jest.useFakeTimers();
      fireEvent.click(start);
      expect(marked()).toEqual(['1promptThe order']);
      // Nobody has taken the order yet.
      expect(screen.queryByText('Cicha Ewa')).not.toBeInTheDocument();
      act(() => jest.advanceTimersByTime(1100));
      expect(marked()).toEqual(['1CapyCicha EwaThe dev · DEV']);
      expect(screen.getByText(/\(\+5 s\)/)).toBeInTheDocument();
      expect(screen.queryByText('Because.')).not.toBeInTheDocument();
      act(() => jest.advanceTimersByTime(1100));
      expect(marked()).toEqual(['The done1']);
      expect(screen.getByText('Because.')).toBeInTheDocument();
      expect(screen.getByText(/\(\+1 min 35 s\)/)).toBeInTheDocument();
      act(() => jest.advanceTimersByTime(5000));
      expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Back to now' }));
      expect(
        screen.getByRole('button', { name: 'Replay' }),
      ).toBeInTheDocument();
    });

    it('lists the moves and shows the one picked', async () => {
      render(<TaskWorkflowSection taskId="t1" />);
      const toggle = await screen.findByRole('button', {
        name: 'Steps (3) · $0.0421',
      });
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      fireEvent.click(toggle);
      const rows = screen.getAllByRole('row').slice(1);
      expect(
        rows.map(row =>
          [...row.querySelectorAll('td')].map(x => x.textContent),
        ),
      ).toEqual([
        ['1', 'The order', '', expect.stringMatching(/:00:00/), '', '5 s', ''],
        [
          '2',
          'The dev (DEV)',
          'Cicha Ewa',
          expect.stringMatching(/\(\+5 s\)$/),
          '10 s',
          '1 min 20 s',
          '$0.0421',
        ],
        // Nothing follows the end.
        [
          '3',
          'The done',
          '',
          expect.stringMatching(/\(\+1 min 35 s\)$/),
          '',
          '',
          '',
        ],
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'The dev (DEV)' }));
      expect(marked()).toEqual(['1CapyCicha EwaThe dev · DEV']);
      fireEvent.click(toggle);
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('stops when somebody picks a move', async () => {
      render(<TaskWorkflowSection taskId="t1" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Replay' }));
      fireEvent.keyDown(screen.getByRole('slider'), { key: 'End' });
      expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
      expect(screen.getByRole('slider')).toHaveAttribute('aria-valuenow', '2');
    });
  });

  it('shows what a block gave and why a condition chose its way', async () => {
    const at = new Date().toISOString();
    answer({
      workflow,
      run: { id: 'r', number: 1, state: 'running' },
      current: 'people',
      waiting: false,
      visits: {},
      moves: [
        { block: 'dev', at, stepId: '1', workedFrom: at },
        {
          block: 'people',
          at,
          stepId: null,
          choice: {
            way: 'Otherwise',
            checks: [
              {
                text: 'REV.rejections < max_rounds (3)',
                holds: false,
                values: [{ name: 'REV.rejections', value: 4 }],
              },
            ],
          },
        },
      ],
      steps: [
        {
          id: '1',
          block: 'order',
          worker: 'dev',
          iteration: 1,
          state: 'completed',
          answer: null,
          variables: { rejections: 4, feedback: ['Too long', 'Still long'] },
          capy: null,
        },
      ],
    });
    render(<TaskWorkflowSection taskId="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Steps (2)' }));
    expect(
      screen.getByText('✗ REV.rejections < max_rounds (3) · was 4'),
    ).toBeInTheDocument();
    expect(screen.getByText('→ Otherwise')).toBeInTheDocument();
    expect(screen.queryByText('Too long')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Variables' }));
    expect(screen.getByText('rejections')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map(x => x.textContent)).toEqual([
      'Too long',
      'Still long',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Hide variables' }));
    expect(screen.queryByText('Too long')).not.toBeInTheDocument();
  });

  it('shows a block that waits for a Capy', async () => {
    const at = new Date(Date.now() - 65_000).toISOString();
    answer({
      workflow,
      run: { id: 'r', number: 1, state: 'running' },
      current: 'dev',
      waiting: true,
      visits: { order: 1, dev: 1 },
      moves: [
        { block: 'order', at, stepId: '1' },
        { block: 'dev', at, stepId: '1', workedFrom: null },
      ],
      steps: [
        {
          id: '1',
          block: 'order',
          worker: 'dev',
          iteration: 1,
          state: 'ready',
          answer: null,
          capy: null,
        },
      ],
    });
    render(<TaskWorkflowSection taskId="t1" />);
    expect(await screen.findByText('Waiting for DEV')).toBeInTheDocument();
    expect(screen.getByText(/waiting for a Capy/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Steps (2)' }));
    const cells = [...screen.getAllByRole('row')[2].querySelectorAll('td')];
    expect(cells.at(-3)).toHaveTextContent(/^1 min \d s so far$/);
    expect(cells.at(-2)).toHaveTextContent('');
  });

  it('counts the rounds of a limit', async () => {
    const limited = {
      ...workflow,
      blocks: workflow.blocks.map(b =>
        b.id === 'people'
          ? { ...b, settings: [{ label: 'Rounds', value: '3' }] }
          : b,
      ),
    };
    const value = {
      run: null,
      current: null,
      waiting: false,
      moves: [],
      steps: [],
    };
    answer({ workflow: limited, ...value, visits: { people: 2 } });
    const { unmount } = render(<TaskWorkflowSection taskId="t1" />);
    expect(await screen.findByText('Round 2 of 3')).toBeInTheDocument();
    unmount();
    answer({ workflow: limited, ...value, visits: {} });
    render(<TaskWorkflowSection taskId="t1" />);
    expect(await screen.findByText('Up to 3 rounds')).toBeInTheDocument();
  });

  it('switches between runs and restarts after showing what it does', async () => {
    const reload = jest.fn();
    const value = {
      workflow,
      current: null,
      waiting: false,
      visits: {},
      moves: [],
      steps: [],
      runs: [
        {
          number: 1,
          state: 'interrupted',
          version: 1,
          pullRequest: { number: 7, url: 'https://example.org/7' },
        },
        { number: 2, state: 'running', version: 2, pullRequest: null },
      ],
      restart: {
        workflow: { title: 'Development', version: 3 },
        interrupts: true,
        closes: 9,
      },
    };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => {
        if (init?.method === 'POST') return {};
        const number = url.endsWith('?run=1') ? 1 : 2;
        return {
          ...value,
          run: { ...value.runs[number - 1], id: `r${number}` },
        };
      },
    }));
    render(<TaskWorkflowSection taskId="t1" version={5} reload={reload} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Run 1 (interrupted)' }),
    );
    expect(await screen.findByText('PR #7')).toHaveAttribute(
      'href',
      'https://example.org/7',
    );
    expect(screen.getByText(/stopped by a restart/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Restart with latest' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Development, version 3');
    expect(dialog).toHaveTextContent('Pull request #9 is closed');
    expect(dialog).toHaveTextContent('Work in progress is stopped');
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls.find(([, x]) => x?.method)!;
    expect(url).toBe('/api/capy/board/tasks/t1/restart');
    expect(JSON.parse(init.body)).toEqual({ version: 5 });
    // Back to the newest run.
    expect(
      await screen.findByRole('button', {
        name: 'Run 2 (running)',
        pressed: true,
      }),
    ).toBeInTheDocument();
  });

  it('says when a task has not started', async () => {
    answer({
      workflow,
      run: null,
      current: null,
      visits: {},
      moves: [],
      steps: [],
    });
    render(<TaskWorkflowSection taskId="t2" />);
    expect(await screen.findByText(/not started yet/)).toBeInTheDocument();
  });

  it('shows nothing for a task from before there were runs', async () => {
    answer({ workflow: null });
    const { container } = render(<TaskWorkflowSection taskId="t3" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});

it('opens the drawing in a large window and closes it', async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({ workflows: [workflow] }),
  });
  renderTab();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Open the drawing large' }),
  );
  const large = await screen.findByRole('dialog');
  expect(within(large).getByText('Start')).toBeInTheDocument();
  fireEvent.click(
    within(large).getByRole('button', { name: 'Close the large drawing' }),
  );
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  );
});

describe('versions', () => {
  const sent: { path: string; body: any }[] = [];
  const answer = (body: object, status = 200) => ({
    ok: status < 400,
    status,
    json: async () => body,
  });
  const version = (number: number, more: object = {}) => ({
    version: number,
    current: false,
    publishedBy: null,
    createdAt: null,
    openRuns: 0,
    canClone: true,
    problems: [],
    view: { ...workflow, version: number },
    ...more,
  });
  const show = async (drafts: object[] = []) => {
    sent.length = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const path = url.replace('/api/capy', '');
      if (init) {
        sent.push({ path, body: JSON.parse(String(init.body)) });
        return answer({});
      }
      if (path === '/workflows')
        return answer({ workflows: [workflow], drafts });
      if (path.endsWith('/versions'))
        return answer({
          versions: [
            version(3, {
              publishedBy: 'user:default/ada',
              createdAt: new Date(),
            }),
            version(2, { current: true }),
            version(1, {
              canClone: false,
              view: null,
              problems: [{ block: 'fix', message: 'is not supported' }],
            }),
          ],
        });
      return answer({}, 500);
    });
    render(
      <MemoryRouter>
        <Workflows />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Versions' }));
    return within(await screen.findByRole('navigation', { name: 'Versions' }));
  };
  const button = (name: string) => screen.getByRole('button', { name });

  it('shows them and makes another one current', async () => {
    const list = await show();
    expect(list.getAllByRole('button').map(b => b.textContent)).toEqual([
      expect.stringMatching(/^Version 3ada · /),
      'Version 2currentCame with Capy',
      'Version 1Came with Capy',
    ]);
    expect(button('Make current')).toBeDisabled();

    fireEvent.click(list.getByText('Version 1'));
    expect(button('Make current')).toBeDisabled();
    expect(button('Clone as draft')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'fix: is not supported',
    );

    fireEvent.click(list.getByText('Version 3'));
    fireEvent.click(button('Make current'));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(sent).toEqual([
        { path: '/workflows/development/current', body: { version: 3 } },
      ]),
    );
  });

  it('asks before a clone replaces a draft', async () => {
    const list = await show([
      {
        id: 'development',
        title: 'Development',
        base: 2,
        revision: 7,
        updatedBy: 'ada',
        updatedAt: new Date().toISOString(),
      },
    ]);
    fireEvent.click(list.getByText('Version 3'));
    fireEvent.click(button('Clone as draft'));
    expect(sent).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() =>
      expect(sent).toEqual([
        {
          path: '/workflows/development/clone',
          body: { version: 3, revision: 7 },
        },
      ]),
    );
  });
});

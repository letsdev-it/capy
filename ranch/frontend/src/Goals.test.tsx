import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Goals } from './Goals';

const fetchMock = jest.fn();
const discovery = { getBaseUrl: async () => '/api/capy' };
const fetchApi = { fetch: fetchMock };
jest.mock('@backstage/core-plugin-api', () => ({
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) => (ref === 'discovery' ? discovery : fetchApi),
}));

const goal = (id: string, title: string, status: string) => ({
  id,
  title,
  status,
  description: `About ${title}`,
  version: 2,
});
const task = (id: string, goalId: string, title: string, status: string) => ({
  id,
  goalId,
  title,
  status,
  statusReason: null,
  outcome: null,
  version: 1,
});
const board = {
  goals: [
    goal('n1', 'Add login', 'in_progress'),
    goal('n2', 'Add billing', 'planned'),
    goal('n3', 'Old plan', 'canceled'),
  ],
  tasks: [
    task('t1', 'n1', 'Build API', 'done'),
    task('t2', 'n1', 'Build UI', 'needs_human'),
    task('t3', 'n1', 'Dropped idea', 'canceled'),
    task('t4', 'n2', 'Invoices', 'planned'),
  ],
  dependencies: [
    {
      dependent: { kind: 'goal', id: 'n2' },
      prerequisite: { kind: 'goal', id: 'n1' },
    },
  ],
  assignments: [],
  capies: [],
};
const events = {
  events: [
    {
      id: 'e1',
      kind: 'goal.status_changed',
      actor: { kind: 'foreman' },
      from: 'planned',
      to: 'in_progress',
      data: {},
      createdAt: '2026-01-01T00:00:00Z',
      version: 2,
    },
  ],
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => (url.endsWith('/events') ? events : board),
  }));
});

const open = (url = '/capy?tab=goals') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Goals />
    </MemoryRouter>,
  );

it('shows goals by status with the progress and the attention they goal', async () => {
  open();
  const running = await screen.findByRole('region', { name: 'In progress' });
  expect(within(running).getByText('Add login')).toBeInTheDocument();
  // The canceled task does not count.
  expect(running).toHaveTextContent('1 of 2 tasks done');
  expect(running).toHaveTextContent('1 needs human');
  const planned = screen.getByRole('region', { name: 'Planned' });
  expect(planned).toHaveTextContent('Waits for 1 dependency');
  expect(screen.queryByText('Old plan')).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Show canceled'));
  expect(screen.getByText('Old plan')).toBeInTheDocument();
});

it.each(['/capy?tab=goals&goal=n1', '/capy?tab=needs&need=n1'])(
  'opens the goal from %s with its tasks, relations and activity',
  async url => {
    open(url);
    const dialog = await screen.findByRole('dialog', { name: 'Goal details' });
    expect(within(dialog).getByText('Build UI')).toHaveAttribute(
      'href',
      '/capy?tab=tasks&task=t2',
    );
    const blocks = within(dialog).getByRole('region', { name: 'Blocks' });
    expect(within(blocks).getByText('Add billing')).toHaveAttribute(
      'href',
      '/capy?tab=goals&goal=n2',
    );
    await waitFor(() =>
      expect(dialog).toHaveTextContent('Planned → In progress'),
    );
    expect(fetchMock).toHaveBeenCalledWith('/api/capy/board/goals/n1/events');
  },
);

it('cancels a goal with its current version', async () => {
  open('/capy?tab=goals&goal=n2');
  fireEvent.click(await screen.findByText('Cancel goal'));
  fireEvent.click(await screen.findByText('Confirm cancel'));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/board/withdraw',
      expect.objectContaining({
        body: JSON.stringify({
          item: { kind: 'goal', id: 'n2' },
          version: 2,
          as: 'canceled',
        }),
      }),
    ),
  );
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Goal details' })).toBeNull(),
  );
});

it('shows rejections from creating a goal', async () => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST')
      return {
        ok: false,
        status: 400,
        json: async () => ({
          error: 'rejected',
          rejections: [{ code: 'missing_repo', message: 'Task needs a repo' }],
        }),
      };
    return { ok: true, json: async () => board };
  });
  open();
  fireEvent.click(await screen.findByText('New goal'));
  fireEvent.change(screen.getByLabelText('Goal title'), {
    target: { value: 'X' },
  });
  fireEvent.change(screen.getByLabelText('Task 1 title'), {
    target: { value: 'T' },
  });
  fireEvent.click(screen.getByText('Create goal'));
  expect(
    await screen.findByText('missing_repo: Task needs a repo'),
  ).toBeInTheDocument();
});

it('asks for a repository only when the workflow of a task uses one', async () => {
  const workflow = (id: string, title: string, usesRepository: boolean) => ({
    id,
    title,
    usesRepository,
  });
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => {
      if (init?.method === 'POST') return {};
      return url.endsWith('/workflows')
        ? {
            workflows: [
              workflow('development', 'Development', true),
              workflow('second_opinion', 'Second opinion', false),
            ],
          }
        : board;
    },
  }));
  open();
  fireEvent.click(await screen.findByText('New goal'));
  fireEvent.mouseDown(await screen.findByLabelText('Task 1 workflow'));
  expect(screen.getByLabelText('Task 1 repo (owner/name)')).toBeInTheDocument();
  fireEvent.click(
    await screen.findByRole('option', { name: 'Second opinion' }),
  );
  expect(
    screen.queryByLabelText('Task 1 repo (owner/name)'),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Goal title'), {
    target: { value: 'X' },
  });
  fireEvent.change(screen.getByLabelText('Task 1 title'), {
    target: { value: 'Is it?' },
  });
  fireEvent.click(screen.getByText('Create goal'));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1),
  );
  const [, init] = fetchMock.mock.calls.find(([, x]) => x?.method === 'POST')!;
  expect(JSON.parse(init.body).tasks).toEqual([
    { key: 't1', title: 'Is it?', workflow: 'second_opinion' },
  ]);
});

it('lets a Planning workflow propose the tasks', async () => {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => {
      if (init?.method === 'POST') return {};
      return url.endsWith('/workflows')
        ? {
            workflows: [
              { id: 'development', title: 'Development', usesRepository: true },
              {
                id: 'plan',
                title: 'Shop expert',
                kind: 'planning',
                usesRepository: true,
              },
            ],
          }
        : board;
    },
  }));
  open();
  fireEvent.click(await screen.findByText('New goal'));
  fireEvent.mouseDown(await screen.findByLabelText('Tasks'));
  fireEvent.click(
    await screen.findByRole('option', { name: /The Ranch Planner proposes/ }),
  );
  expect(screen.queryByLabelText('Task 1 title')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Who divides it')).toHaveTextContent(
    'Shop expert',
  );
  fireEvent.change(screen.getByLabelText('Goal title'), {
    target: { value: 'Sell more' },
  });
  fireEvent.change(screen.getByLabelText('Repo to read (owner/name)'), {
    target: { value: 'acme/shop' },
  });
  fireEvent.click(screen.getByText('Create goal'));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1),
  );
  const [, init] = fetchMock.mock.calls.find(([, x]) => x?.method === 'POST')!;
  expect(JSON.parse(init.body)).toEqual({
    title: 'Sell more',
    planning: { workflow: 'plan', repo: 'acme/shop' },
  });
});

it('keeps empty columns at full width', async () => {
  open();
  const done = await screen.findByRole('region', { name: 'Done' });
  expect(done).toHaveTextContent('Done0');
});

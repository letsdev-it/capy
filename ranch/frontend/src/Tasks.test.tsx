import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { Tasks } from './Tasks';

const fetchMock = jest.fn();
jest.mock('@backstage/core-components', () => ({ Link: 'a' }));
jest.mock('@backstage/core-plugin-api', () => ({
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) =>
    ref === 'discovery'
      ? { getBaseUrl: async () => '/api/capy' }
      : { fetch: fetchMock },
}));

const workflow = {
  workflow: {
    id: 'w',
    version: 1,
    title: 'W',
    blocks: [],
    triggers: [],
    ways: [],
  },
  run: null,
  current: null,
  waiting: false,
  visits: {},
  moves: [],
  steps: [],
};
jest.mock('./WorkflowGraph', () => () => null);

const task = (o: any) => ({
  description: null,
  baseBranch: null,
  statusReason: null,
  outcome: null,
  supersededBy: null,
  version: 3,
  repo: 'acme/app',
  ...o,
});
const board = {
  goals: [
    {
      id: 'n1',
      title: 'Add login',
      description: 'Users sign in',
      status: 'in_progress',
      supersededBy: null,
      version: 2,
    },
  ],
  tasks: [
    task({ id: 't1', goalId: 'n1', title: 'Build API', status: 'in_progress' }),
    task({ id: 't2', goalId: 'n1', title: 'Build UI', status: 'planned' }),
    task({
      id: 't3',
      goalId: 'n1',
      title: 'Review me',
      refusalReason: 'No change to the footer.',
      pr: { number: 1, sha: 'a'.repeat(40), url: 'https://example.org/pull/1' },
      status: 'needs_human',
      statusReason: 'merge',
      waitingOn: 'human:maintainer',
      waitsAt: 'Human review',
      review: {
        decision: 'approved',
        reviewers: [{ name: 'Ada', state: 'approved' }],
        checks: [{ name: 'unit', state: 'success' }],
        requests: [],
      },
    }),
    task({
      id: 't5',
      title: 'No edits',
      goalId: 'n1',
      status: 'needs_human',
      statusReason: 'pr_review',
      waitingOn: 'human:maintainer',
    }),
    task({ id: 't4', goalId: 'n1', title: 'Old idea', status: 'canceled' }),
  ],
  work: [] as any[],
  dependencies: [
    {
      dependent: { kind: 'task', id: 't2' },
      prerequisite: { kind: 'task', id: 't1' },
    },
  ],
  assignments: [
    {
      id: 'a1',
      taskId: 't1',
      role: 'developer',
      herd: 'h1',
      startedAt: '2026-01-01T00:00:00Z',
      endedAt: null,
      endReason: null,
    },
  ],
  capies: [
    {
      capyId: 'c1',
      assignmentId: 'a1',
      name: 'Mango',
      herd: 'h1',
      host: 'x',
      status: 'working',
      waitingFor: null,
      statusChangedAt: null,
      acceptedAt: null,
      retiredAt: null,
    },
  ],
};
const events = {
  events: [
    {
      id: 'e1',
      kind: 'task.status_changed',
      actor: { kind: 'system' },
      from: 'ready',
      to: 'in_progress',
      data: { reason: 'picked up' },
      createdAt: '2026-01-01T00:00:00Z',
      version: 1,
    },
  ],
};
const res = (data: unknown, status = 200) => ({
  ok: status < 400,
  status,
  statusText: 'x',
  json: async () => data,
});

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return res({ effects: [] });
    if (url.endsWith('/events')) return res(events);
    if (url.includes('/escalations?')) return res({ escalations: [] });
    if (url.endsWith('/workflow')) return res(workflow);
    return res(board);
  });
});

function TasksLocation() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Current URL">
        {location.pathname}
        {location.search}
      </output>
      <button onClick={() => navigate(-1)}>Back</button>
      <button onClick={() => navigate('/capy?tab=tasks&task=t2&keep=yes')}>
        Open Build UI link
      </button>
    </>
  );
}

const openTasks = (url = '/capy?tab=tasks') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Tasks />
      <TasksLocation />
    </MemoryRouter>,
  );

async function expectWaitsForApi() {
  const waits = await screen.findByRole('region', { name: 'Waits for' });
  expect(within(waits).getByText('Build API')).toBeInTheDocument();
}

it('syncs task details with the URL and browser history', async () => {
  openTasks('/capy?tab=tasks&task=t1&keep=yes');
  const blocks = await screen.findByRole('region', { name: 'Blocks' });
  expect(within(blocks).getByText('Build UI')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Close task'));
  expect(screen.getByLabelText('Current URL')).toHaveTextContent(
    '/capy?tab=tasks&keep=yes',
  );
  expect(
    screen.queryByRole('dialog', { name: 'Task details' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Task Build UI'));
  expect(screen.getByLabelText('Current URL')).toHaveTextContent(
    '/capy?tab=tasks&keep=yes&task=t2',
  );
  await expectWaitsForApi();
  fireEvent.click(screen.getByText('Back'));
  expect(
    screen.queryByRole('dialog', { name: 'Task details' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Open Build UI link'));
  await expectWaitsForApi();
});

it('renders columns and cards', async () => {
  openTasks();
  const col = await screen.findByRole('region', { name: 'In progress' });
  expect(within(col).getByText('Build API')).toBeInTheDocument();
  expect(within(col).getByText('Mango')).toBeInTheDocument();
  // The column title already names the status.
  expect(
    within(col).queryByText('In progress', { selector: 'button *' }),
  ).not.toBeInTheDocument();
  const planned = screen.getByRole('region', { name: 'Planned' });
  expect(
    within(planned).getByText(/Waits for 1 dependency/),
  ).toBeInTheDocument();
  expect(screen.queryByText('Old idea')).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Show canceled'));
  expect(screen.getByText('Old idea')).toBeInTheDocument();
});

it('opens the drawer with dependencies and events', async () => {
  openTasks();
  fireEvent.click(await screen.findByLabelText('Task Build UI'));
  await expectWaitsForApi();
  fireEvent.click(screen.getByLabelText('Close task'));
  fireEvent.click(await screen.findByLabelText('Task Build API'));
  const blocks = await screen.findByRole('region', { name: 'Blocks' });
  expect(within(blocks).getByText('Build UI')).toBeInTheDocument();
  const activity = screen.getByRole('region', { name: 'Activity' });
  await waitFor(() =>
    expect(activity).toHaveTextContent('Ready → In progress · picked up'),
  );
});

it('links PR decisions to the provider and hides cancellation', async () => {
  openTasks();
  fireEvent.click(await screen.findByLabelText('Task Review me'));
  expect(screen.getByText('No change to the footer.')).toBeInTheDocument();
  expect(screen.getByText('Open PR')).toHaveAttribute(
    'href',
    'https://example.org/pull/1',
  );
  expect(screen.getByText('Ada').closest('li')).toHaveTextContent('Approved');
  expect(screen.getByText('unit').closest('li')).toHaveTextContent('Success');
  expect(screen.queryByText('Approve')).not.toBeInTheDocument();
  expect(screen.queryByText('Cancel task')).not.toBeInTheDocument();
  expect(screen.queryByText('Cancel goal')).not.toBeInTheDocument();
});

it('leaves adding goals to the Goals tab', async () => {
  openTasks();
  await screen.findByLabelText('Task Build UI');
  expect(screen.queryByText('New goal')).not.toBeInTheDocument();
});

const step = (o: object) => ({
  stepId: 's1',
  step: 'implement',
  order: 'implement',
  title: 'Write the code',
  iteration: 1,
  attempt: 1,
  role: 'developer',
  capy: null,
  readyAt: '2026-01-01T00:00:00Z',
  startedAt: null,
  waiting: null,
  problem: null,
  problemDetail: null,
  causes: [],
  actions: [],
  ...o,
});

/** The board with one more task and its open step; `post` answers the POSTs. */
function serveStep(
  status: string,
  work: object,
  post: () => unknown = () => res({}),
) {
  const state = {
    ...board,
    tasks: [
      ...board.tasks,
      task({
        id: 't6',
        goalId: 'n1',
        title: 'Stuck',
        status,
        statusReason:
          { needs_human: 'decision', waiting: 'capy' }[status] ?? null,
        waitingOn:
          { needs_human: 'human:operator', waiting: 'role:reviewer' }[status] ??
          null,
      }),
    ],
    work: [step({ taskId: 't6', ...work })],
  };
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return post();
    if (url.endsWith('/events')) return res(events);
    if (url.includes('/escalations?')) return res({ escalations: [] });
    if (url.endsWith('/workflow')) return res(workflow);
    return res(state);
  });
}

const failed = {
  waiting: { kind: 'decision' },
  problem: 'no_evidence',
  actions: ['retry', 'no_change'],
};
const boardReads = () =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/capy/board').length;
const posts = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');

it('shows a review that waits for an enabled herd in Waiting', async () => {
  serveStep('waiting', {
    step: 'review',
    order: 'review',
    iteration: 2,
    attempt: 0,
    role: 'reviewer',
    waiting: { kind: 'herds_disabled' },
  });
  openTasks();
  const waiting = await screen.findByRole('region', { name: 'Waiting' });
  expect(waiting).toHaveTextContent('Review 2 · REV');
  expect(waiting).toHaveTextContent('Waiting: no enabled herd');
  expect(waiting).not.toHaveTextContent('attempt');
});

it('retries a step with the version and the step it showed', async () => {
  serveStep('needs_human', failed);
  openTasks('/capy?tab=tasks&task=t6');
  const current = await screen.findByRole('region', { name: 'Current step' });
  expect(current).toHaveTextContent('Needs your decision: no result appeared');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/board/tasks/t6/retry',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ version: 3, stepId: 's1' }),
      }),
    ),
  );
});

it('asks before it confirms that nothing has to change', async () => {
  serveStep('needs_human', failed);
  openTasks('/capy?tab=tasks&task=t6');
  fireEvent.click(
    await screen.findByRole('button', { name: 'No change needed' }),
  );
  expect(posts()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm no change' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/board/tasks/t6/no-change',
      expect.objectContaining({
        body: JSON.stringify({ version: 3, stepId: 's1' }),
      }),
    ),
  );
});

it('shows why a decision came too late and reloads', async () => {
  serveStep('needs_human', failed, () =>
    res(
      {
        error: 'stale_version',
        rejections: [{ code: 'result_found', message: 'The result arrived' }],
      },
      409,
    ),
  );
  openTasks('/capy?tab=tasks&task=t6');
  const retry = await screen.findByRole('button', { name: 'Retry' });
  const reads = boardReads();
  fireEvent.click(retry);
  expect(
    await screen.findByText('result_found: The result arrived'),
  ).toBeInTheDocument();
  await waitFor(() => expect(boardReads()).toBeGreaterThan(reads));
});

it('renders activity from before and after workflow steps', async () => {
  const event = (id: string, kind: string, to: string, data: object) => ({
    id,
    kind,
    actor: { kind: 'foreman' },
    from: null,
    to,
    data,
    createdAt: '2026-01-01T00:00:00Z',
    version: 1,
  });
  const log = [
    event('o1', 'task.status_changed', 'in_review', {}),
    event('o2', 'human.decided', 'done', { decision: 'approve' }),
    event('n1', 'step.opened', 'ready', { step: 'review', iteration: 2 }),
    event('n2', 'step.ended', 'completed', { step: 'fix', iteration: 1 }),
    event('n3', 'human.decided', 'ready', { decision: 'retry' }),
  ];
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/events')) return res({ events: log });
    if (url.includes('/escalations?')) return res({ escalations: [] });
    if (url.endsWith('/workflow')) return res(workflow);
    return res(board);
  });
  openTasks('/capy?tab=tasks&task=t1');
  const activity = await screen.findByRole('region', { name: 'Activity' });
  await waitFor(() => expect(activity).toHaveTextContent('Review 2 opened'));
  expect(activity).toHaveTextContent('In review');
  expect(activity).toHaveTextContent('Human decided: approve');
  expect(activity).toHaveTextContent('Fixes completed');
  expect(activity).toHaveTextContent('Human decided: retry');
});

it('names the wait on the card and filters by both labels', async () => {
  serveStep('waiting', { role: 'reviewer', waiting: { kind: 'free_place' } });
  openTasks();
  const human = await screen.findByRole('region', { name: 'Needs human' });
  expect(within(human).getByText('Merge')).toBeInTheDocument();
  expect(within(human).getByText('Human review')).toBeInTheDocument();
  expect(within(human).getAllByText('Maintainer')).toHaveLength(2);
  const waiting = screen.getByRole('region', { name: 'Waiting' });
  expect(waiting).toHaveTextContent('Free Capy');

  const pick = async (filter: string, option: string) => {
    fireEvent.mouseDown(screen.getByRole('button', { name: filter }));
    fireEvent.click(await screen.findByRole('option', { name: option }));
  };
  await pick('Waiting for', 'Maintainer');
  expect(screen.getByText('Review me')).toBeInTheDocument();
  expect(screen.getByText('No edits')).toBeInTheDocument();
  expect(screen.queryByText('Stuck')).not.toBeInTheDocument();
  expect(screen.queryByText('Build API')).not.toBeInTheDocument();
  await pick('Waiting type', 'Merge');
  expect(screen.queryByText('No edits')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Current URL')).toHaveTextContent(
    'on=human%3Amaintainer&waiting=merge',
  );
});

it('says how many runs keep a ready task from starting', async () => {
  fetchMock.mockImplementation(async () =>
    res({
      ...board,
      tasks: [task({ id: 't9', goalId: 'n1', title: 'Next', status: 'ready' })],
      parallel: [
        {
          workflow: 'development',
          title: 'Development',
          running: 5,
          limit: 5,
        },
      ],
    }),
  );
  openTasks();
  const ready = await screen.findByRole('region', { name: 'Ready' });
  expect(ready).toHaveTextContent(
    'Waiting for a place: 5 of 5 Development running',
  );
});

it('links a replaced task to the one that took over', async () => {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/events')) return res(events);
    if (url.includes('/escalations?')) return res({ escalations: [] });
    if (url.endsWith('/workflow')) return res(workflow);
    return res({
      ...board,
      tasks: [
        ...board.tasks,
        task({
          id: 't9',
          goalId: 'n1',
          title: 'Thirty days',
          status: 'canceled',
          statusReason: 'superseded',
          supersededBy: 't1',
        }),
      ],
    });
  });
  openTasks('/capy?tab=tasks&task=t9');
  const dialog = await screen.findByRole('dialog', { name: 'Task details' });
  expect(dialog).toHaveTextContent('Replaced by Build API');
});

it('marks a task that needs a person as failed', async () => {
  serveStep('needs_human', failed);
  openTasks('/capy?tab=tasks&task=t6');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Mark as failed' }),
  );
  fireEvent.click(await screen.findByText('Confirm failure'));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/board/withdraw',
      expect.objectContaining({
        body: JSON.stringify({
          item: { kind: 'task', id: 't6' },
          version: 3,
          as: 'failed',
        }),
      }),
    ),
  );
});

it('lets a run go on that seems to go round', async () => {
  serveStep('needs_human', {
    waiting: { kind: 'decision' },
    problem: 'loop',
    problemDetail: 'The run has passed Writer 10 times',
    actions: ['continue'],
  });
  openTasks('/capy?tab=tasks&task=t6');
  const step6 = await screen.findByRole('region', { name: 'Current step' });
  expect(step6).toHaveTextContent('The run has passed Writer 10 times');
  fireEvent.click(screen.getByRole('button', { name: 'Let it go on' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/board/tasks/t6/continue',
      expect.objectContaining({
        body: JSON.stringify({ version: 3, stepId: 's1' }),
      }),
    ),
  );
});

it('gives a Capy its budget once more', async () => {
  serveStep('needs_human', {
    waiting: { kind: 'decision' },
    problem: 'budget',
    problemDetail: 'The budget of $1.00 is used up',
    actions: ['raise'],
  });
  openTasks('/capy?tab=tasks&task=t6');
  const step6 = await screen.findByRole('region', { name: 'Current step' });
  expect(step6).toHaveTextContent('The budget of $1.00 is used up');
  fireEvent.click(
    screen.getByRole('button', { name: 'Give it the same again' }),
  );
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/board/tasks/t6/raise',
      expect.objectContaining({
        body: JSON.stringify({ version: 3, stepId: 's1' }),
      }),
    ),
  );
});

const asked = (question: object) => ({
  step: 'approval',
  order: 'ask',
  title: 'Approval',
  role: null,
  attempt: 0,
  waiting: { kind: 'decision' },
  actions: ['answer'],
  question: { comment: false, commentRequired: [], ...question },
});
const lastPost = () => JSON.parse(posts().at(-1)![1].body);

it('asks a person and wants a comment where it is needed', async () => {
  serveStep(
    'needs_human',
    asked({
      text: 'Is the text good?',
      answer: {
        type: 'choice',
        options: [
          { id: 'ok', label: 'Approve' },
          { id: 'change', label: 'Has to change' },
        ],
      },
      comment: true,
      commentRequired: ['change'],
    }),
  );
  openTasks('/capy?tab=tasks&task=t6');
  const form = await screen.findByRole('region', { name: 'Your answer' });
  expect(form).toHaveTextContent('Is the text good?');
  expect(form).toHaveTextContent('Needed for: Has to change');
  expect(
    screen.queryByRole('region', { name: 'Your decision' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Has to change' }));
  expect(posts()).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Comment'), {
    target: { value: 'Shorter' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Has to change' }));
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0][0]).toBe('/api/capy/board/tasks/t6/answer');
  expect(lastPost()).toEqual({
    version: 3,
    stepId: 's1',
    value: 'change',
    comment: 'Shorter',
  });
});

it.each([
  ['number', '12.5', 12.5],
  ['text', ' Blue ', 'Blue'],
])('takes a %s as an answer', async (type, typed, value) => {
  serveStep('needs_human', asked({ text: 'Which?', answer: { type } }));
  openTasks('/capy?tab=tasks&task=t6');
  const send = await screen.findByRole('button', { name: 'Send answer' });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Answer'), {
    target: { value: typed },
  });
  fireEvent.click(send);
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(lastPost()).toEqual({ version: 3, stepId: 's1', value });
});

it('shows where to send a signal only when asked', async () => {
  const url = 'https://capy.example.org/signals/r/deployed/1/token';
  serveStep('waiting', {
    order: 'signal',
    role: null,
    waiting: { kind: 'result' },
  });
  const serve = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    path.endsWith('/signal') ? res({ url }) : serve(path, init),
  );
  openTasks('/capy?tab=tasks&task=t6');
  const step6 = await screen.findByRole('region', { name: 'Current step' });
  expect(step6).toHaveTextContent('Waiting for a signal from outside');
  expect(step6).not.toHaveTextContent(url);
  fireEvent.click(screen.getByRole('button', { name: 'Show the address' }));
  expect(await screen.findByText(url)).toBeInTheDocument();
});

it('waits again for a signal that did not come', async () => {
  serveStep('needs_human', {
    order: 'signal',
    role: null,
    waiting: { kind: 'decision' },
    problem: 'late',
    problemDetail: 'No signal came within 1 day',
    actions: ['continue'],
  });
  openTasks('/capy?tab=tasks&task=t6');
  const step6 = await screen.findByRole('region', { name: 'Current step' });
  expect(step6).toHaveTextContent('No signal came within 1 day');
  fireEvent.click(screen.getByRole('button', { name: 'Wait again' }));
  await waitFor(() =>
    expect(posts()[0][0]).toBe('/api/capy/board/tasks/t6/continue'),
  );
});

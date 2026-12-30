import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Herds } from './Herds';

const fetchMock = jest.fn();
jest.mock('@backstage/core-components', () => ({
  Link: 'a',
  MarkdownContent: 'div',
}));
const discovery = { getBaseUrl: async () => '/api/capy' };
const fetchApi = { fetch: fetchMock };
jest.mock('@backstage/core-plugin-api', () => ({
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) => (ref === 'discovery' ? discovery : fetchApi),
}));

const json = (body: unknown) => ({ ok: true, json: async () => body });

const herd = (over: object) => ({
  name: 'up-a',
  host: 'up',
  enabled: true,
  runnerEnabled: true,
  tool: 'claude',
  model: 'opus',
  role: 'reviewer',
  maxCapies: 4,
  maxConcurrency: 2,
  withdrawnAt: null,
  activeCapies: 3,
  busyCapies: 1,
  ...over,
});
const capy = (over: object) => ({
  capyId: 'c1',
  name: 'anna',
  status: 'busy',
  waitingFor: null,
  host: 'up',
  herd: 'up-a',
  role: 'reviewer',
  taskId: 't1',
  taskTitle: 'Build API',
  goalId: 'n1',
  statusChangedAt: '2026-12-21T10:00:00Z',
  assignmentStartedAt: '2026-12-21T09:00:00Z',
  assignmentEndedAt: null,
  retiredAt: null,
  ...over,
});

let hosts: { name: string; online: boolean; enabled: boolean }[];
let herds: ReturnType<typeof herd>[];
beforeEach(() => {
  hosts = [
    { name: 'up', online: true, enabled: true },
    { name: 'down', online: false, enabled: true },
  ];
  herds = [
    herd({}),
    herd({ name: 'up-b', role: 'developer', activeCapies: 1 }),
    herd({ name: 'old', host: 'down', withdrawnAt: '2026-12-21T08:00:00Z' }),
  ];
  const capies = [
    capy({}),
    capy({
      capyId: 'c2',
      name: 'bob',
      herd: 'up-b',
      status: 'waiting_for_human',
      waitingFor: 'question',
      taskTitle: 'Choose a name',
    }),
    capy({
      capyId: 'c3',
      name: 'cara',
      status: 'retired',
      retiredAt: '2026-12-21T09:30:00Z',
    }),
  ];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      Object.assign(herds[0], JSON.parse(init.body as string));
      return json({});
    }
    if (url.endsWith('/herds')) {
      return json({ hosts, herds: herds.map(h => ({ ...h })) });
    }
    if (url.endsWith('/capies')) return json({ capies });
    if (url.includes('/session'))
      return json({
        capy: url.split('/').at(-2),
        taskId: 't1',
        executionId: null,
        entries: [],
        pending: [],
        truncated: false,
      });
    return json({ escalations: [] });
  });
});

const show = () =>
  render(
    <MemoryRouter initialEntries={['/capy?tab=herds']}>
      <Herds />
    </MemoryRouter>,
  );
const group = (name: string) =>
  screen.getByRole('rowgroup', { name: `Herd ${name}` });

it('groups Capies under their herd with its role, limits and state', async () => {
  show();
  expect(await screen.findByText('anna')).toBeInTheDocument();
  const reviewers = group('up-a');
  for (const text of ['REV', 'claude', 'opus', '3 / 4', '1 / 2', 'Online'])
    expect(reviewers).toHaveTextContent(text);
  expect(reviewers).toHaveTextContent('anna');
  expect(reviewers).toHaveTextContent('Busy');
  expect(reviewers).not.toHaveTextContent('bob');
  expect(reviewers.querySelector('a[href*=tasks]')).toHaveAttribute(
    'href',
    '/capy?tab=tasks&task=t1',
  );
  expect(group('up-b')).toHaveTextContent('Waiting for human · question');
  expect(group('old')).toHaveTextContent('Withdrawn');
});

it('folds a herd and shows ended Capies on request', async () => {
  show();
  await screen.findByText('anna');
  expect(screen.queryByText('cara')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Show 1 ended'));
  expect(screen.getByText('cara')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Capies of up-a'));
  expect(screen.queryByText('anna')).not.toBeInTheDocument();
  expect(screen.getByText('bob')).toBeInTheDocument();
});

it('searches Capies and tasks, and filters those waiting for a human', async () => {
  show();
  await screen.findByText('anna');
  const search = screen.getByLabelText('Search Capies and tasks');
  fireEvent.change(search, { target: { value: 'cara' } });
  expect(screen.getByText('cara')).toBeInTheDocument();
  expect(screen.queryByText('up-b')).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(screen.getByLabelText('Waiting for human'));
  expect(screen.getByText('bob')).toBeInTheDocument();
  expect(screen.queryByText('anna')).not.toBeInTheDocument();
});

it('opens the session history of a Capy', async () => {
  show();
  fireEvent.click(await screen.findByText('anna'));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith('/api/capy/capies/c1/session'),
  );
  expect(
    await screen.findByText('The session has no messages yet.'),
  ).toBeInTheDocument();
});

it('switches assignments of a herd and says when its host is disabled', async () => {
  hosts[0].enabled = false;
  show();
  const toggle = await screen.findByRole('checkbox', {
    name: 'New assignments for herd up-a',
  });
  expect(toggle).toBeChecked();
  expect(group('up-a')).toHaveTextContent('Host disabled');
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(fetchMock).toHaveBeenCalledWith('/api/capy/herds/up-a', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
});

it('shows when the runner disables a herd without changing the operator switch', async () => {
  herds[0].runnerEnabled = false;
  show();
  const toggle = await screen.findByRole('checkbox', {
    name: 'New assignments for herd up-a',
  });
  expect(toggle).toBeChecked();
  expect(group('up-a')).toHaveTextContent('Disabled by runner');
});

it('distinguishes inherited tags, local tags and host tools without duplicates', async () => {
  herds = [
    herd({
      ownTags: ['junior-dev', 'local'],
      inheritedTags: ['local', 'trusted'],
      capabilities: ['linux', 'docker'],
    }),
  ];
  show();
  expect(await screen.findByText('junior-dev')).toHaveAttribute(
    'title',
    'Herd tag',
  );
  expect(screen.getByText('trusted')).toHaveAttribute(
    'title',
    'Inherited from up',
  );
  expect(screen.getByText('local')).toHaveAttribute(
    'title',
    'Herd and host tag',
  );
  expect(screen.getByText('Capabilities (2)')).toBeInTheDocument();
  expect(screen.getByText('linux, docker')).toBeInTheDocument();
});

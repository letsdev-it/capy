import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BoardData, BoardTask } from './boardTypes';
import { ProposalForm } from './ProposalForm';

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

const task = { id: 't', version: 4, status: 'needs_human', repo: 'acme/app' };
const data = {
  tasks: [
    task,
    { id: 'old', title: 'Move the database', status: 'in_progress' },
    { id: 'gone', title: 'Given up', status: 'canceled' },
  ],
} as unknown as BoardData;
const tasks = [
  {
    key: 'api',
    title: 'Build API',
    description: 'All of it',
    workflow: 'development',
    repo: 'acme/app',
    note: 'Similar to an older one',
  },
  {
    key: 'page',
    title: 'Build page',
    description: 'With a form',
    workflow: 'development',
    repo: 'acme/app',
    depends_on: ['api'],
    waits_for: ['old'],
  },
];
const reload = jest.fn();
beforeEach(() => {
  reload.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.endsWith('/workflows')
        ? {
            workflows: [
              { id: 'development', title: 'Development', usesRepository: true },
              { id: 'text', title: 'Text', usesRepository: false },
              { id: 'plan', title: 'Plan', kind: 'planning' },
            ],
          }
        : {},
  }));
});
const show = (problems: string[] = []) =>
  render(
    <ProposalForm
      task={task as unknown as BoardTask}
      stepId="s"
      proposal={{ summary: 'Two steps.', tasks }}
      problems={problems}
      data={data}
      reload={reload}
    />,
  );
const sent = () => {
  const [url, init] = fetchMock.mock.calls.find(
    ([, i]) => i?.method === 'POST',
  );
  return [url, JSON.parse(init.body)];
};

it('shows the tasks to be read and accepts them as they are', async () => {
  show();
  expect(await screen.findAllByText('Development')).toHaveLength(2);
  expect(screen.getByText('Two steps.')).toBeInTheDocument();
  expect(screen.getByText('Similar to an older one')).toBeInTheDocument();
  expect(
    screen.getByText(
      'Starts after: Build API, Move the database (on the board)',
    ),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Accept 2 tasks' }));
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(sent()).toEqual([
    '/api/capy/board/tasks/t/tasks',
    { version: 4, stepId: 's', accept: true },
  ]);
});

it('sends what a person has changed', async () => {
  show();
  await screen.findAllByText('Development');
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Task 1 title'), {
    target: { value: 'Everything' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Accept the task' }));
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(sent()[1].proposal.tasks).toEqual([
    { ...tasks[1], title: 'Everything', depends_on: [] },
  ]);
});

it('needs a comment to send it back, and says what does not fit', async () => {
  show(['page: the task old was given up']);
  expect(screen.getByRole('alert')).toHaveTextContent('was given up');
  fireEvent.click(screen.getByRole('button', { name: 'Send back' }));
  expect(
    screen.getByText('Say what the Capy should change'),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('What should be different'), {
    target: { value: 'One task' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send back' }));
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(sent()[1]).toMatchObject({ accept: false, comment: 'One task' });
});

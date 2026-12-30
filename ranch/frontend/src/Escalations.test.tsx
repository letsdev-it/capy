import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Escalations } from './Escalations';

const fetchMock = jest.fn();
const discovery = { getBaseUrl: async () => '/api/capy' };
const fetchApi = { fetch: fetchMock };
jest.mock('@backstage/core-plugin-api', () => ({
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) => (ref === 'discovery' ? discovery : fetchApi),
}));

const escalation = {
  id: 'esc-1',
  taskId: 'task-1',
  capyId: 'capy-1',
  executionId: 'execution-1',
  status: 'assigned',
  category: 'permission',
  request: {
    kind: 'permission',
    id: 'request-1',
    action: 'shell',
    resources: ['git push'],
  },
  createdAt: '2026-12-20T08:00:00Z',
  target: 'human',
};

const answer = (rows: unknown[]) => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? { ok: true, json: async () => ({}) }
      : { ok: true, json: async () => ({ escalations: rows }) },
  );
};

beforeEach(() => fetchMock.mockReset());

it('shows permission history and answers an assigned request with its original id', async () => {
  answer([
    {
      ...escalation,
      id: 'previous',
      status: 'resolved',
      answeredBy: 'alice',
      answer: {
        kind: 'permission',
        id: 'old',
        decision: 'reject',
        message: 'Not now',
      },
    },
    escalation,
  ]);
  render(<Escalations taskId="task-1" />);
  expect(await screen.findByText('Answered by alice')).toBeInTheDocument();
  expect(screen.getByText('Answer: Reject — Not now')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/escalations/esc-1/answer',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          kind: 'permission',
          id: 'request-1',
          decision: 'once',
        }),
      }),
    ),
  );
  expect(fetchMock).toHaveBeenCalledWith('/api/capy/escalations?taskId=task-1');
  expect(await screen.findByText('Answer: Allow once')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
});

it('answers a form from a Capy view with required fields and their values', async () => {
  answer([
    {
      ...escalation,
      category: 'question',
      request: {
        kind: 'form',
        id: 'form-1',
        title: 'Choose a name',
        fields: [
          { key: 'name', type: 'string', title: 'Name', required: true },
        ],
      },
    },
  ]);
  render(<Escalations capyId="capy-1" />);
  const button = await screen.findByRole('button', { name: 'Send answer' });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Name *'), {
    target: { value: 'New name' },
  });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/escalations/esc-1/answer',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          kind: 'form',
          id: 'form-1',
          answer: { name: 'New name' },
        }),
      }),
    ),
  );
  expect(fetchMock).toHaveBeenCalledWith('/api/capy/escalations?capyId=capy-1');
});

it('keeps the answer controls available when answering fails', async () => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? {
          ok: false,
          status: 409,
          json: async () => ({ error: 'Request changed' }),
        }
      : { ok: true, json: async () => ({ escalations: [escalation] }) },
  );
  render(<Escalations taskId="task-1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
  expect(await screen.findByText('Request changed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
});

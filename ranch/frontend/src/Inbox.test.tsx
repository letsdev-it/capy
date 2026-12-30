import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Inbox } from './Inbox';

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

const item = (o: object) => ({
  taskId: 't1',
  title: 'Build API',
  goalTitle: 'Add login',
  repo: 'acme/app',
  detail: null,
  pullRequest: null,
  createdAt: new Date().toISOString(),
  open: true,
  ...o,
});
const items = [
  item({
    id: 'q',
    category: 'question',
    reason: 'decision',
    detail: 'Ship it?',
  }),
  item({
    id: 'r',
    category: 'review',
    reason: 'pr_review',
    title: 'Fix footer',
    pullRequest: { number: 7, url: 'https://example.org/7' },
  }),
  item({ id: 'd', category: 'result', reason: 'done', title: 'Old page' }),
  item({
    id: 'o',
    category: 'problem',
    reason: 'error',
    title: 'Broken',
    open: false,
  }),
];

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ items }),
  }));
});
const show = (url = '/capy?tab=inbox') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Inbox />
    </MemoryRouter>,
  );

it('shows what is open, then what is over', async () => {
  show();
  const open = await screen.findByRole('list', { name: 'Open' });
  expect(within(open).getAllByRole('listitem')).toHaveLength(3);
  expect(open).toHaveTextContent('Ship it?');
  expect(within(open).getByText('PR #7')).toHaveAttribute(
    'href',
    'https://example.org/7',
  );
  expect(within(open).getByText('Build API')).toHaveAttribute(
    'href',
    expect.stringContaining('task=t1'),
  );
  expect(screen.getByRole('list', { name: 'Earlier' })).toHaveTextContent(
    'Broken',
  );
});

it('shows one category, also from a link', async () => {
  show('/capy?tab=inbox&category=problem');
  expect(await screen.findByText('Nothing waits for you.')).toBeInTheDocument();
  expect(screen.getByText('Broken')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Pull requests (1)' }));
  expect(screen.getByText('Fix footer')).toBeInTheDocument();
  expect(screen.queryByText('Broken')).not.toBeInTheDocument();
});

it('lets only results be put away', async () => {
  show();
  const buttons = await screen.findAllByRole('button', {
    name: 'Mark as read',
  });
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]);
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/board/inbox/read',
      expect.objectContaining({ body: JSON.stringify({ ids: ['d'] }) }),
    ),
  );
});

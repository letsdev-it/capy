import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SpecsPage } from './SpecsPage';

const mockFetch = jest.fn();
const mockDiscover = {
  getBaseUrl: jest.fn(async () => 'https://backstage.local/api/capy'),
};

jest.mock('@backstage/core-plugin-api', () => {
  const actual = jest.requireActual('@backstage/core-plugin-api');
  return {
    ...actual,
    useApi: (ref: unknown) =>
      ref === actual.discoveryApiRef ? mockDiscover : { fetch: mockFetch },
  };
});

jest.mock('@backstage/plugin-catalog-react', () => ({
  useEntity: () => ({
    entity: { kind: 'Component', metadata: { name: 'shop' } },
  }),
}));

const source = {
  branch: 'main',
  revision: 'abc123',
  files: ['guide.md', 'index.md'],
  repo: 'team/store',
  directory: 'components/shop/docs',
  writable: true,
  canPlan: true,
};

const pull = {
  number: 42,
  title: 'Update returns',
  url: 'https://git.example/team/store/pull/42',
  state: 'open',
  revision: 'head42',
  branch: 'specs/42',
};

const answer = (value: object, status = 200) =>
  Promise.resolve({
    ok: status < 400,
    status,
    json: async () => value,
  });

function open(ranchEnabled = true) {
  render(
    <MemoryRouter
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <SpecsPage ranchEnabled={ranchEnabled} />
    </MemoryRouter>,
  );
}

function post(path: string) {
  return mockFetch.mock.calls
    .filter(([url]) => url.endsWith(path))
    .map(([, request]) => JSON.parse(request.body));
}

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation((rawUrl: string) => {
    const url = new URL(rawUrl);
    switch (url.pathname) {
      case '/api/capy/specs/source':
        return answer(source);
      case '/api/capy/specs/document':
        return answer({ content: 'Return goods within 14 days.\n' });
      case '/api/capy/specs/history':
        return answer({
          commits: [
            {
              revision: 'abc123',
              title: 'Document return window',
              author: 'Ada Nowak',
              date: '2026-01-01T10:00:00Z',
              url: 'https://git.example/team/store/commit/abc123',
            },
          ],
        });
      case '/api/capy/specs/links':
        return answer({ links: [] });
      case '/api/capy/specs/pulls':
        return answer({ pulls: [] });
      case '/api/capy/specs/proposals':
        return answer(pull);
      case '/api/capy/specs/goals':
        return answer({ goalId: 'goal-42' });
      default:
        throw new Error(`Unexpected request ${url}`);
    }
  });
});

it('previews the change, creates a pull request, and creates a goal pinned to its revision', async () => {
  const normalFetch = mockFetch.getMockImplementation()!;
  let goalCreated = false;
  mockFetch.mockImplementation((url: string, request: RequestInit) => {
    const endpoint = new URL(url).pathname;
    if (endpoint === '/api/capy/specs/goals') goalCreated = true;
    if (endpoint === '/api/capy/specs/links' && goalCreated) {
      return answer({
        links: [
          {
            goalId: 'goal-42',
            title: pull.title,
            path: 'index.md',
            pullNumber: 42,
            revision: 'head42',
            status: 'changed',
          },
        ],
      });
    }
    return normalFetch(url, request);
  });
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
  const markdown = await screen.findByRole('textbox', { name: 'Markdown' });
  expect(markdown).toHaveValue('Return goods within 14 days.\n');
  expect(mockDiscover.getBaseUrl).toHaveBeenCalledWith('capy');
  expect(mockFetch.mock.calls[0][0]).toBe(
    'https://backstage.local/api/capy/specs/source?entityRef=component%3Adefault%2Fshop',
  );
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  expect(
    await screen.findByRole('link', { name: 'Document return window' }),
  ).toHaveAttribute('href', 'https://git.example/team/store/commit/abc123');
  expect(screen.getByText('Ada Nowak')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Document' }));
  const create = screen.getByRole('button', { name: 'Create pull request' });
  expect(create).toBeDisabled();
  fireEvent.change(markdown, {
    target: { value: 'Return goods within 30 days.\n' },
  });
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Pull request title' }),
    {
      target: { value: pull.title },
    },
  );
  expect(create).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Preview diff' }));
  const diff = screen.getByLabelText('Proposed diff');
  expect(diff).toHaveTextContent('-Return goods within 14 days.');
  expect(diff).toHaveTextContent('+Return goods within 30 days.');
  fireEvent.click(create);
  fireEvent.click(screen.getByRole('button', { name: 'Pull requests' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Create goal from PR #42' }),
  );
  expect(post('/api/capy/specs/proposals')).toEqual([
    {
      entityRef: 'component:default/shop',
      path: 'index.md',
      revision: 'abc123',
      content: 'Return goods within 30 days.\n',
      title: pull.title,
      requestId: expect.any(String),
    },
  ]);

  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByRole('textbox', { name: 'Goal description' }), {
    target: { value: 'Plan rollout for the longer return window.' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Create goal' }));
  expect(
    await dialog.findByRole('link', { name: 'Open Ranch goal' }),
  ).toHaveAttribute('href', '/capy?tab=goals&goal=goal-42');
  expect(post('/api/capy/specs/goals')).toEqual([
    {
      entityRef: 'component:default/shop',
      path: 'index.md',
      pullNumber: 42,
      revision: 'head42',
      title: pull.title,
      description: 'Plan rollout for the longer return window.',
      requestId: expect.any(String),
    },
  ]);
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
  const linkedGoals = within(
    await screen.findByRole('region', { name: 'Linked Ranch goals' }),
  );
  expect(
    await linkedGoals.findByRole('link', { name: pull.title }),
  ).toHaveAttribute('href', '/capy?tab=goals&goal=goal-42');
  expect(linkedGoals.getByText('Source revision changed')).toBeInTheDocument();
});

it('reuses the proposal request ID when retrying after a failed response', async () => {
  const normalFetch = mockFetch.getMockImplementation()!;
  let first = true;
  mockFetch.mockImplementation((url: string, request: RequestInit) => {
    if (new URL(url).pathname === '/api/capy/specs/proposals' && first) {
      first = false;
      return answer({ error: { message: 'Temporary provider failure' } }, 503);
    }
    return normalFetch(url, request);
  });

  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Markdown' }), {
    target: { value: 'Return goods within 30 days.\n' },
  });
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Pull request title' }),
    {
      target: { value: pull.title },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Preview diff' }));
  const create = screen.getByRole('button', { name: 'Create pull request' });
  fireEvent.click(create);
  expect(
    await screen.findByText('Temporary provider failure'),
  ).toBeInTheDocument();
  fireEvent.click(create);
  await screen.findByRole('link', { name: '#42' });
  const proposals = post('/api/capy/specs/proposals');
  expect(proposals).toHaveLength(2);
  expect(proposals[1]).toEqual(proposals[0]);
});

it('keeps the document visible when read-only and can create a goal from a description', async () => {
  mockFetch.mockImplementationOnce(() =>
    answer({ ...source, writable: false }),
  );
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
  expect(
    await screen.findByRole('textbox', { name: 'Markdown' }),
  ).toHaveAttribute('readonly');
  expect(
    screen.queryByRole('button', { name: 'Create pull request' }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'Create goal from description' }),
  );
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByRole('textbox', { name: 'Goal title' }), {
    target: { value: 'Clarify the return deadline' },
  });
  fireEvent.change(dialog.getByRole('textbox', { name: 'Goal description' }), {
    target: { value: 'Review how the deadline is calculated.' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Create goal' }));
  await dialog.findByRole('link', { name: 'Open Ranch goal' });
  expect(post('/api/capy/specs/goals')).toEqual([
    {
      entityRef: 'component:default/shop',
      path: 'index.md',
      revision: 'abc123',
      title: 'Clarify the return deadline',
      description: 'Review how the deadline is calculated.',
      requestId: expect.any(String),
    },
  ]);
});

it.each([
  [403, 'Access to these specifications was denied'],
  [404, 'Specification source or document not found'],
])('shows a distinct source error for HTTP %s', async (status, title) => {
  mockFetch.mockImplementationOnce(() =>
    answer({ error: { message: 'Source unavailable' } }, status),
  );
  open();
  expect(await screen.findByText(title)).toBeInTheDocument();
});

it('keeps the draft after a stale revision and requires reviewing a fresh diff', async () => {
  const normalFetch = mockFetch.getMockImplementation()!;
  let latest = false;
  mockFetch.mockImplementation((url: string) => {
    const endpoint = new URL(url).pathname;
    if (endpoint === '/api/capy/specs/proposals') {
      latest = true;
      return answer({ error: { message: 'The branch advanced' } }, 409);
    }
    if (endpoint === '/api/capy/specs/source' && latest) {
      return answer({ ...source, revision: 'abc124' });
    }
    if (endpoint === '/api/capy/specs/document' && latest) {
      return answer({ content: 'Return goods within 21 days.\n' });
    }
    return normalFetch(url);
  });
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
  const markdown = await screen.findByRole('textbox', { name: 'Markdown' });
  fireEvent.change(markdown, {
    target: { value: 'Return goods within 30 days.\n' },
  });
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Pull request title' }),
    {
      target: { value: pull.title },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Preview diff' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create pull request' }));
  expect(
    await screen.findByText('The specification changed in Git'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Load latest revision' }));
  expect(await screen.findByText('abc124')).toBeInTheDocument();
  expect(markdown).toHaveValue('Return goods within 30 days.\n');
  expect(
    screen.getByRole('button', { name: 'Create pull request' }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Preview diff' }));
  expect(screen.getByLabelText('Proposed diff')).toHaveTextContent(
    '-Return goods within 21 days.',
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Create goal from description' }),
  );
  expect(
    within(screen.getByRole('dialog')).getByText('abc124'),
  ).toBeInTheDocument();
});

it('renders the README first and follows links into nested folders', async () => {
  mockFetch.mockImplementation((raw: string) => {
    const url = new URL(raw);
    if (url.pathname === '/api/capy/specs/source')
      return answer({
        ...source,
        writable: false,
        files: ['a/guide.md', 'README.md'],
      });
    if (url.pathname === '/api/capy/specs/document')
      return answer({
        content:
          url.searchParams.get('path') === 'README.md'
            ? '# Welcome\n\n[Guide](a/guide.md)'
            : '## Details',
      });
    return answer({ links: [], pulls: [], commits: [] });
  });
  open();
  await screen.findByRole('heading', { name: 'Welcome' });
  fireEvent.click(screen.getByRole('link', { name: 'Guide' }));
  await screen.findByRole('heading', { name: 'Details' });
  expect(
    await screen.findByRole('treeitem', { name: 'guide.md', selected: true }),
  ).toBeInTheDocument();
});

it('preserves the original source when switching views without editing', async () => {
  open();
  expect(
    await screen.findByRole('textbox', { name: 'Document content' }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveValue(
    'Return goods within 14 days.\n',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Visual' }));
  fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveValue(
    'Return goods within 14 days.\n',
  );
});

it('converts visual headings to Markdown and raw edits back to visual content', async () => {
  open();
  const editor = await screen.findByRole('textbox', {
    name: 'Document content',
  });
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.change(screen.getByRole('combobox', { name: 'Text style' }), {
    target: { value: '2' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
  const markdown = screen.getByRole('textbox', { name: 'Markdown' });
  expect((markdown as HTMLTextAreaElement).value).toContain(
    '## Return goods within 14 days.',
  );
  fireEvent.change(markdown, {
    target: { value: '### Revised heading\n\n**bold**\n' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Visual' }));
  expect(
    screen.getByRole('heading', { level: 3, name: 'Revised heading' }),
  ).toBeVisible();
  expect(screen.getByText('bold').tagName).toBe('STRONG');
});

it('expands without remounting the editor and returns on Escape', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
  const field = screen.getByRole('textbox', {
    name: 'Markdown',
  }) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'Local editing' } });
  field.focus();
  field.setSelectionRange(2, 5);
  fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
  const modal = screen.getByRole('dialog', { name: 'Capy Specs' });
  expect(modal).toContainElement(field);
  expect(field.selectionStart).toBe(2);
  expect(field.selectionEnd).toBe(5);
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toBe(field);
  expect(field).toHaveValue('Local editing');
});

it('omits goal creation and linked goals when Ranch is disabled', async () => {
  const normalFetch = mockFetch.getMockImplementation()!;
  mockFetch.mockImplementation((url: string, request: RequestInit) =>
    new URL(url).pathname === '/api/capy/specs/pulls'
      ? answer({ pulls: [pull] })
      : normalFetch(url, request),
  );
  open(false);
  await screen.findByRole('button', { name: 'Raw' });
  expect(
    screen.queryByRole('button', { name: 'Create goal from description' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Goals' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Pull requests' }));
  expect(
    await screen.findByRole('link', { name: '#42 Update returns' }),
  ).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Create goal from PR #42' }),
  ).not.toBeInTheDocument();
  expect(
    mockFetch.mock.calls.some(([url]) => url.includes('/specs/links')),
  ).toBe(false);
});

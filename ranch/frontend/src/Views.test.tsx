import { createTheme, ThemeProvider } from '@material-ui/core/styles';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Capies } from './Capies';
import { CatalogCapies } from './CatalogCapies';

let catalogEntity: { kind: string; metadata: { name: string } };
jest.mock('@backstage/plugin-catalog-react', () => ({
  useEntity: () => ({ entity: catalogEntity }),
}));
import { Overview } from './Overview';

const fetchMock = jest.fn();
jest.mock('@backstage/core-components', () => ({
  Link: 'a',
  MarkdownContent: 'div',
}));
// Stable objects, as the real hooks give: a new one on every render would
// make effects that depend on them run forever.
const discovery = { getBaseUrl: async () => '/api/capy' };
const fetchApi = { fetch: fetchMock };
jest.mock('@backstage/core-plugin-api', () => ({
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) => (ref === 'discovery' ? discovery : fetchApi),
}));

const json = (body: unknown) => ({ ok: true, json: async () => body });
const answer = (routes: Record<string, unknown>) =>
  fetchMock.mockImplementation(async (url: string) => {
    const path = url.replace('/api/capy', '');
    if (path in routes) return json(routes[path]);
    return {
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({}),
    };
  });
const show = (ui: JSX.Element) =>
  // The host app always provides a theme, which CapyTheme extends.
  render(
    <ThemeProvider theme={createTheme()}>
      <MemoryRouter initialEntries={['/capy']}>{ui}</MemoryRouter>
    </ThemeProvider>,
  );

beforeAll(() => {
  // jsdom does not scroll.
  Element.prototype.scrollIntoView = jest.fn();
});
beforeEach(() => fetchMock.mockReset());

describe('Overview', () => {
  it('shows the counts of hosts, herds, Capies and tasks, and links to the tasks', async () => {
    answer({
      '/overview': {
        hosts: { online: 1, total: 2 },
        capacity: { hosts: [], herds: [] },
        tasks: { ready: 1, planned: 0 },
        activity: [
          {
            id: 'one',
            title: 'Review me',
            status: 'needs_human',
            updatedAt: '2026-12-21T00:00:00Z',
          },
          {
            id: 'two',
            title: 'Next',
            status: 'ready',
            updatedAt: '2026-12-20T00:00:00Z',
          },
        ],
      },
    });
    show(<Overview />);
    expect(await screen.findByText('Online hosts')).toBeInTheDocument();
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText('1 ready · 0 planned')).toBeInTheDocument();
    expect(screen.getByText('Needs attention')).toBeInTheDocument();
    expect(screen.getAllByText('Review me')).toHaveLength(2);
    expect(screen.getAllByText('Review me')[0]).toHaveAttribute(
      'href',
      '/capy?tab=tasks&task=one',
    );
    expect(screen.getAllByText('one')).toHaveLength(2);
  });

  it('says when the overview cannot be loaded', async () => {
    answer({});
    show(<Overview />);
    expect(
      await screen.findByText(/Could not load the overview/),
    ).toBeInTheDocument();
  });
});

describe('Capies', () => {
  const row = (over: object) => ({
    capyId: 'c1',
    name: 'anna',
    status: 'busy',
    waitingFor: null,
    host: 'up',
    herd: 'up-a',
    role: 'developer',
    taskId: 't1',
    taskTitle: 'Build API',
    goalId: 'n1',
    statusChangedAt: '2026-12-21T10:00:00Z',
    assignmentStartedAt: '2026-12-21T09:00:00Z',
    assignmentEndedAt: null,
    retiredAt: null,
    ...over,
  });

  it.each([
    ['AgentHost', 'UP', ['anna', 'bob'], ['cara']],
    ['AgentHerd', 'up-a', ['anna'], ['bob', 'cara']],
  ])(
    'scopes the catalog Capies tab for %s',
    async (kind, name, visible, hidden) => {
      catalogEntity = { kind, metadata: { name } };
      answer({
        '/capies': {
          capies: [
            row({}),
            row({ capyId: 'c2', name: 'bob', herd: 'up-b' }),
            row({ capyId: 'c3', name: 'cara', host: 'down', herd: 'down-a' }),
          ],
        },
      });
      show(<CatalogCapies />);
      for (const agent of visible)
        expect(await screen.findByText(agent)).toBeInTheDocument();
      for (const agent of hidden)
        expect(screen.queryByText(agent)).not.toBeInTheDocument();
    },
  );

  it('says when there are no Capies', async () => {
    answer({ '/capies': { capies: [] } });
    show(<Capies scope={{ field: 'host', name: 'up' }} />);
    expect(
      await screen.findByText('This entity has no Capies right now.'),
    ).toBeInTheDocument();
  });
});

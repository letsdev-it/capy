import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CapyPage } from './CapyPage';

let mockOpen = 0;
let mockPalette: string | undefined;
const mockFetch = jest.fn(async (_url: string, _init?: RequestInit) => ({
  ok: mockPalette !== undefined,
  status: mockPalette === undefined ? 404 : 200,
  json: async () => ({ value: mockPalette }),
}));
const mockDiscovery = {
  getBaseUrl: async () => 'http://localhost/user-settings',
};
const mockFetchApi = { fetch: mockFetch };
jest.mock('@backstage/core-plugin-api', () => ({
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) => (ref === 'discovery' ? mockDiscovery : mockFetchApi),
}));
jest.mock('@backstage/core-components', () => ({ Content: 'div' }));
jest.mock('@letsdev-it/capy-ranch', () => {
  const { createContext } = jest.requireActual('react');
  const { useSearchParams } = jest.requireActual('react-router-dom');
  return {
    RefreshContext: createContext({ tick: 0 }),
    useOpenCount: () => mockOpen,
    ranchTabs: [
      {
        id: 'overview',
        label: 'Overview',
        View: () => <div>Overview view</div>,
      },
      { id: 'inbox', label: 'Inbox', View: () => <div>Inbox view</div> },
      { id: 'goals', label: 'Goals', View: () => <div>Goals view</div> },
      {
        id: 'tasks',
        label: 'Tasks',
        View: () => {
          const [params] = useSearchParams();
          return <div>Tasks view {params.get('task')}</div>;
        },
      },
      {
        id: 'workflows',
        label: 'Workflows',
        View: () => <div>Workflows view</div>,
      },
      { id: 'herds', label: 'Herds', View: () => <div>Herds view</div> },
    ],
  };
});
jest.mock('./Settings', () => ({ Settings: () => <div>Settings view</div> }));

const open = (url = '/capy', ranchEnabled = true) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <CapyPage ranchEnabled={ranchEnabled} />
    </MemoryRouter>,
  );

describe('CapyPage', () => {
  afterEach(() => {
    mockPalette = undefined;
    mockFetch.mockClear();
  });

  it('applies the saved palette', async () => {
    mockPalette = 'slate';
    const { container } = open();
    await waitFor(() =>
      expect(container.querySelector('[data-palette]')).toHaveAttribute(
        'data-palette',
        'slate',
      ),
    );
    expect(mockFetch.mock.calls[0][0]).toBe(
      'http://localhost/user-settings/buckets/capy/keys/palette',
    );
  });

  it('prefers the URL preview to the saved palette', async () => {
    mockPalette = 'slate';
    const { container } = open('/capy?palette=lagoon');
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(container.querySelector('[data-palette]')).toHaveAttribute(
      'data-palette',
      'lagoon',
    );
  });

  it('hides the palette switcher by default', () => {
    open();
    ['Backstage', 'Outline', 'Slate', 'Lagoon', 'Woodland', 'Dusk'].forEach(
      name => {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      },
    );
  });

  it('switches preview palettes while preserving the task', () => {
    open('/capy?palette=lagoon&tab=tasks&task=t1');
    ['Backstage', 'Outline', 'Slate', 'Lagoon', 'Woodland', 'Dusk'].forEach(
      name => {
        expect(screen.getByRole('button', { name })).toBeInTheDocument();
      },
    );
    expect(screen.getByRole('button', { name: 'Lagoon' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dusk' }));
    expect(screen.getByRole('button', { name: 'Dusk' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Lagoon' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByText('Tasks view t1')).toBeInTheDocument();
  });

  it.each(['slate', 'outline'])('opens %s from a preview link', id => {
    open(`/capy?palette=${id}`);
    expect(
      screen.getByRole('button', { name: new RegExp(id, 'i') }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('has no tabs of the removed old flow', () => {
    open();
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual([
      'Overview',
      'Inbox',
      'Goals',
      'Tasks',
      'Workflows',
      'Herds',
      'Settings',
    ]);
  });

  it.each([
    ['overview', 'Overview view'],
    ['inbox', 'Inbox view'],
    ['goals', 'Goals view'],
    ['needs', 'Goals view'],
    ['tasks', 'Tasks view'],
    ['workflows', 'Workflows view'],
    ['herds', 'Herds view'],
    ['settings', 'Settings view'],
  ])('renders the %s tab', (tab, text) => {
    open(`/capy?tab=${tab}`);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it.each(['board', 'capies'])('has no %s tab any more', tab => {
    open(`/capy?tab=${tab}`);
    expect(screen.getByText('Overview view')).toBeInTheDocument();
  });

  it('opens shared settings when a Ranch deep link is used with Ranch disabled', async () => {
    open('/capy?tab=tasks&task=t1', false);
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'Settings',
    ]);
    expect(screen.getByText('Settings view')).toBeInTheDocument();
    expect(screen.queryByText('Tasks view t1')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Refresh Capy Ranch' }),
    ).not.toBeInTheDocument();
  });

  it('says in the tab how much waits', () => {
    mockOpen = 2;
    open();
    expect(screen.getByRole('tab', { name: 'Inbox (2)' })).toBeInTheDocument();
    mockOpen = 0;
  });

  it('opens a task from a link', () => {
    open('/capy?tab=tasks&task=t1');
    expect(screen.getByText('Tasks view t1')).toBeInTheDocument();
  });
});

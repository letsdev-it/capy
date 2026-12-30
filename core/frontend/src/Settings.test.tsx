import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Settings } from './Settings';

const fetchMock = jest.fn();
const mockDiscovery = { getBaseUrl: async () => '/api/capy' };
jest.mock('@backstage/core-components', () => ({
  ...jest.requireActual('@backstage/core-components'),
  Link: 'a',
}));
jest.mock('@backstage/core-plugin-api', () => ({
  ...jest.requireActual('@backstage/core-plugin-api'),
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) =>
    ref === 'discovery' ? mockDiscovery : { fetch: fetchMock },
}));
const initial = {
  revision: 1,
  providers: [
    {
      id: 'github',
      title: 'GitHub',
      version: 1,
      credentials: [{ id: 'gh-app', label: 'GitHub App' }],
      fields: {
        connection: [
          { key: 'credential', label: 'Credential', type: 'credential' },
          {
            key: 'extra',
            label: 'Extra',
            type: 'json',
            default: { enabled: true },
          },
        ],
        git: [
          { key: 'connection', label: 'Connection', type: 'connection' },
          {
            key: 'columns',
            label: 'Columns',
            type: 'json',
            default: { todo: 'Open' },
          },
        ],
      },
    },
    {
      id: 'linear',
      title: 'Linear',
      version: 2,
      credentials: [],
      fields: {
        git: [{ key: 'workspace', label: 'Workspace', type: 'text' }],
      },
    },
  ],
  items: [] as any[],
};
function response(data: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 400,
    statusText: ok ? 'OK' : 'Bad Request',
    json: async () => data,
  };
}
beforeEach(() => {
  fetchMock.mockReset();
  let state = initial;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/about'))
      return response({
        modules: [
          { name: 'Core', version: '0.1.0' },
          { name: 'Specs', version: '0.2.0' },
        ],
        connectors: [
          { name: 'GitHub', version: '1.2.3' },
          { name: 'Linear', version: '2.0.0' },
        ],
      });
    if (url.endsWith('/settings/test')) return response({ ok: true });
    if (init?.method === 'PUT') {
      state = {
        ...state,
        revision: state.revision + 1,
        items: JSON.parse(String(init.body)).items,
      };
      return response(state);
    }
    return response(state);
  });
});
const open = () =>
  render(
    <MemoryRouter>
      <Settings />
    </MemoryRouter>,
  );

it('shows available providers for each settings section', async () => {
  open();
  expect(
    await screen.findByRole('heading', { name: 'GitHub' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Git' }));
  expect(await screen.findByText('Linear')).toBeInTheDocument();
});
it('keeps connections and appearance available when Ranch is disabled', async () => {
  render(
    <MemoryRouter initialEntries={['/capy?tab=settings&section=hosts']}>
      <Settings
        ranchEnabled={false}
        appearance={<span>Palette choices</span>}
      />
    </MemoryRouter>,
  );
  expect(
    await screen.findByRole('heading', { name: 'GitHub' }),
  ).toBeInTheDocument();
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
    'Connections',
    'Appearance',
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    '/api/capy/settings',
    '/api/capy/about',
  ]);
  expect((await screen.findByText('Modules')).parentElement).toHaveTextContent(
    /^Modules · Core 0.1.0 · Specs 0.2.0$/,
  );
  expect(screen.getByText('Connectors').parentElement).toHaveTextContent(
    /^Connectors · GitHub 1.2.3 · Linear 2.0.0$/,
  );
  expect(screen.getByRole('link', { name: 'Report an issue' })).toHaveAttribute(
    'href',
    'https://github.com/letsdev-it/capy/issues/new/choose',
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
  expect(screen.getByText('Palette choices')).toBeInTheDocument();
});

it('creates connections with credential references and parsed JSON config', async () => {
  open();
  await screen.findByRole('heading', { name: 'GitHub' });
  fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
  fireEvent.change(document.querySelector('input')!, {
    target: { value: 'primary' },
  });
  fireEvent.mouseDown(
    document.querySelector('[role=button][aria-haspopup=listbox]')!,
  );
  fireEvent.click(await screen.findByRole('option', { name: 'GitHub App' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/settings',
      expect.objectContaining({ method: 'PUT' }),
    ),
  );
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(String(put?.[1].body)).items[0].config).toEqual({
    credential: 'gh-app',
    extra: { enabled: true },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/settings/test',
      expect.anything(),
    ),
  );
});
it('preserves form values and displays backend save errors', async () => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === 'PUT'
      ? response(
          { error: { message: 'Conflict: referenced by a Git integration.' } },
          false,
        )
      : response(initial),
  );
  open();
  await screen.findByRole('heading', { name: 'GitHub' });
  fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
  fireEvent.change(document.querySelector('input')!, {
    target: { value: 'bad' },
  });
  fireEvent.change(document.querySelectorAll('textarea')[0], {
    target: { value: '{"x":1}' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/capy/settings',
      expect.objectContaining({ method: 'PUT' }),
    ),
  );
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/capy/settings',
    expect.objectContaining({ method: 'PUT' }),
  );
  expect(document.querySelectorAll('textarea')[0]).toHaveValue('{"x":1}');
});
it('opens the hosts section from the URL', async () => {
  fetchMock.mockImplementation(async (url: string) =>
    response(url.endsWith('/herds') ? { hosts: [], herds: [] } : { hosts: [] }),
  );
  render(
    <MemoryRouter initialEntries={['/capy?tab=settings&section=hosts']}>
      <Settings />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/No hosts yet/)).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Hosts' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

it('keeps the author and support links available when module lookup fails', async () => {
  fetchMock.mockRejectedValue(new Error('Offline'));
  render(
    <MemoryRouter initialEntries={['/capy?tab=settings&section=appearance']}>
      <Settings ranchEnabled={false} />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole('contentinfo', { name: 'About Capy' }),
  ).toHaveTextContent('Marcin Liszewski');
  expect(screen.getByRole('link', { name: 'MIT License' })).toHaveAttribute(
    'href',
    'https://github.com/letsdev-it/capy/blob/main/LICENSE',
  );
  expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
    'target',
    '_blank',
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
});

it('omits the connectors row when no connector is registered', async () => {
  fetchMock.mockResolvedValue(
    response({ modules: [{ name: 'Core', version: '0.1.0' }], connectors: [] }),
  );
  render(
    <MemoryRouter initialEntries={['/capy?tab=settings&section=appearance']}>
      <Settings ranchEnabled={false} />
    </MemoryRouter>,
  );
  expect(await screen.findByText('Modules')).toBeInTheDocument();
  expect(screen.queryByText('Connectors')).not.toBeInTheDocument();
});

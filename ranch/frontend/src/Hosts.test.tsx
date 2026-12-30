import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Hosts } from './Hosts';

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

const host = (name: string, online: boolean) => ({
  name,
  online,
  enabled: true,
  lastHeartbeatAt: null,
  registeredAt: '2026-12-21T09:00:00Z',
  registration: { type: 'server', os: 'linux', gui: false, capabilities: [] },
});
let putFails = false;
let enrollmentStatus = 200;
beforeEach(() => {
  putFails = false;
  enrollmentStatus = 200;
  const hosts = [host('up', true), host('down', false)];
  const enrolled = [
    { host: 'up', revoked: false },
    { host: 'new', revoked: false },
    { host: 'down', revoked: true },
  ];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      if (putFails)
        return { ok: false, status: 503, statusText: 'Unavailable' };
      Object.assign(hosts[0], JSON.parse(init.body as string));
      return json({});
    }
    if (init?.method === 'DELETE') {
      enrolled[0].revoked = true;
      return json({});
    }
    if (url.endsWith('/enrollment/tokens'))
      return json({ token: 'once', expiresAt: '2026-12-22T10:00:00Z' });
    if (url.endsWith('/enrollment/hosts'))
      return enrollmentStatus === 200
        ? json({ hosts: enrolled.map(h => ({ ...h })) })
        : { ok: false, status: enrollmentStatus, statusText: 'Forbidden' };
    return json({
      hosts: hosts.map(h => ({ ...h })),
      herds: [{ name: 'a', host: 'up', withdrawnAt: null }],
    });
  });
});

const show = () =>
  render(
    <MemoryRouter>
      <Hosts />
    </MemoryRouter>,
  );
const line = (name: string) => screen.getByText(name).closest('tr')!;

it('joins the state of hosts with their access', async () => {
  show();
  await screen.findByText('new');
  await screen.findByText('up');
  expect(line('up')).toHaveTextContent('server, linux');
  expect(line('up')).toHaveTextContent('Online');
  expect(line('up')).toHaveTextContent('Active');
  expect(line('down')).toHaveTextContent('Offline');
  expect(line('down')).toHaveTextContent('Revoked');
  // Enrolled, but its runner has not reported yet.
  expect(line('new')).toHaveTextContent('never');
});

it('switches assignments of a host and reports a failure', async () => {
  show();
  const toggle = await screen.findByRole('checkbox', {
    name: 'New assignments for host up',
  });
  putFails = true;
  fireEvent.click(toggle);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not update up (503 Unavailable).',
  );
  expect(toggle).toBeChecked();
  await waitFor(() => expect(toggle).toBeEnabled());
  putFails = false;
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(fetchMock).toHaveBeenCalledWith('/api/capy/hosts/up', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
});

it('generates a registration token', async () => {
  show();
  const add = await screen.findByRole('button', { name: 'Add host' });
  await waitFor(() => expect(add).toBeEnabled());
  fireEvent.click(add);
  expect(await screen.findByDisplayValue('once')).toBeInTheDocument();
});

it('revokes access after a confirmation', async () => {
  show();
  await screen.findByText('new');
  fireEvent.click(
    [...line('up').querySelectorAll('button')].find(
      b => b.textContent === 'Revoke access',
    )!,
  );
  expect(
    await screen.findByText('Revoke runner credentials for up?'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getAllByText('Revoke access').at(-1)!);
  await waitFor(() => expect(line('up')).toHaveTextContent('Revoked'));
  expect(fetchMock).toHaveBeenCalledWith('/api/capy/enrollment/hosts/up', {
    method: 'DELETE',
  });
});

it('keeps showing hosts to someone who may not manage enrollment', async () => {
  enrollmentStatus = 403;
  show();
  expect(await screen.findByText('up')).toBeInTheDocument();
  expect(
    await screen.findByText(
      'You are not authorized to manage host enrollment.',
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add host' })).toBeDisabled();
});

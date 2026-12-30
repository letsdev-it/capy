import { act, render, screen } from '@testing-library/react';
import { runtimeState, useRuntimeStatus } from './useRuntimeStatus';

const fetchMock = jest.fn();
const discovery = { getBaseUrl: async () => '/api/capy' };
const fetchApi = { fetch: fetchMock };
jest.mock('@backstage/core-plugin-api', () => ({
  discoveryApiRef: 'discovery',
  fetchApiRef: 'fetch',
  useApi: (ref: string) => (ref === 'discovery' ? discovery : fetchApi),
}));

const host = (name: string, online: boolean) => ({
  name,
  online,
  lastHeartbeatAt: null,
  registeredAt: '2026-12-21T09:00:00Z',
  registration: { type: 'server', os: 'linux', gui: false, capabilities: [] },
});
const herd = (name: string, hostName: string, withdrawnAt: string | null) => ({
  name,
  host: hostName,
  tool: 'claude',
  model: null,
  role: 'developer',
  maxCapies: 2,
  maxConcurrency: 1,
  withdrawnAt,
  activeCapies: 0,
  busyCapies: 0,
});

function State({ kind, name }: { kind: string; name: string }) {
  const { status, error } = useRuntimeStatus(kind, name);
  const value = status ? runtimeState(status) : 'unknown';
  return <span>{`${name}: ${error ? 'unavailable' : value}`}</span>;
}

describe('useRuntimeStatus', () => {
  let now = Date.now();
  beforeEach(() => {
    jest.useFakeTimers();
    now += 60_000;
    jest.setSystemTime(now);
    fetchMock.mockReset();
  });

  afterEach(() => jest.useRealTimers());

  it('derives the state of hosts and herds from one request', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        hosts: [host('up', true), host('down', false)],
        herds: [
          herd('up-a', 'up', null),
          herd('down-a', 'down', null),
          herd('up-old', 'up', '2026-12-20T00:00:00Z'),
        ],
      }),
    });
    render(
      <>
        <State kind="AgentHost" name="UP" />
        <State kind="AgentHost" name="down" />
        <State kind="AgentHerd" name="up-a" />
        <State kind="AgentHerd" name="down-a" />
        <State kind="AgentHerd" name="up-old" />
        <State kind="AgentHerd" name="nobody" />
      </>,
    );
    for (const text of [
      'UP: online',
      'down: offline',
      'up-a: online',
      'down-a: offline',
      'up-old: withdrawn',
    ]) {
      expect(await screen.findByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText('nobody: unknown')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/capy/herds');
  });

  it('clears status when polling fails and when the entity changes', async () => {
    const response = {
      ok: true,
      json: async () => ({
        hosts: [host('up', true), host('down', false)],
        herds: [],
      }),
    };
    fetchMock.mockResolvedValue(response);
    const { rerender } = render(<State kind="AgentHost" name="up" />);
    expect(await screen.findByText('up: online')).toBeInTheDocument();

    fetchMock.mockRejectedValue(new Error('Core unreachable'));
    await act(async () => {
      jest.advanceTimersByTime(15_000);
    });
    expect(screen.getByText('up: unavailable')).toBeInTheDocument();

    fetchMock.mockResolvedValue(response);
    rerender(<State kind="AgentHost" name="down" />);
    expect(screen.getByText('down: unknown')).toBeInTheDocument();
    expect(await screen.findByText('down: offline')).toBeInTheDocument();
  });
});

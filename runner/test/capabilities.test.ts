import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arch, platform } from 'node:os';
import { probeHost } from '../src/capabilities.ts';

test('probes backend-selected executables using host credentials and refreshes on reconnect', async () => {
  let available = true;
  const request: typeof fetch = async (url, options) => {
    assert.equal(
      url,
      'https://example.org/api/capy/enrollment/hosts/box/capability-checks',
    );
    assert.equal(
      new Headers(options?.headers).get('authorization'),
      'Bearer capy_host_example',
    );
    assert.equal(options?.redirect, 'error');
    return Response.json({
      checks: [
        { name: 'python', command: 'python3' },
        { name: 'docker', command: 'docker' },
      ],
    });
  };
  const run = () =>
    probeHost(
      'https://example.org/',
      'box',
      'capy_host_example',
      () => {},
      request,
      cmd => available && cmd === 'python3',
    );
  const first = await run();
  assert.ok(first.capabilities.includes(arch()));
  assert.ok(first.capabilities.includes(platform()));
  assert.ok(first.capabilities.includes('python'));
  assert.ok(!first.capabilities.includes('docker'));
  available = false;
  assert.ok(!(await run()).capabilities.includes('python'));
});

test('rejects scripts, paths and arguments before probing any tool', async () => {
  for (const command of [
    'git --version',
    '/bin/sh',
    '../bin',
    'echo;whoami',
    '$(pwd)',
  ]) {
    await assert.rejects(
      probeHost(
        'https://example.org',
        'box',
        'key',
        () => {},
        async () => Response.json({ checks: [{ name: 'git', command }] }),
        () => assert.fail(),
      ),
      /Invalid capability/,
    );
  }
});

test('legacy server reports only system facts, authentication errors propagate', async () => {
  const legacy = await probeHost(
    'https://example.org',
    'box',
    'key',
    () => {},
    async url => {
      assert.equal(
        url,
        'https://example.org/api/capy/hosts/box/capability-checks',
      );
      return new Response(null, { status: 404 });
    },
  );
  assert.ok(legacy.capabilities.includes(platform()));
  await assert.rejects(
    probeHost(
      'https://example.org',
      'box',
      'key',
      () => {},
      async () => new Response(null, { status: 403 }),
    ),
    /403/,
  );
});

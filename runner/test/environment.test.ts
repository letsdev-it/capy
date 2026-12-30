import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { it } from 'node:test';
import { OpenCodeAdapter } from '../src/adapters/opencode.ts';

it('gives the shell of a session PATH, but none of the account logins', async () => {
  let body: any;
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', d => (text += d));
    req.on('end', () => {
      body = JSON.parse(text);
      res.end();
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const before = { ...process.env };
  try {
    process.env.GITHUB_TOKEN = 'personal';
    process.env.SSH_AUTH_SOCK = '/tmp/agent';
    const adapter = new OpenCodeAdapter({ model: 'p/m', log: () => {} });
    (adapter as any).baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await adapter.setEnvironment('s1', '/work', { GH_TOKEN: 'issued', HOME: '/override' });
  } finally {
    process.env = before;
    server.close();
  }
  assert.equal(body.variables.PATH, before.PATH);
  assert.equal(body.variables.GH_TOKEN, 'issued');
  assert.equal(body.variables.HOME, '/override');
  assert.ok(!('GITHUB_TOKEN' in body.variables) && !('SSH_AUTH_SOCK' in body.variables));
});

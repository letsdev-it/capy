import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { removeCredentialEnv, resolveCredential } from '../src/credentials.ts';

const yaml = `
backstage: { url: http://localhost:7007, tokenEnv: CUSTOM_RUNNER_TOKEN }
host: { name: box, type: server, os: linux, gui: false }
herds:
  - { name: box-opencode, tool: opencode, model: lmstudio/example, role: developer, maxCapies: 2, maxConcurrency: 1 }
`;

describe('runner credentials', () => {
  it('enrolls once, reuses the saved credential and supports explicitly enrolling again', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const configPath = join(dir, 'capy.conf');
    writeFileSync(configPath, yaml);
    const config = loadConfig(configPath);
    const path = join(config.dataDir, 'credential-box.json');
    const calls: unknown[] = [];
    const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), redirect: init.redirect });
      return Response.json({ credential: `capy_host_${calls.length}` });
    });

    await assert.rejects(resolveCredential(config, {}), /CAPY_REGISTRATION_TOKEN/);
    assert.equal(await resolveCredential(config, { CUSTOM_RUNNER_TOKEN: 'legacy' }), 'legacy');
    assert.equal(await resolveCredential(config, { CAPY_REGISTRATION_TOKEN: 'first' }), 'capy_host_1');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).credential, 'capy_host_1');
    assert.equal(await resolveCredential(config, { CUSTOM_RUNNER_TOKEN: 'legacy' }), 'capy_host_1');
    assert.equal(mock.mock.callCount(), 1);
    assert.deepEqual(calls[0], {
      url: 'http://localhost:7007/api/capy/enrollment/exchange',
      body: { token: 'first', host: 'box' },
      redirect: 'error',
    });
    assert.equal(await resolveCredential(config, { CAPY_REGISTRATION_TOKEN: 'replacement' }), 'capy_host_2');
    assert.equal(await resolveCredential(config, {}), 'capy_host_2');
    assert.equal(statSync(path).mode & 0o777, 0o600);

    mock.mock.mockImplementation(async () => new Response('denied', { status: 401 }));
    await assert.rejects(resolveCredential(config, { CAPY_REGISTRATION_TOKEN: 'rejected' }), /HTTP 401/);
    assert.equal(await resolveCredential(config, {}), 'capy_host_2');
    mock.mock.mockImplementation(async () => Response.json({ credential: 'unexpected' }));
    await assert.rejects(resolveCredential(config, { CAPY_REGISTRATION_TOKEN: 'bad-response' }), /did not return a runner credential/);
    assert.equal(await resolveCredential(config, {}), 'capy_host_2');
    await assert.rejects(resolveCredential({ ...config, backstage: { ...config.backstage, url: 'https://other.invalid' } }, {}), /does not match/);
  });

  it('prompts only on first interactive start and rejects empty input before sending', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'capy.conf');
    writeFileSync(path, yaml);
    const config = loadConfig(path);
    const prompt = t.mock.fn(async () => '  pasted-token  ');
    const exchange = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      assert.deepEqual(JSON.parse(String(init.body)), { token: 'pasted-token', host: 'box' });
      return Response.json({ credential: 'capy_host_saved' });
    });
    await assert.rejects(resolveCredential(config, {}, async () => '  '), /token is required/);
    assert.equal(await resolveCredential(config, { CUSTOM_RUNNER_TOKEN: 'legacy' }, prompt), 'legacy');
    assert.equal(await resolveCredential(config, {}, prompt), 'capy_host_saved');
    assert.equal(await resolveCredential(config, {}, prompt), 'capy_host_saved');
    assert.equal(await resolveCredential(config, { CAPY_REGISTRATION_TOKEN: 'pasted-token' }, prompt), 'capy_host_saved');
    assert.equal(prompt.mock.callCount(), 1);
    assert.equal(exchange.mock.callCount(), 2);
  });

  it('removes all runner authentication secrets from the inherited environment', t => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'capy.conf');
    writeFileSync(path, yaml);
    const env = { CUSTOM_RUNNER_TOKEN: 'legacy', CAPY_RUNNER_TOKEN: 'legacy-default', CAPY_REGISTRATION_TOKEN: 'registration', PATH: 'preserved' };
    removeCredentialEnv(loadConfig(path), env);
    assert.deepEqual(env, { PATH: 'preserved' });
  });
});

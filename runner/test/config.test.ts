import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig, registration } from '../src/config.ts';
import { OpenCodeAdapter } from '../src/adapters/opencode.ts';

const yaml = `
backstage: { url: http://localhost:7007 }
host: { name: box, type: server, os: linux, gui: false }
herds:
  - { name: box-opencode, tool: opencode, model: lmstudio/openai/gpt-oss-20b, role: developer, maxCapies: 2, maxConcurrency: 1 }
`;

describe('config', () => {
  it('publishes the host and herds without the token or local paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-'));
    writeFileSync(join(dir, 'capy.conf'), yaml);
    const config = loadConfig(join(dir, 'capy.conf'));
    assert.equal(config.dataDir, join(dir, 'data'));
    assert.equal(config.workDir, join(dir, 'work'));
    const reg = registration(config);
    assert.deepEqual(reg.host, { type: 'server', os: 'linux', gui: false, capabilities: [] });
    assert.equal(reg.herds[0].role, 'developer');
    assert.ok(!('roles' in reg.herds[0]));
    assert.equal(reg.herds[0].model, 'lmstudio/openai/gpt-oss-20b');
    assert.ok(!JSON.stringify(reg).includes('secret'));
  });

  it('requires a single nonempty role and rejects roles arrays', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'runner-')), 'capy.conf');
    for (const invalid of ['roles: [developer]', 'roles: [developer, reviewer]', 'roles: []', 'role: developer, roles: [developer]']) {
      writeFileSync(path, yaml.replace('role: developer', invalid));
      assert.throws(() => loadConfig(path), /unrecognized_keys/);
    }
    for (const invalid of ['role: " "', 'role: [developer]']) {
      writeFileSync(path, yaml.replace('role: developer', invalid));
      assert.throws(() => loadConfig(path));
    }
  });

  it('takes the work area for Capy sandboxes from the config', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-'));
    writeFileSync(join(dir, 'capy.conf'), `${yaml}workDir: work\n`);
    const config = loadConfig(join(dir, 'capy.conf'));
    assert.equal(config.workDir, join(dir, 'work'));
    assert.ok(!JSON.stringify(registration(config)).includes('work'));
  });

});

describe('OpenCodeAdapter model selection', () => {
  it('switches the existing session model only when a model override is supplied', async () => {
    const adapter = new OpenCodeAdapter({ model: 'lmstudio/x', log: () => {} });
    const calls: unknown[][] = [];
    (adapter as any).call = async (...args: unknown[]) => { calls.push(args); };
    await adapter.prompt('s', '/sandbox', 'Resume', 'provider/model/version');
    await adapter.prompt('s', '/sandbox', 'Continue');
    assert.deepEqual(calls, [
      ['POST', '/api/session/s/model', '/sandbox', { model: { providerID: 'provider', id: 'model/version' } }],
      ['POST', '/api/session/s/prompt', '/sandbox', { text: 'Resume' }],
      ['POST', '/api/session/s/prompt', '/sandbox', { text: 'Continue' }],
    ]);
  });
});

describe('OpenCodeAdapter event mapping', () => {
  it('maps OpenCode 2.5 events to agent events', () => {
    const adapter = new OpenCodeAdapter({ model: 'lmstudio/x', log: () => {} });
    const seen: string[] = [];
    (adapter as any).emit = (e: any) => seen.push(e.kind);
    for (const type of [
      'session.execution.started',
      'permission.asked',
      'permission.replied',
      'form.created',
      'session.retry.scheduled',
      'session.step.started',
      'session.execution.succeeded',
      'session.text.delta',
    ]) {
      adapter.onEvent({ type, data: { sessionID: 's' } });
    }
    assert.deepEqual(seen, [
      'started',
      'waiting-for-human',
      'busy',
      'waiting-for-human',
      'waiting-for-retry',
      'busy',
      'succeeded',
    ]);
  });
});

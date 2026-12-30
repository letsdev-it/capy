import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { herdCommand, hostCommand } from '../src/herds.ts';

const initial = `# Keep this comment
backstage: { url: http://localhost:7007 }
host: { name: box, type: server, os: linux, gui: false }
herds:
  - name: existing # Keep this herd
    tool: opencode
    model: provider/model
    role: developer
    maxCapies: 3
    maxConcurrency: 1
`;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'herds-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'capy.conf');
  writeFileSync(path, initial);
  return {
    path,
    command: (...args: string[]) => herdCommand([...args, '--config', path]),
    config: () => loadConfig(path),
    source: () => readFileSync(path, 'utf8'),
  };
}

test('adds and edits a herd while preserving YAML comments', async t => {
  const f = fixture(t);
  await f.command(
    'add',
    'dev',
    '--role',
    'developer',
    '--model',
    'provider/other',
    '--tags',
    'coding,junior-dev',
  );
  assert.equal(
    f.config().herds.find(h => h.name === 'dev')?.model,
    'provider/other',
  );
  await f.command(
    'edit',
    'dev',
    '--role',
    'reviewer',
    '--model',
    'provider/review',
    '--max-capies',
    '4',
    '--max-concurrency',
    '2',
  );
  const herd = f.config().herds.find(h => h.name === 'dev')!;
  assert.equal(herd.role, 'reviewer');
  assert.equal(herd.model, 'provider/review');
  assert.equal(herd.maxCapies, 4);
  assert.equal(herd.maxConcurrency, 2);
  assert.match(f.source(), /# Keep this comment/);
  assert.match(f.source(), /# Keep this herd/);
});

test('rejects duplicate and missing herds and invalid limits without changing the file', async t => {
  const f = fixture(t);
  for (const args of [
    ['add', 'existing', '--role', 'developer', '--model', 'provider/model'],
    ['edit', 'missing', '--role', 'reviewer'],
    ['enable', 'missing'],
    ['remove', 'missing', '--yes'],
    ['edit', 'existing', '--max-capies', '0'],
    ['edit', 'existing', '--max-concurrency', '4'],
    ['edit', 'existing', '--max-concurrency', '1.5'],
  ]) {
    await assert.rejects(async () => f.command(...args));
    assert.equal(f.source(), initial);
  }
});

test('manages tags and enabled state and removes the last herd', async t => {
  const f = fixture(t);
  await f.command('tag', 'existing', 'add', 'coding');
  assert.ok(f.config().herds[0].tags.includes('coding'));
  await f.command('tag', 'existing', 'remove', 'coding');
  assert.ok(!f.config().herds[0].tags.includes('coding'));
  await f.command('disable', 'existing');
  assert.equal(f.config().herds[0].enabled, false);
  await f.command('enable', 'existing');
  assert.notEqual(f.config().herds[0].enabled, false);
  await f.command('list');
  await f.command('remove', 'existing', '--yes');
  assert.equal(f.config().herds.length, 0);
});

test('protects active assignments but lets them drain', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdirSync } = await import('node:fs');
  const { registration } = await import('../src/config.ts');
  const f = fixture(t);
  const dir = f.config().dataDir;
  mkdirSync(dir);
  const db = new DatabaseSync(join(dir, 'journal.sqlite'));
  db.exec(
    "CREATE TABLE capies(herd TEXT, retired INTEGER, board INTEGER); INSERT INTO capies VALUES('existing',0,1)",
  );
  db.close();
  await assert.rejects(f.command('remove', 'existing', '--yes'), /active/);
  await assert.rejects(
    f.command('edit', 'existing', '--role', 'reviewer'),
    /active/,
  );
  await f.command('disable', 'existing');
  assert.equal(registration(f.config()).herds[0].enabled, false);
});

test('manages host tags without changing herd tags or comments', async t => {
  const f = fixture(t);
  const host = (...args: string[]) => hostCommand([...args, '--config', f.path]);
  await f.command('tag', 'existing', 'add', 'trusted');
  await host('tag', 'add', 'trusted');
  await host('tag', 'add', 'trusted');
  assert.deepEqual(f.config().host.tags, ['trusted']);
  await host('tag', 'list');
  await host('tags');
  await host('tag', 'remove', 'trusted');
  assert.deepEqual(f.config().host.tags, []);
  assert.ok(f.config().herds[0].tags.includes('trusted'));
  assert.match(f.source(), /# Keep this comment/);
  const before = f.source();
  for (const tag of ['', 'bad,tag', ' padded ']) {
    await assert.rejects(host('tag', 'add', tag));
    assert.equal(f.source(), before);
  }
  await f.command('tag', 'existing', 'remove', 'trusted');
  assert.deepEqual(f.config().host.tags, []);
});

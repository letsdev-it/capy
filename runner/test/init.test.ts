import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectConfig, validBackend } from '../src/init.ts';

test('registration requires HTTPS outside loopback and no URL secrets', () => {
  for (const url of [
    'http://localhost:7007',
    'http://[::1]:7007',
    'https://backstage.example.org',
  ])
    assert.ok(validBackend(url));
  for (const url of [
    'http://host.example.org',
    'ftp://localhost',
    'https://a:b@example.org',
    'https://example.org?token=x',
    'bad',
  ])
    assert.ok(!validBackend(url));
});

test('builds two unique herds and rejects excessive concurrency', async () => {
  const values = [
    '',
    'host',
    'server',
    'lab,office',
    'developer',
    'one',
    'provider/model',
    '2',
    '3',
    '1',
    'junior-dev',
    'yes',
    'reviewer',
    'one',
    'two',
    '',
    '',
    '',
    '',
    'n',
  ];
  const settings = await collectConfig(async () => {
    assert.ok(values.length);
    return values.shift()!;
  });
  assert.deepEqual(settings.host.tags, ['lab', 'office']);
  assert.ok(!('capabilities' in settings.host));
  assert.deepEqual(settings.herds[0].tags, ['junior-dev']);
  assert.equal(settings.herds.length, 2);
  assert.equal(settings.herds[1].name, 'two');
  assert.equal(settings.herds[1].model, 'provider/model');
  assert.equal(settings.herds[0].maxConcurrency, 1);
  assert.equal(values.length, 0);
});

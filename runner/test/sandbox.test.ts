import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { prepareSandbox } from '../src/sandbox.ts';

it('isolates DEV and REV, pins review to each published SHA, preserves dirty files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'capy-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (text: string) => {
    writeFileSync(join(root, 'file'), text);
    git('add', 'file');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', text);
    return git('rev-parse', 'HEAD');
  };
  commit('main');
  git('checkout', '-qb', 'mr');
  const first = commit('first');
  git('checkout', '-q', 'main');
  const base = join(root, 'work');
  const dev = await prepareSandbox(base, 'dev', root);
  writeFileSync(join(dev, 'file'), 'private');
  const rev = await prepareSandbox(base, 'rev', root, first);
  assert.equal(readFileSync(join(rev, 'file'), 'utf8'), 'first');
  git('checkout', '-q', 'mr');
  const second = commit('second');
  assert.equal(await prepareSandbox(base, 'rev', root, second), rev);
  assert.equal(readFileSync(join(rev, 'file'), 'utf8'), 'second');
  assert.equal(readFileSync(join(dev, 'file'), 'utf8'), 'private');
  await assert.rejects(prepareSandbox(base, 'rev', root, 'main'), /SHA/);
  await assert.rejects(prepareSandbox(base, 'rev', root, 'b'.repeat(40)));
  writeFileSync(join(rev, 'file'), 'local');
  await assert.rejects(prepareSandbox(base, 'rev', root, first), /local changes/);
  assert.equal(readFileSync(join(rev, 'file'), 'utf8'), 'local');
  await assert.rejects(prepareSandbox(base, '..', root), /sandbox ID/);

  // A checkout that is only read is made anew: changes, files and commits go.
  const read = (sha?: string) => prepareSandbox(base, 'reader', root, sha, undefined, undefined, 'read');
  const reader = await read(first);
  writeFileSync(join(reader, 'file'), 'local');
  writeFileSync(join(reader, 'notes'), 'mine');
  await read(first);
  assert.equal(readFileSync(join(reader, 'file'), 'utf8'), 'first');
  assert.throws(() => readFileSync(join(reader, 'notes')), /ENOENT/);
  writeFileSync(join(reader, 'file'), 'committed');
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qam', 'mine'], { cwd: reader });
  await read(second);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: reader, encoding: 'utf8' }).trim(), second);
  await assert.rejects(read(), /requires a commit/);
});


it('clones DEV from the selected base and keeps the same working branch and changes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'capy-dev-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'file'), 'main');
  git(root, 'add', 'file');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'main');
  git(root, 'checkout', '-qb', 'release');
  writeFileSync(join(root, 'file'), 'release');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qam', 'release');
  git(root, 'checkout', '-q', 'main');
  const dev = { baseBranch: 'release', branch: 'capy/ret-1' };
  const work = join(root, 'work');
  const sandbox = await prepareSandbox(work, 'dev', root, undefined, dev);
  assert.equal(git(sandbox, 'branch', '--show-current'), dev.branch);
  assert.equal(readFileSync(join(sandbox, 'file'), 'utf8'), 'release');
  writeFileSync(join(sandbox, 'file'), 'local');
  assert.equal(await prepareSandbox(work, 'dev', root, undefined, dev), sandbox);
  assert.equal(readFileSync(join(sandbox, 'file'), 'utf8'), 'local');
  await assert.rejects(prepareSandbox(work, 'dev', root, undefined, { ...dev, branch: 'other' }), /Unexpected DEV branch/);
  git(root, 'branch', dev.branch);
  await assert.rejects(prepareSandbox(work, 'different', root, undefined, dev), /already exists/);
});

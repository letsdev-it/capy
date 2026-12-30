import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';
import type { AgentAdapter, AgentEvent } from '../src/adapters/types.ts';
import {
  GithubTokenDenied,
  githubEnv,
  needsGithub,
  NO_TOKEN,
  prepareCredentialHelpers,
  TokenLease,
  type GithubTokenRequest,
} from '../src/github.ts';
import { Journal } from '../src/journal.ts';
import { Runner, type DesiredState } from '../src/runner.ts';

const helpers = prepareCredentialHelpers(mkdtempSync(join(tmpdir(), 'capy-gh-')));

function credentialFill(env: Record<string, string>, host = 'github.com') {
  return spawnSync('git', ['credential', 'fill'], {
    input: `protocol=https\nhost=${host}\n\n`,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

describe('GitHub environment of a session', () => {
  it('gives Git the session token for github.com only, from the environment', () => {
    const result = credentialFill(githubEnv(helpers, 'ghs_session_a'));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /username=x-access-token/);
    assert.match(result.stdout, /password=ghs_session_a/);
    // Nothing on disk holds the token.
    for (const file of readdirSync(join(helpers.helper, '..'))) {
      if (file === 'gh-config') continue;
      assert.doesNotMatch(readFileSync(join(helpers.helper, '..', file), 'utf8'), /ghs_/);
    }
  });

  it('never falls back to the user\'s own Git credentials', () => {
    // Without a token: no helper answers and Git may not prompt.
    for (const host of ['github.com', 'example.com']) {
      const result = credentialFill(githubEnv(helpers, undefined), host);
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stdout, /password=/);
    }
    const other = credentialFill(githubEnv(helpers, 'ghs_x'), 'example.com');
    assert.doesNotMatch(other.stdout, /password=/);
  });

  it('keeps gh on GH_TOKEN, never the keyring login', { skip: spawnSync('gh', ['--version']).status !== 0 }, () => {
    const token = execFileSync('gh', ['auth', 'token'], {
      env: { ...process.env, ...githubEnv(helpers, undefined) },
      encoding: 'utf8',
    }).trim();
    assert.equal(token, NO_TOKEN);
  });
});

describe('TokenLease', () => {
  const request = (n: number) => ({
    token: `ghs_${n}`,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    role: 'developer' as const,
    repo: 'example-owner/example-repo',
  });

  it('renews before expiry, asks the centrala each time and clears the token when stopped', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let n = 0;
      const applied: Array<string | undefined> = [];
      const asked: GithubTokenRequest[] = [];
      const lease = new TokenLease({
        request: async r => (asked.push(r), request(++n)),
        tokenRequest: { assignmentId: 'a1', executionId: 'e1', capyId: 'c1' },
        apply: async t => void applied.push(t),
        log: () => {},
      });
      await lease.start();
      mock.timers.tick(51 * 60_000 + 1);
      await new Promise(r => setImmediate(r));
      assert.deepEqual(applied, ['ghs_1', 'ghs_2']);
      assert.deepEqual(asked[1], { assignmentId: 'a1', executionId: 'e1', capyId: 'c1' });
      await lease.stop();
      mock.timers.tick(60 * 60_000);
      await new Promise(r => setImmediate(r));
      assert.deepEqual(applied, ['ghs_1', 'ghs_2', undefined]);
    } finally {
      mock.timers.reset();
    }
  });

  it('stops renewing when the centrala refuses the execution', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let calls = 0;
      const applied: Array<string | undefined> = [];
      const logs: string[] = [];
      const lease = new TokenLease({
        request: async () => {
          if (++calls > 1) throw new GithubTokenDenied('The execution is not current');
          return request(1);
        },
        tokenRequest: { assignmentId: 'a1', executionId: 'e1' },
        apply: async t => void applied.push(t),
        log: m => logs.push(m),
      });
      await lease.start();
      mock.timers.tick(51 * 60_000 + 1);
      await new Promise(r => setImmediate(r));
      await new Promise(r => setImmediate(r));
      assert.deepEqual(applied, ['ghs_1', undefined]);
      mock.timers.tick(60 * 60_000);
      assert.equal(calls, 2);
      assert.ok(logs.every(l => !l.includes('ghs_')));
    } finally {
      mock.timers.reset();
    }
  });
});

class EnvAdapter implements AgentAdapter {
  env = new Map<string, Record<string, string>[]>();
  runner?: Runner;
  private n = 0;
  async start() {}
  async stop() {}
  async createSession() {
    return `ses-${++this.n}`;
  }
  prompts = new Map<string, string>();
  async prompt(sessionId: string, _sandbox: string, text: string) {
    this.prompts.set(sessionId, text);
    this.emit({ sessionId, kind: 'started' });
  }
  async interrupt(sessionId: string) {
    setTimeout(() => this.emit({ sessionId, kind: 'interrupted' }), 5);
  }
  async setEnvironment(sessionId: string, _sandbox: string, variables: Record<string, string>) {
    this.env.set(sessionId, [...(this.env.get(sessionId) ?? []), variables]);
  }
  emit(event: AgentEvent) {
    for (const herd of ['box', 'box-reviewer', 'box-architect']) this.runner?.onEvent(event, herd);
  }
  async *events(): AsyncIterable<AgentEvent> {}
}

describe('Runner with GitHub Apps', () => {
  function setup() {
    const adapter = new EnvAdapter();
    const requests: GithubTokenRequest[] = [];
    const prepared: Array<Record<string, string> | undefined> = [];
    const logs: string[] = [];
    const journal = new Journal(':memory:');
    const runner = new Runner({
      herds: [
        {
          config: { name: 'box', tool: 'opencode', model: 'p/m', tags: [], role: 'developer', maxCapies: 3, maxConcurrency: 2 },
          adapter,
        },
        { config: { name: 'box-reviewer', tool: 'opencode', model: 'p/m', tags: [], role: 'reviewer', maxCapies: 3, maxConcurrency: 2 }, adapter },
        { config: { name: 'box-architect', tool: 'opencode', model: 'p/m', tags: [], role: 'architect', maxCapies: 3, maxConcurrency: 2 }, adapter },
      ],
      journal,
      prepareSandbox: async (capyId, _repo, _rev, _existing, _dev, env) => {
        prepared.push(env);
        return `/sandboxes/${capyId}`;
      },
      github: {
        requestToken: async r => {
          requests.push(r);
          const role = r.assignmentId === 'dev' ? 'developer' : 'reviewer';
          return { token: `ghs_${role}_${requests.length}`, expiresAt: new Date(Date.now() + 3600_000).toISOString(), role, repo: 'example-owner/example-repo' };
        },
        env: (token, access) => githubEnv(helpers, token, access),
      },
      onChange: () => {},
      log: m => logs.push(m),
      interruptTimeoutMs: 30,
    });
    adapter.runner = runner;
    return { adapter, runner, requests, prepared, logs, journal };
  }
  const repo = 'https://github.com/example-owner/example-repo.git';
  const desired = (...capies: DesiredState['herds'][0]['capies']): DesiredState => ({ type: 'desired', herds: [
    { name: 'box', capies: capies.filter(c => c.task?.role === 'developer') },
    { name: 'box-reviewer', capies: capies.filter(c => c.task?.role === 'reviewer') },
    { name: 'box-architect', capies: capies.filter(c => c.task?.role === 'architect') },
  ] });
  const dev = { board: true as const, capyId: 'capy-dev', name: 'anna', taskId: 't1', assignmentId: 'dev', executionId: 'e-dev', task: { title: 't', prompt: 'Do it', role: 'developer', repo, dev: { baseBranch: 'main', branch: 'capy/t1' } } };
  const rev = { board: true as const, capyId: 'capy-rev', name: 'bruno', taskId: 't1', assignmentId: 'rev', executionId: 'e-rev', task: { title: 't', prompt: 'Review', role: 'reviewer', repo, revision: 'a'.repeat(40) } };

  it('gives parallel DEV and REV sessions on one host only their own identity', async () => {
    const { adapter, runner, requests, prepared, logs, journal } = setup();
    await runner.reconcile(desired(dev, rev));
    const capies = runner.heartbeat().herds.flatMap(h => h.capies);
    const byAssignment = Object.fromEntries(capies.map(c => [c.assignmentId, c.capyId]));
    // Clone and session both ask the centrala, naming the new Capy before its first report.
    assert.deepEqual(
      requests.map(r => [r.assignmentId, r.executionId, r.capyId === byAssignment[r.assignmentId]]),
      [['dev', 'e-dev', true], ['dev', 'e-dev', true], ['rev', 'e-rev', true], ['rev', 'e-rev', true]],
    );
    assert.equal(prepared[0]?.GH_TOKEN, 'ghs_developer_1');
    assert.equal(prepared[1]?.GH_TOKEN, 'ghs_reviewer_3');
    assert.equal(adapter.env.get('ses-1')?.at(-1)?.GH_TOKEN, 'ghs_developer_2');
    assert.equal(adapter.env.get('ses-2')?.at(-1)?.GH_TOKEN, 'ghs_reviewer_4');
    assert.equal(adapter.env.get('ses-1')?.at(-1)?.GIT_CONFIG_NOSYSTEM, '1');
    const capyByAssignment = Object.fromEntries(capies.map(c => [c.assignmentId, c]));
    const devCapy = capyByAssignment.dev;
    const devEnv = adapter.env.get('ses-1')?.at(-1);
    assert.equal(devEnv?.GIT_AUTHOR_NAME, `${devCapy.name} (Capy)`);
    assert.equal(devEnv?.GIT_AUTHOR_EMAIL, 'capy@users.invalid');
    assert.equal(adapter.env.get('ses-2')?.at(-1)?.GIT_AUTHOR_NAME, undefined);
    // The centrala wrote the orders; nothing is added to them.
    assert.equal(adapter.prompts.get('ses-1'), dev.task.prompt);
    assert.equal(adapter.prompts.get('ses-2'), rev.task.prompt);
    const cwd = mkdtempSync(join(tmpdir(), 'capy-author-'));
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd, env: { ...process.env, ...devEnv, GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8',
    }).trim();
    git('init', '-q');
    git('commit', '--allow-empty', '-q', '-m', 'Test Capy identity');
    assert.equal(git('log', '-1', '--format=%an|%ae|%cn'),
      `${devCapy.name} (Capy)|${devEnv.GIT_AUTHOR_EMAIL}|Capy Runner`);
    // No token in heartbeats, logs or the journal.
    const visible = JSON.stringify([runner.heartbeat(), logs, journal.activeCapies(), capies.map(c => journal.lastExecution(c.capyId))]);
    assert.doesNotMatch(visible, /ghs_/);
  });

  it('gives a DEV that only reads a token, but no identity to commit with and nowhere to push', async () => {
    const { adapter, runner, prepared } = setup();
    const reader = { ...dev, task: { title: 't', prompt: 'Explain it', role: 'developer', repo, revision: 'a'.repeat(40), access: 'read' as const } };
    await runner.reconcile(desired(reader));
    const env = adapter.env.get('ses-1')!.at(-1)!;
    assert.match(prepared[0]!.GH_TOKEN, /^ghs_/);
    assert.match(env.GH_TOKEN, /^ghs_/);
    assert.equal(env.GIT_AUTHOR_NAME, undefined);

    const [origin, cwd] = ['origin', 'clone'].map(name => mkdtempSync(join(tmpdir(), `capy-${name}-`)));
    const git = (dir: string, ...args: string[]) => execFileSync('git', args, {
      cwd: dir, env: { ...process.env, ...env, GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8', stdio: 'pipe',
    });
    git(origin, 'init', '-q', '--bare');
    git(cwd, 'init', '-q');
    git(cwd, 'remote', 'add', 'origin', origin);
    git(cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.org', 'commit', '--allow-empty', '-qm', 'x');
    assert.throws(() => git(cwd, 'push', 'origin', 'HEAD:refs/heads/x'), /read-only/);
    git(cwd, 'fetch', '-q', 'origin');
  });

  it('does not let anybody read without a commit to read', async () => {
    const { runner } = setup();
    await runner.reconcile(desired({ ...dev, task: { title: 't', prompt: 'Explain it', role: 'developer', repo, access: 'read' as const } }));
    assert.match(runner.heartbeat().herds[0].capies[0].refusal ?? '', /requires a revision/);
  });

  it('clears the token when the execution ends and asks again after Resume', async () => {
    const { adapter, runner, requests } = setup();
    await runner.reconcile(desired(dev));
    adapter.emit({ sessionId: 'ses-1', kind: 'succeeded' });
    await new Promise(r => setImmediate(r));
    assert.equal(adapter.env.get('ses-1')?.at(-1)?.GH_TOKEN, NO_TOKEN);
    const { capyId, name } = runner.heartbeat().herds[0].capies[0];
    await runner.reconcile(desired({ ...dev, capyId, executionId: 'e-dev-2' }));
    assert.equal(adapter.env.get('ses-1')?.at(-1)?.GIT_AUTHOR_NAME, `${name} (Capy)`);
    assert.deepEqual(requests.at(-1), { assignmentId: 'dev', executionId: 'e-dev-2', capyId });
    assert.equal(adapter.env.get('ses-1')?.at(-1)?.GH_TOKEN, `ghs_developer_${requests.length}`);
  });

  it('fails the execution when the centrala refuses, and gives other roles no token', async () => {
    const { adapter, runner, journal } = setup();
    const refusing = new Runner({
      herds: [{ config: { name: 'box', tool: 'opencode', model: 'p/m', tags: [], role: 'developer', maxCapies: 1, maxConcurrency: 1 }, adapter }],
      journal,
      prepareSandbox: async capyId => `/sandboxes/${capyId}`,
      github: {
        requestToken: async () => {
          throw new GithubTokenDenied('Host host-a is not bound to this runner identity');
        },
        env: token => githubEnv(helpers, token),
      },
      onChange: () => {},
      log: () => {},
    });
    adapter.runner = refusing;
    await refusing.reconcile(desired(dev));
    const [capy] = refusing.heartbeat().herds[0].capies;
    // The token is requested during provisioning, so the centrala's denial is a board refusal.
    assert.match(capy.refusal ?? '', /not bound/);

    adapter.runner = runner;
    await runner.reconcile(desired({ board: true, capyId: 'capy-arch', name: 'celina', taskId: 't2', assignmentId: 'arch', executionId: 'e-arch', task: { title: 't', prompt: 'Plan', role: 'architect', repo } }));
    const sessions = [...adapter.env.entries()];
    assert.equal(sessions.at(-1)?.[1].at(-1)?.GH_TOKEN, NO_TOKEN);
  });
});

it('an arbiter gets a token to read a repository, other roles without a branch do not', () => {
  const repo = 'https://github.com/example-owner/example-repo.git';
  assert.equal(needsGithub({ role: 'arbiter', repo }), true);
  assert.equal(needsGithub({ role: 'developer', repo }), false);
  assert.equal(needsGithub({ role: 'arbiter' }), false);
  // Reading is a matter of the step, not of the role.
  assert.equal(needsGithub({ role: 'developer', repo, access: 'read' }), true);
});

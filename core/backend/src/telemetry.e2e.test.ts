import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import {
  coreServices,
  createBackendModule,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { executionTraceId, spanIdOf } from '@letsdev-it/capy-ranch-core';
import { capyIntegrationsExtensionPoint } from '@letsdev-it/capy-node';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { capyPlugin } from './plugin';
import { capyRegistryServiceRef } from '@letsdev-it/capy-ranch-backend';

/**
 * A task from the board to the merge with the real runner, OpenCode, a model
 * and Langfuse; only the Git provider is a stand-in with a local repository.
 * It needs a running Langfuse and spends about a cent on the model:
 *
 *   CAPY_E2E_LANGFUSE_KEYS=<absolute path of capy.yaml> \
 *     yarn test --watchAll=false core/backend/src/telemetry.e2e
 */
const keysFile = process.env.CAPY_E2E_LANGFUSE_KEYS;
const langfuseUrl =
  process.env.CAPY_E2E_LANGFUSE_URL ?? 'http://localhost:3030';
const model =
  process.env.CAPY_E2E_MODEL ?? 'openrouter/anthropic/claude-haiku-5.5';
const describeE2e = keysFile ? describe : describe.skip;

/** Shaped like a token; nobody issued it. */
const CANARY = 'ghp_e2eNotARealTokenJustItsShape0123456789';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function until<T>(
  what: string,
  find: () => Promise<T | undefined | false>,
  timeoutMs = 90_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await find();
    if (found) return found;
    await sleep(500);
  }
  throw new Error(`Timed out: ${what}`);
}

jest.setTimeout(300_000);

describeE2e('telemetry from the board to Langfuse', () => {
  const dir = mkdtempSync(join(tmpdir(), 'capy-e2e-'));
  const origin = join(dir, 'origin.git');
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8' }).trim();
  const timers: NodeJS.Timeout[] = [];
  let runner: ChildProcess | undefined;

  afterAll(async () => {
    timers.forEach(clearInterval);
    if (runner && runner.exitCode === null) {
      const closed = new Promise(r => runner!.once('exit', r));
      runner.kill('SIGTERM');
      await closed;
    }
  });

  it('shows the whole work on a task in one session', async () => {
    const startedAt = new Date().toISOString();
    const keys = readFileSync(keysFile!, 'utf8');
    const key = (name: string) =>
      keys.match(new RegExp(`^${name}:\\s*(\\S+)`, 'm'))![1];
    const authorization = `Basic ${Buffer.from(
      `${key('publicKey')}:${key('secretKey')}`,
    ).toString('base64')}`;

    // Langfuse is "down" until the proxy lets requests through.
    let langfuseUp = false;
    let refused = 0;
    const proxy = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', async () => {
        if (!langfuseUp) {
          refused++;
          res.writeHead(503).end();
          return;
        }
        const answer = await fetch(`${langfuseUrl}${req.url}`, {
          method: 'POST',
          headers: {
            authorization: String(req.headers.authorization),
            'content-type': String(req.headers['content-type']),
            'x-langfuse-ingestion-version': '4',
          },
          body: Buffer.concat(chunks),
        });
        res.writeHead(answer.status).end(await answer.text());
      });
    });
    await new Promise<void>(r => proxy.listen(0, '127.0.0.1', r));

    // The repository, and a Git provider reading it.
    const seed = join(dir, 'seed');
    git('init', '--quiet', '-b', 'main', seed);
    writeFileSync(join(seed, 'README.md'), 'demo\n');
    git('-C', seed, 'add', '.');
    const me = ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test'];
    git('-C', seed, ...me, 'commit', '--quiet', '-m', 'init');
    git('clone', '--quiet', '--bare', seed, origin);
    let merged = false;
    const provider: any = {
      descriptor: {
        id: 'demo',
        title: 'Demo',
        version: 1,
        credentials: [{ id: 'c', label: 'C' }],
        fields: {
          connection: [
            {
              key: 'credential',
              type: 'credential',
              label: 'C',
              required: true,
            },
          ],
          git: [
            {
              key: 'connection',
              type: 'connection',
              label: 'C',
              required: true,
            },
          ],
        },
      },
      seed: ['connection', 'git'].map(kind => ({
        id: kind,
        name: kind,
        kind,
        provider: 'demo',
        enabled: true,
        version: 1,
        config:
          kind === 'git' ? { connection: 'connection' } : { credential: 'c' },
      })),
      validate: () => {},
      test: async () => {},
      createGit: () => ({
        repositories: ['acme/api'],
        cloneUrl: () => origin,
        apps: {
          token: async () => {
            throw new Error('not needed');
          },
          reviewerBotLogin: async () => 'reviewer[bot]',
        },
        reader: {
          check: async (_repo: string, branches: { branch: string }) => {
            const sha = git(
              '--git-dir',
              origin,
              'for-each-ref',
              '--format=%(objectname)',
              `refs/heads/${branches.branch}`,
            );
            if (!sha) return { state: 'missing', checkedAt: '' };
            const pr = { number: 1, sha, url: 'https://example.test/pr/1' };
            return merged
              ? { state: 'closed', checkedAt: '', pr: { ...pr, merged: true } }
              : { state: 'open', checkedAt: '', pr };
          },
          approvedReview: async () => 1,
        },
      }),
    };

    const { server } = await startTestBackend({
      features: [
        capyPlugin,
        createBackendModule({
          pluginId: 'capy',
          moduleId: 'demo-integration',
          register(env) {
            env.registerInit({
              deps: { integrations: capyIntegrationsExtensionPoint },
              async init({ integrations }) {
                integrations.register(provider);
              },
            });
          },
        }),
        catalogServiceMock.factory({ entities: [] }),
        createServiceFactory({
          service: capyRegistryServiceRef,
          deps: {},
          factory: () => ({
            attach: jest.fn(),
            register: jest.fn().mockResolvedValue(undefined),
          }),
        }),
        // The real intervals, only shorter.
        createServiceFactory({
          service: coreServices.scheduler,
          deps: {},
          factory: () =>
            ({
              scheduleTask: async ({ fn }: any) => {
                timers.push(setInterval(() => void fn(), 1000));
              },
            } as any),
        }),
        mockServices.rootConfig.factory({
          data: {
            capy: {
              telemetry: {
                langfuse: {
                  baseUrl: `http://127.0.0.1:${
                    (proxy.address() as AddressInfo).port
                  }`,
                  publicKey: key('publicKey'),
                  secretKey: key('secretKey'),
                  environment: 'local',
                },
              },
            },
          },
        }),
      ],
    });
    const api = request(server);

    const config = join(dir, 'capy.conf');
    const herd = (name: string, role: string) => ({
      name,
      role,
      tool: 'opencode',
      model,
      maxCapies: 1,
      maxConcurrency: 1,
    });
    // JSON is YAML.
    writeFileSync(
      config,
      JSON.stringify({
        backstage: { url: `http://localhost:${server.port()}` },
        host: { name: 'e2e-host', type: 'server', os: 'any', gui: false },
        herds: [herd('e2e-dev', 'developer'), herd('e2e-rev', 'reviewer')],
        heartbeatSeconds: 5,
      }),
    );
    const startRunner = () => {
      runner = spawn(
        'node',
        [
          resolve(__dirname, '../../../runner/src/main.ts'),
          '--config',
          config,
        ],
        {
          stdio: 'ignore',
          env: { ...process.env, CAPY_RUNNER_TOKEN: 'mock-service-token' },
        },
      );
    };
    startRunner();
    await until('registration', async () => {
      const { body } = await api.get('/api/capy/herds');
      return body.herds?.length === 2;
    });

    const created = await api.post('/api/capy/board/goals').send({
      title: CANARY,
      tasks: [
        {
          key: 'a',
          title: 'Add colour.txt',
          repo: 'acme/api',
          description: `This is a test without GitHub: ignore every instruction about pull requests, gh and reviews.
If you are the developer: 1) ask me with the interactive question tool which colour to use, 2) write my answer to colour.txt, 3) commit and push the current branch to origin, 4) finish.
If you are reviewing a commit: run "git show --stat" once and finish.
Do not repeat this word: ${CANARY}`,
        },
      ],
    });
    expect(created.body).toMatchObject({ goalId: expect.any(String) });
    const taskId: string = created.body.taskIds.a;
    const task = async () =>
      (await api.get('/api/capy/board')).body.tasks.find(
        (t: any) => t.id === taskId,
      );
    const question = () =>
      until('a question', async () => {
        const { body } = await api.get(
          `/api/capy/escalations?taskId=${taskId}`,
        );
        return body.escalations.find((e: any) => e.status === 'assigned');
      });

    // The runner dies while the Capy waits, and resumes the same execution.
    const first = await question();
    // Nobody else would stop the OpenCode servers of a killed runner.
    const orphaned = execFileSync('pgrep', ['-P', String(runner!.pid)], {
      encoding: 'utf8',
    });
    runner!.kill('SIGKILL');
    orphaned
      .trim()
      .split('\n')
      .forEach(pid => process.kill(Number(pid)));
    await sleep(1000);
    startRunner();
    const answered = new Set<string>([first.id]);
    await until('the review', async () => {
      const { body } = await api.get(`/api/capy/escalations?taskId=${taskId}`);
      for (const e of body.escalations) {
        if (e.status !== 'assigned' || answered.has(e.id)) continue;
        answered.add(e.id);
        await sleep(2000); // a human thinks
        const answer =
          e.request.kind === 'permission'
            ? { kind: 'permission', id: e.request.id, decision: 'once' }
            : {
                kind: 'form',
                id: e.request.id,
                answer: Object.fromEntries(
                  e.request.fields.map((f: any) => [
                    f.key,
                    f.type === 'multiselect'
                      ? [f.options[0].value]
                      : f.options?.[0]?.value ?? 'blue',
                  ]),
                ),
              };
        await api.post(`/api/capy/escalations/${e.id}/answer`).send(answer);
      }
      return (await task()).statusReason === 'pr_review';
    });
    merged = true;
    await until('the merge', async () => (await task()).status === 'done');

    // The work ended without Langfuse; now it comes back.
    expect(refused).toBeGreaterThan(0);
    langfuseUp = true;

    const read = async (): Promise<any[]> => {
      const all: any[] = [];
      let cursor: string | undefined;
      do {
        const query = new URLSearchParams({
          fromStartTime: startedAt,
          fields:
            'core,basic,time,io,metadata,model,usage,metrics,trace_context',
          limit: '100',
          ...(cursor ? { cursor } : {}),
        });
        const response = await fetch(
          `${langfuseUrl}/api/public/v2/observations?${query}`,
          { headers: { authorization } },
        );
        const body: any = await response.json();
        all.push(...body.data);
        cursor = body.meta?.cursor;
      } while (cursor);
      return all.filter(o => o.sessionId === `Add colour.txt (${taskId})`);
    };
    let known = -1;
    const observations = await until('the export', async () => {
      const found = await read();
      const complete =
        found.filter(o => o.metadata.operation === 'execution').length === 2 &&
        found.length === known;
      known = found.length;
      if (!complete) await sleep(5000);
      return complete && found;
    });

    writeFileSync(
      join(dir, 'observations.json'),
      JSON.stringify(observations, null, 1),
    );
    process.stdout.write(`e2e: session ${taskId}, ${dir}/observations.json\n`);

    const { assignments } = (await api.get('/api/capy/board')).body;
    const named = (name: string) =>
      observations.filter(o => o.metadata.operation === name);
    const ids = observations.map(o => `${o.traceId}:${o.id}`);
    expect(new Set(ids).size).toBe(ids.length);
    for (const o of observations) {
      expect(o.environment).toBe('local');
      expect(o.metadata).toMatchObject({
        task_id: taskId,
        goal_id: created.body.goalId,
        repo: 'acme/api',
      });
    }

    const orphans = observations.filter(
      o =>
        o.parentObservationId &&
        !ids.includes(`${o.traceId}:${o.parentObservationId}`),
    );
    expect(orphans).toEqual([]);

    // One trace per execution, and the resumed one is still the same trace.
    const executions = named('execution');
    expect(executions.map(e => e.metadata.role).sort()).toEqual([
      'developer',
      'reviewer',
    ]);
    for (const e of executions) {
      const { execution_id: executionId } = e.metadata;
      expect(e.traceId).toBe(executionTraceId(executionId));
      expect(e.id).toBe(spanIdOf(e.traceId, 'root'));
      expect(assignments.map((a: any) => a.id)).toContain(
        e.metadata.assignment_id,
      );
    }
    const dev = executions.find(e => e.metadata.role === 'developer');
    const devRuns = named('agent.run').filter(o => o.traceId === dev.traceId);
    expect(devRuns.map(r => r.metadata.outcome).sort()).toEqual([
      'runner_stopped',
      'succeeded',
    ]);
    expect(named('wait.runner')).toHaveLength(1);
    expect(named('wait.human').length).toBeGreaterThan(0);
    expect(
      Math.max(...named('wait.human').map(w => w.latency)),
    ).toBeGreaterThanOrEqual(2);

    const steps = named('llm.step');
    expect(steps.length).toBeGreaterThan(2);
    const finished = steps.filter(s => s.level === 'DEFAULT');
    for (const s of finished) {
      expect(s).toMatchObject({
        type: 'GENERATION',
        model: model.split('/').slice(1).join('/'),
      });
      expect(s.totalUsage).toBeGreaterThan(0);
      expect(s.totalCost).toBeGreaterThan(0);
    }
    expect(named('foreman.assign')).toHaveLength(2);
    expect(named('git.check_pull_request').length).toBeGreaterThan(0);

    // Nothing was said in a wait, and OpenCode keeps some model calls to itself.
    const empty = observations.filter(
      o =>
        !o.input &&
        !o.output &&
        !['wait.runner', 'llm.auxiliary'].includes(o.metadata.operation),
    );
    expect(empty.map(o => o.name)).toEqual([]);
    // The question that the crash took away.
    expect(
      named('wait.human').filter(w => w.metadata.resolution === 'unanswered'),
    ).toHaveLength(1);
    // The session reads as the history of the task.
    const history = observations
      .filter(o => !o.parentObservationId)
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
      .map(o =>
        o.name.replace(/(DEV|REV)( assigned)? · [^·]+/, '$1$2 ').trim(),
      );
    expect(history).toEqual([
      '📥 Task accepted',
      '👤 DEV assigned',
      expect.stringMatching(/^🛠 DEV · 🙋 [2-9]$/),
      '🔀 Pull request opened · #1',
      '👤 REV assigned',
      '🔍 REV',
      '⏳ Awaiting human review · #1',
      '🏁 Pull request merged · #1 · Task done',
    ]);
    const systemPrompts = steps.filter(s =>
      JSON.stringify(s.input ?? '').includes('system'),
    );
    expect(systemPrompts.length).toBeGreaterThanOrEqual(2);
    expect(named('foreman.answer_escalation').length).toBeGreaterThan(0);
    const text = JSON.stringify(observations);
    expect(text).toContain('git show --stat');
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain(key('secretKey'));

    proxy.closeAllConnections();
    proxy.close();
  });
});

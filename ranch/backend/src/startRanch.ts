import type {
  AuthService,
  DiscoveryService,
  HttpAuthService,
  HttpRouterService,
  LifecycleService,
  LoggerService,
  RootConfigService,
  SchedulerService,
} from '@backstage/backend-plugin-api';
import type { ActionsRegistryService } from '@backstage/backend-plugin-api/alpha';
import type { IntegrationSettings } from '@letsdev-it/capy-core';
import { createCapyCore, migrate } from '@letsdev-it/capy-ranch-core';
import type express from 'express';
import type { Knex } from 'knex';
import { readCapabilityChecks } from './capabilityChecks';
import { EnrollmentStore } from './enrollment';
import { readRunnerSubjects } from './githubCredentials';
import { createGoalAsUser, registerGoalActions } from './goalActions';
import { readLangfuseSink } from './langfuse';
import { linkTo } from './links';
import { githubRuntime } from './providers/githubRuntime';
import type { CapyRegistryService } from './registry';
import { createRouter } from './router';
import { RunnerHub, RunnerUnavailableError } from './runnerHub';
import { readWorkflowLimits } from './workflowLimits';

/** Goal operations that Ranch makes available to the backend host. @public */
export interface RanchGoals {
  plan(body: unknown, user: string): Promise<{ goalId: string }>;
  checkGoal(id: string): Promise<void>;
}

/** Dependencies supplied by the backend host. @public */
export interface StartRanchOptions {
  actionsRegistry: ActionsRegistryService;
  auth: AuthService;
  config: RootConfigService;
  discovery: DiscoveryService;
  httpAuth: HttpAuthService;
  httpRouter: HttpRouterService;
  knex: Knex;
  lifecycle: LifecycleService;
  logger: LoggerService;
  registry: CapyRegistryService;
  requireOperator: (req: express.Request) => Promise<string>;
  scheduler: SchedulerService;
  settings: IntegrationSettings;
  skipMigrations?: boolean;
  onGoalsReady: (goals: RanchGoals) => Promise<void>;
}

/** Starts Ranch in the Capy plugin and mounts its routes. @public */
export async function startRanch({
  actionsRegistry,
  auth,
  config,
  discovery,
  httpAuth,
  httpRouter,
  knex,
  lifecycle,
  logger,
  registry,
  requireOperator,
  scheduler,
  settings,
  skipMigrations,
  onGoalsReady,
}: StartRanchOptions): Promise<void> {
  if (!skipMigrations) {
    await migrate(knex);
  }
  const timeoutSeconds =
    config.getOptionalNumber('capy.heartbeatTimeoutSeconds') ?? 120;
  if (config.has('capy.github.token')) {
    // Ignored: the personal token must not be used any more.
    logger.warn(
      'capy.github.token is ignored: monitoring reads as the capy-app GitHub App (capy.github.apps); remove the setting',
    );
  }
  const github = githubRuntime(() => settings.active.git);
  const runnerSubjects = readRunnerSubjects(config);
  const enrollment = new EnrollmentStore(knex);
  await enrollment.migrate();
  // These paths authenticate with a one-time token or a host credential.
  for (const path of [
    '/enrollment/exchange',
    '/enrollment/hosts/:name/registration',
    '/enrollment/hosts/:name/capability-checks',
  ]) {
    httpRouter.addAuthPolicy({ path, allow: 'unauthenticated' });
  }
  // Other systems may reach Backstage at another address than people.
  const signalBase =
    config.getOptionalString('capy.signals.baseUrl') ??
    (await discovery.getExternalBaseUrl('capy'));
  // The address of a signal is its own proof.
  httpRouter.addAuthPolicy({
    path: '/signals',
    allow: 'unauthenticated',
  });
  // Capy Core runs in this process; the hub is the transport to
  // the runners and is created right after it.
  // The hub needs Core and Core pushes through the hub.
  // eslint-disable-next-line prefer-const
  let hub: RunnerHub;
  const repoProblems = (repo: string) =>
    github.apps.supports(repo)
      ? []
      : ['no enabled Git integration for this repository'];
  const langfuse = readLangfuseSink(config, logger);
  const core = createCapyCore({
    knex,
    logger,
    provisioning: {
      acceptMs: 10_000,
      readyMs:
        1000 *
        (config.getOptionalNumber('capy.provisioningTimeoutSeconds') ??
          600),
    },
    cloneUrl: repo => github.apps.runtime(repo).cloneUrl?.(repo) ?? repo,
    git: repo => github.apps.runtime(repo),
    pushToHost: host => hub.push(host),
    deliverReply: async (host, { capyId, executionId, answer }) => {
      try {
        const response = await hub.request(host, {
          type: 'session.reply',
          capy: capyId,
          executionId,
          reply: answer,
        });
        if (response.ok)
          return response.type === 'session.reply.result'
            ? 'accepted'
            : 'retry';
        if (
          [
            'the request is no longer pending',
            'the execution is no longer running',
            'the Capy is retired',
            'the request has already been answered',
          ].includes(response.error)
        )
          return 'stale';
        logger.warn(
          'Runner could not deliver an escalation answer. Retrying.',
        );
      } catch (error) {
        if (!(error instanceof RunnerUnavailableError)) throw error;
      }
      return 'retry';
    },
    heartbeatTimeoutMs: timeoutSeconds * 1000,
    workflowLimits: readWorkflowLimits(config),
    signalAddress: `${signalBase.replace(/\/+$/, '')}/signals`,
    settings,
    repoProblems,
    linkTo: linkTo(config.getOptionalString('app.baseUrl')),
    telemetrySink: langfuse,
  });
  await onGoalsReady({
    plan: (body, user) => createGoalAsUser(core.goals, body, user),
    async checkGoal(id) {
      await core.goals.get(id);
    },
  });
  registerGoalActions(actionsRegistry, auth, core.goals);
  hub = new RunnerHub({
    core,
    enrollment,
    auth,
    logger,
    githubApps: github.apps,
    runnerSubjects,
  });
  hub.register(httpRouter);
  // Runner protocol limits and offline hosts, then PR state and effects.
  await scheduler.scheduleTask({
    id: 'capy-board-runner-tick',
    frequency: { seconds: 2 },
    timeout: { seconds: 60 },
    scope: 'local',
    fn: async () => {
      try {
        await core.tick();
      } catch (error) {
        logger.warn(`Board runner tick failed: ${error}`);
      }
    },
  });
  await scheduler.scheduleTask({
    id: 'capy-board-reviews',
    frequency: { seconds: 15 },
    timeout: { minutes: 5 },
    scope: 'local',
    fn: async () => {
      try {
        await core.poll();
      } catch (error) {
        logger.warn(`Board review failed: ${error}`);
      }
    },
  });
  if (langfuse) {
    // Its own task: a slow or absent Langfuse must not delay the others.
    await scheduler.scheduleTask({
      id: 'capy-telemetry-export',
      frequency: { seconds: 5 },
      timeout: { minutes: 10 },
      scope: 'local',
      fn: () => core.telemetry.drain(),
    });
  }
  lifecycle.addShutdownHook(async () => {
    hub.close();
    await core.telemetry.stop();
    langfuse?.shutdown();
  });

  httpRouter.use(core.signalRouter());
  const requireReader = async (req: express.Request) => {
    await httpAuth.credentials(req, { allow: ['user', 'service'] });
  };
  // Capy API: the overview, hosts, herds, Capies and the board.
  // First, as drafts of workflows may be longer than other requests.
  httpRouter.use(core.workflowRouter({ requireReader, requireOperator }));
  httpRouter.use(core.escalationRouter(requireOperator));
  httpRouter.use(core.capyRouter({ requireReader, requireOperator }));
  httpRouter.use(
    core.boardRouter({
      requireOperator,
      requireReader,
      repoProblems,
    }),
  );
  httpRouter.use(
    await createRouter({
      enrollment,
      capabilityChecks: readCapabilityChecks(config),
      httpAuth,
      requireOperator,
      registry,
      core,
      hub,
      heartbeatTimeoutMs: timeoutSeconds * 1000,
    }),
  );
}

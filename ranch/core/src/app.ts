import { Escalations, type DeliverReply } from './application/escalations';
import { createEscalationRouter } from './api/escalationRouter';
import type { Knex } from 'knex';
import type express from 'express';
import { createBoardRouter } from './api/boardRouter';
import { createCapyRouter } from './api/capyRouter';
import { createSignalRouter } from './api/signalRouter';
import { createWorkflowRouter } from './api/workflowRouter';
import { Actions } from './application/actions';
import { ForemanInbox } from './application/foremanInbox';
import { Decisions } from './application/decisions';
import { Herds } from './application/herds';
import { endWaiting, type WorkflowLimits } from './domain';
import type { GitPort } from './application/gitPort';
import { Cleanups } from './application/cleanups';
import { Reviews } from './application/reviews';
import { Sources } from './application/sources';
import { Goals } from './application/goals';
import { GoalSources } from './application/goalSources';
import { planEnvironment } from './application/planEnvironment';
import { Scheduler } from './application/scheduler';
import { Workflows } from './application/workflows';
import type { IntegrationSettings } from '@letsdev-it/capy-core';
import type { Logger } from '@letsdev-it/capy-core';
import { RunnerProtocol } from './runner/protocol';
import { type SpanSink, Telemetry } from './telemetry';

export type CapyCoreOptions = {
  /** The client of the database of the host; tables are migrated with `migrate`. */
  knex: Knex;
  logger: Logger;
  /** Limits of the provisioning of a Capy. */
  provisioning: { acceptMs: number; readyMs: number };
  /**
   * How many runs of a workflow may go on at once, by its id; `default` is for
   * the others.
   */
  workflowLimits?: WorkflowLimits;
  /**
   * Where other systems reach `signalRouter`, e.g.
   * `https://capy.example.org/api/capy/signals`.
   */
  signalAddress?: string;
  /** Clone URL of a repository for the runner. */
  cloneUrl: (repo: string) => string;
  /** The Git provider of a repository. */
  git: (repo: string) => GitPort;
  /** Problems that keep a repository from being executed (Git integration). */
  repoProblems?: (repo: string) => string[];
  /** Where people outside open an item of the board; nothing when they cannot. */
  linkTo?: (kind: 'goal' | 'task', id: string) => string | undefined;
  /** Pushes the desired state to a host, if it is connected. */
  pushToHost: (host: string) => Promise<void>;
  deliverReply: DeliverReply;
  /** A host silent for longer is marked offline. */
  heartbeatTimeoutMs: number;
  /** Integration settings, migrated and initialised by the host: its Git runtimes feed `git`. */
  settings: IntegrationSettings;
  /** Where telemetry is exported; without it none is collected. */
  telemetrySink?: SpanSink;
  /** Defaults to `logger.warn`. */
  warn?: (message: string) => void;
};

export type BoardRouterHostOptions = {
  requireOperator: (req: express.Request) => Promise<string>;
  requireReader: (req: express.Request) => Promise<void>;
  repoProblems: (repo: string) => string[];
};

/**
 * Ranch as an application, put together from what the host passes
 * in. Run `migrate(knex)` first. The host calls `tick` and `poll` from its
 * scheduler, hands runner messages to `runner` and mounts `boardRouter`.
 */
export function createCapyCore(options: CapyCoreOptions) {
  const { knex, logger, heartbeatTimeoutMs } = options;
  const warn = options.warn ?? (message => logger.warn(message));
  const telemetry = new Telemetry({
    knex,
    logger,
    sink: options.telemetrySink,
  });
  const inbox = new ForemanInbox(knex, {
    workflowLimits: options.workflowLimits,
    signalAddress: options.signalAddress,
    onCommit: commit => telemetry.committed(commit),
  });
  const escalations = new Escalations(
    knex,
    inbox,
    options.deliverReply,
    telemetry,
  );
  const deliverAnswers = () => {
    void escalations
      .drain()
      .catch(error => warn(`Escalation delivery failed: ${error}`));
  };
  const herds = new Herds(knex, inbox);
  const scheduler = new Scheduler({ knex, inbox, herds });
  const notify = async (herd: string) => {
    const host = (await herds.herd(herd))?.host;
    if (host) await options.pushToHost(host);
  };
  const runner = new RunnerProtocol({
    knex,
    inbox,
    herds,
    scheduler,
    limits: options.provisioning,
    cloneUrl: options.cloneUrl,
  });
  const reviews = new Reviews({
    knex,
    inbox,
    git: options.git,
    notify,
    warn,
    telemetry,
  });
  const cleanups = new Cleanups({ knex, inbox, git: options.git, warn });
  const sources = new Sources({ knex, inbox, git: options.git });
  /** Hands what is ready to the Capies, without waiting for a heartbeat. */
  const handOver = async () => {
    await reviews.drain();
    await sources.drain();
    for (const herd of await scheduler.continueAll()) await notify(herd);
  };
  const actions = new Actions({
    knex,
    inbox,
    warn,
    connection: id => options.settings.active.http.get(id),
    moved: handOver,
  });
  /** Sends on what a decision made ready. */
  const moveOn = async () => {
    await handOver();
    await actions.drain();
  };
  const environment = () =>
    planEnvironment(herds, options.repoProblems ?? (() => []));
  const goals = new Goals({ knex, inbox, environment });
  const goalSources = new GoalSources({
    knex,
    inbox,
    sources: () => options.settings.active.sources,
    environment,
    linkTo: options.linkTo ?? (() => undefined),
    moved: moveOn,
    warn,
  });
  const workflows = new Workflows({ knex, inbox });
  const decisions = new Decisions({ knex, inbox, git: options.git });
  return {
    goals,
    inbox,
    herds,
    runner,
    reviews,
    /** Spans of the board and the runners; the host calls `drain` apart from other work. */
    telemetry,
    /** The HTTP API of the board, to be mounted by the host. */
    boardRouter: (host: BoardRouterHostOptions): express.Router =>
      createBoardRouter({
        knex,
        inbox,
        herds,
        logger,
        decisions,
        heartbeatTimeoutMs,
        workflowLimits: options.workflowLimits,
        afterDecision: moveOn,
        ...host,
      }),
    /** Takes signals from other systems, which have no account here. */
    signalRouter: (): express.Router =>
      createSignalRouter({ inbox, logger, afterSignal: moveOn }),
    /** The HTTP API of workflows and their editor. */
    workflowRouter: (
      host: Pick<BoardRouterHostOptions, 'requireReader' | 'requireOperator'>,
    ): express.Router =>
      createWorkflowRouter({
        workflows,
        logger,
        httpConnections: () => [...options.settings.active.http.keys()],
        ...host,
      }),
    escalationRouter: (
      requireOperator: BoardRouterHostOptions['requireOperator'],
    ) =>
      createEscalationRouter(
        knex,
        escalations,
        requireOperator,
        deliverAnswers,
      ),
    /** Capy API: `/overview`, `/herds` and `/capies`. */
    capyRouter: (
      host: Pick<BoardRouterHostOptions, 'requireReader' | 'requireOperator'>,
    ): express.Router =>
      createCapyRouter({ knex, herds, heartbeatTimeoutMs, ...host }),
    /** Periodic work of the runner protocol: provisioning limits, offline hosts. */
    tick: async () => {
      await runner.tick(heartbeatTimeoutMs);
      // The runner may need longer than a tick to acknowledge a reply.
      deliverAnswers();
      await actions.drain();
    },
    /** Periodic work of the Git provider: PR state and what follows from it. */
    poll: async () => {
      await reviews.poll();
      await cleanups.drain();
      await inbox.submit(endWaiting);
      await moveOn();
      await goalSources.poll();
    },
  };
}

export type CapyCore = ReturnType<typeof createCapyCore>;

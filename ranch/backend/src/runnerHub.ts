import {
  AuthService,
  HttpRouterService,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { EnrollmentStore, hashCredential } from './enrollment';
import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { isHostName } from './capyModel';
import {
  heartbeatSchema,
  observationSchema,
  SessionRequest,
  SessionResult,
  sessionResultSchema,
  telemetrySchema,
} from './protocol';
import type { CapyCore, DesiredState } from '@letsdev-it/capy-ranch-core';
import type { GithubApps } from './githubApps';
import {
  githubTokenRequestSchema,
  issueRunnerToken,
} from './githubCredentials';

/** The runner is not connected or did not answer in time. */
export class RunnerUnavailableError extends Error {
  name = 'RunnerUnavailableError';
}

type DistributiveOmit<T, K extends keyof any> = T extends unknown
  ? Omit<T, K>
  : never;

/**
 * One WebSocket per host: the runner sends heartbeats with the actual
 * state, Core replies with the full desired state, and pushes it again
 * whenever the board changes work of that host.
 */
export class RunnerHub {
  private readonly sockets = new Map<string, WebSocket>();
  /** Subject of the credentials each host's current connection was opened with. */
  private readonly subjects = new WeakMap<WebSocket, string>();
  private readonly digests = new WeakMap<WebSocket, string>();
  private readonly server = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    // Session histories are larger than heartbeats.
    maxPayload: 4 * 1024 * 1024,
  });
  private readonly requests = new Map<
    string,
    {
      host: string;
      resolve: (result: SessionResult) => void;
      reject: (error: Error) => void;
    }
  >();

  constructor(
    private readonly options: {
      enrollment: EnrollmentStore;
      auth: AuthService;
      /** Capy Core: herds, the board protocol and token decisions. */
      core: CapyCore;
      logger: LoggerService;
      /** GitHub Apps; without them runners get no GitHub tokens. */
      githubApps?: GithubApps;
      /** host → the only subject that may get credentials for it. */
      runnerSubjects?: Map<string, string>;
    },
  ) {}

  register(httpRouter: HttpRouterService) {
    const { auth, logger } = this.options;
    for (const enrolled of [false, true]) {
      httpRouter.addWebSocketHandler({
        path: enrolled ? '/enrollment/runner' : '/runner',
        authPolicy: enrolled ? 'unauthenticated' : undefined,
        handler: async ({ request, socket, head, credentials }) => {
          const host = new URL(request.url ?? '', 'http://x').searchParams.get(
            'host',
          );
          const reject = (status: string) =>
            socket.end(
              `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
              () => socket.destroy(),
            );
          if (!host || !isHostName(host)) return void reject('404 Not Found');
          let digest: string | undefined;
          let subject: string;
          if (enrolled) {
            const token =
              request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
            if (
              !token ||
              (await this.options.enrollment.authenticate(token)) !==
                host.toLowerCase()
            ) {
              return void reject('403 Forbidden');
            }
            digest = hashCredential(token);
            subject = `enrolled:${host}`;
            delete request.headers.authorization;
          } else {
            if (
              !auth.isPrincipal(credentials, 'service') ||
              !(await this.mayActAsHost(host, credentials.principal.subject))
            ) {
              return void reject('403 Forbidden');
            }
            subject = credentials.principal.subject;
          }
          if (!(await this.options.core.herds.host(host)))
            return void reject('404 Not Found');
          return void this.server.handleUpgrade(request, socket, head, ws => {
            if (digest) this.digests.set(ws, digest);
            this.subjects.set(ws, subject);
            this.attach(host, ws);
          });
        },
      });
    }
    logger.info('Runner WebSocket endpoint ready at /runner');
  }

  /**
   * A host bound in `capy.runners` accepts only its own subject, and a bound
   * subject acts only as its own host. Unbound hosts keep the shared reporter
   * token but never receive GitHub credentials.
   */
  async mayActAsHost(host: string, subject: string) {
    if (await this.options.enrollment.hasHost(host)) return false;
    const bindings = this.options.runnerSubjects;
    if (!bindings) return true;
    const bound = bindings.get(host);
    if (bound !== undefined) return bound === subject;
    return ![...bindings.values()].includes(subject);
  }

  disconnect(host: string) {
    for (const [name, ws] of this.sockets) {
      if (name.toLowerCase() === host.toLowerCase()) {
        ws.close(4003, 'Host credentials changed');
      }
    }
  }

  private async authorized(host: string, ws: WebSocket) {
    const digest = this.digests.get(ws);
    const valid = digest
      ? (await this.options.enrollment.authenticateHash(digest)) ===
        host.toLowerCase()
      : !(await this.options.enrollment.hasHost(host));
    if (!valid) ws.close(4003, 'Host credentials changed');
    return (
      valid && this.sockets.get(host) === ws && ws.readyState === WebSocket.OPEN
    );
  }

  /**
   * Asks the runner of a host about a session and waits for its answer.
   * Nothing about a session is sent unless asked.
   */
  request(
    host: string,
    message: DistributiveOmit<SessionRequest, 'requestId'>,
    timeoutMs = 15_000,
  ): Promise<SessionResult> {
    const ws = this.sockets.get(host);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new RunnerUnavailableError(`Runner of host ${host} is not connected`),
      );
    }
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined = undefined;
      const settle = () => {
        clearTimeout(timer);
        this.requests.delete(requestId);
      };
      timer = setTimeout(() => {
        settle();
        reject(
          new RunnerUnavailableError(`Runner of host ${host} did not answer`),
        );
      }, timeoutMs);
      this.requests.set(requestId, {
        host,
        resolve: result => {
          settle();
          resolve(result);
        },
        reject: error => {
          settle();
          reject(error);
        },
      });
      ws.send(JSON.stringify({ ...message, requestId }));
    });
  }

  close() {
    for (const ws of this.sockets.values()) ws.close(1001, 'shutting down');
    this.server.close();
  }

  private attach(host: string, ws: WebSocket) {
    const { logger } = this.options;
    this.sockets.get(host)?.close(4000, 'replaced by a newer connection');
    this.sockets.set(host, ws);
    logger.info(`Runner connected for host ${host}`);
    // Older runners ignore this message and send no telemetry.
    ws.send(
      JSON.stringify({
        type: 'telemetry.config',
        enabled: this.options.core.telemetry.enabled,
      }),
    );

    ws.on('message', async data => {
      try {
        await this.onMessage(host, ws, JSON.parse(String(data)));
      } catch (error) {
        logger.warn(`Rejected message from runner ${host}: ${error}`);
        ws.send(JSON.stringify({ type: 'error', message: String(error) }));
      }
    });
    ws.on('close', () => {
      if (this.sockets.get(host) === ws) {
        this.sockets.delete(host);
        for (const pending of [...this.requests.values()]) {
          if (pending.host === host) {
            pending.reject(
              new RunnerUnavailableError(`Runner of host ${host} disconnected`),
            );
          }
        }
      }
      logger.info(`Runner disconnected for host ${host}`);
    });
  }

  private async onMessage(host: string, ws: WebSocket, message: unknown) {
    if (!(await this.authorized(host, ws))) return;
    const type = (message as { type?: unknown } | null)?.type;
    if (type === 'github.token') {
      const request = githubTokenRequestSchema.parse(message);
      const result = await this.githubToken(host, ws, request);
      // Never log the token; the request IDs are enough to follow a denial.
      if (!result.ok) {
        this.options.logger.warn(
          `GitHub token denied to host ${host} for assignment ${request.assignmentId}, execution ${request.executionId}: ${result.error}`,
        );
      }
      if (await this.authorized(host, ws)) ws.send(JSON.stringify(result));
      return;
    }
    if (type === 'telemetry') {
      await this.telemetry(host, ws, message);
      return;
    }
    if (typeof type === 'string' && type.startsWith('session.')) {
      const result = sessionResultSchema.parse(message);
      const pending = this.requests.get(result.requestId);
      // Only the host that was asked may answer.
      if (pending?.host === host) pending.resolve(result);
      return;
    }
    const heartbeat = heartbeatSchema.parse(message);
    // Roles and withdrawal of herds come from Core.
    const stops = await this.options.core.runner.handleReport(host, heartbeat);
    await this.push(host, stops);
  }

  /** Without an acknowledgement the runner sends the batch again later. */
  private async telemetry(host: string, ws: WebSocket, message: unknown) {
    const { core, logger } = this.options;
    try {
      const { batchId, observations } = telemetrySchema.parse(message);
      const valid = observations.flatMap(o => {
        const parsed = observationSchema.safeParse(o);
        return parsed.success ? [parsed.data] : [];
      });
      const { accepted } = await core.telemetry.ingest(host, valid);
      if (accepted < observations.length) {
        logger.warn(
          `Refused ${
            observations.length - accepted
          } telemetry observations from host ${host}`,
        );
      }
      ws.send(JSON.stringify({ type: 'telemetry.ack', batchId }));
    } catch (error) {
      logger.warn(
        `Telemetry from host ${host} not stored: ${
          error instanceof Error ? error.name : 'Error'
        }`,
      );
    }
  }

  private githubToken(
    host: string,
    ws: WebSocket,
    request: ReturnType<typeof githubTokenRequestSchema.parse>,
  ) {
    const { githubApps, runnerSubjects } = this.options;
    if (!githubApps || this.sockets.get(host) !== ws) {
      return Promise.resolve({
        type: 'github.token.result' as const,
        requestId: request.requestId,
        ok: false as const,
        error: githubApps
          ? 'The connection was replaced'
          : 'GitHub Apps are not configured',
      });
    }
    return issueRunnerToken(
      { host, subject: this.subjects.get(ws), request },
      {
        apps: githubApps,
        board: this.options.core.runner,
        runnerSubjects: this.digests.has(ws)
          ? new Map([[host, `enrolled:${host}`]])
          : runnerSubjects ?? new Map(),
      },
    );
  }

  async push(host: string, stops?: DesiredState) {
    const ws = this.sockets.get(host);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const desired = await this.options.core.runner.desired(host);
    if (stops) mergeDesired(desired, stops);
    if (await this.authorized(host, ws)) ws.send(JSON.stringify(desired));
  }
}

function mergeDesired(target: DesiredState, source: DesiredState) {
  for (const herd of source.herds) {
    const existing = target.herds.find(h => h.name === herd.name);
    if (existing)
      existing.capies.push(
        ...herd.capies.filter(
          c => !existing.capies.some(e => e.capyId === c.capyId),
        ),
      );
    else target.herds.push(herd);
  }
}

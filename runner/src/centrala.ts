import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { GithubTokenDenied, type GithubToken, type GithubTokenRequest } from './github.ts';
import type { DesiredState, Heartbeat } from './runner.ts';
import type { SessionRequest, SessionResult } from './session.ts';
import type { TelemetryMessage } from './telemetry.ts';

/** A legacy backend sends no `config`, so nothing is sent to it. */
export type TelemetryEvent =
  | { kind: 'config'; enabled: boolean }
  | { kind: 'ack'; batchId: string }
  | { kind: 'disconnected' };

/**
 * The runner's link to the centrala: registration over HTTP and one
 * WebSocket per host for heartbeats and desired state. Reconnects with
 * backoff and registers again on every connection.
 */
export class CentralaClient {
  private readonly url: string;
  private readonly token: string;
  private readonly apiPath: string;
  private readonly host: string;
  private readonly registration: () => unknown;
  private readonly onDesired: (desired: DesiredState) => void;
  private readonly onSessionRequest: (request: SessionRequest) => void;
  private readonly onTelemetry: (event: TelemetryEvent) => void;
  private readonly log: (msg: string) => void;
  private ws?: WebSocket;
  private stopped = false;
  private alive = false;
  private pinger?: NodeJS.Timeout;
  private readonly tokenRequests = new Map<
    string,
    { resolve: (token: GithubToken) => void; reject: (error: Error) => void }
  >();

  constructor(options: {
    url: string;
    token: string;
    host: string;
    registration: () => unknown;
    onDesired: (desired: DesiredState) => void;
    onSessionRequest: (request: SessionRequest) => void;
    onTelemetry?: (event: TelemetryEvent) => void;
    log: (msg: string) => void;
  }) {
    this.url = options.url.replace(/\/$/, '');
    this.token = options.token;
    this.apiPath = options.token.startsWith('capy_host_') ? '/api/capy/enrollment' : '/api/capy';
    this.host = options.host;
    this.registration = options.registration;
    this.onDesired = options.onDesired;
    this.onSessionRequest = options.onSessionRequest;
    this.onTelemetry = options.onTelemetry ?? (() => {});
    this.log = options.log;
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  async run(onOpen: () => void) {
    let delay = 1000;
    while (!this.stopped) {
      try {
        await this.register();
        await this.connect(onOpen);
        delay = 1000;
      } catch (error) {
        this.log(`centrala unavailable: ${error}`);
      }
      if (this.stopped) return;
      await new Promise(r => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30_000);
    }
  }

  send(message: Heartbeat | SessionResult | TelemetryMessage) {
    if (this.connected) this.ws!.send(JSON.stringify(message));
  }

  /**
   * Asks the centrala for a GitHub token for the current execution of an
   * assignment. The centrala picks the App and repository itself.
   */
  requestGithubToken(request: GithubTokenRequest, timeoutMs = 15_000): Promise<GithubToken> {
    if (!this.connected) return Promise.reject(new Error('centrala is not connected'));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.tokenRequests.delete(requestId);
        reject(new Error('centrala did not answer the GitHub token request'));
      }, timeoutMs);
      this.tokenRequests.set(requestId, {
        resolve: token => {
          clearTimeout(timer);
          resolve(token);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.ws!.send(JSON.stringify({ type: 'github.token', requestId, ...request }));
    });
  }

  stop() {
    this.stopped = true;
    clearInterval(this.pinger);
    this.ws?.close(1000, 'runner stopping');
  }

  private async register() {
    const res = await fetch(`${this.url}${this.apiPath}/hosts/${encodeURIComponent(this.host)}/registration`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(await this.registration()),
    });
    if (!res.ok) throw new Error(`registration rejected: ${res.status} ${await res.text()}`);
  }

  /** Resolves when the connection closes. */
  private connect(onOpen: () => void) {
    return new Promise<void>((resolve, reject) => {
      const wsUrl = `${this.url.replace(/^http/, 'ws')}${this.apiPath}/runner?host=${encodeURIComponent(this.host)}`;
      const ws = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${this.token}` } });
      this.ws = ws;
      let opened = false;
      ws.on('open', () => {
        opened = true;
        this.alive = true;
        this.log('connected to centrala');
        // A sleeping laptop can leave a half-open socket; ping to notice it.
        this.pinger = setInterval(() => {
          if (!this.alive) return ws.terminate();
          this.alive = false;
          ws.ping();
        }, 15_000);
        onOpen();
      });
      ws.on('pong', () => (this.alive = true));
      ws.on('message', data => {
        try {
          const message = JSON.parse(String(data));
          if (message.type === 'desired') this.onDesired(message);
          else if (message.type === 'session.history' || message.type === 'session.reply') {
            this.onSessionRequest(message);
          } else if (message.type === 'github.token.result') {
            this.onGithubToken(message);
          } else if (message.type === 'telemetry.config') {
            this.onTelemetry({ kind: 'config', enabled: message.enabled === true });
          } else if (message.type === 'telemetry.ack') {
            this.onTelemetry({ kind: 'ack', batchId: String(message.batchId) });
          } else if (message.type === 'error') this.log(`centrala: ${message.message}`);
        } catch (error) {
          this.log(`bad message from centrala: ${error}`);
        }
      });
      ws.on('unexpected-response', (_req, res) => reject(new Error(`WebSocket upgrade rejected: ${res.statusCode}`)));
      ws.on('error', error => {
        if (!opened) reject(error);
      });
      ws.on('close', () => {
        clearInterval(this.pinger);
        this.onTelemetry({ kind: 'disconnected' });
        for (const [id, pending] of this.tokenRequests) {
          this.tokenRequests.delete(id);
          pending.reject(new Error('disconnected from centrala'));
        }
        if (opened) {
          this.log('disconnected from centrala');
          resolve();
        }
      });
    });
  }

  private onGithubToken(message: any) {
    const pending = this.tokenRequests.get(String(message.requestId));
    if (!pending) return;
    this.tokenRequests.delete(String(message.requestId));
    if (message.ok === true && typeof message.token === 'string' && typeof message.expiresAt === 'string') {
      pending.resolve({ token: message.token, expiresAt: message.expiresAt, role: message.role, repo: message.repo });
    } else {
      pending.reject(new GithubTokenDenied(String(message.error ?? 'GitHub token refused').slice(0, 500)));
    }
  }
}

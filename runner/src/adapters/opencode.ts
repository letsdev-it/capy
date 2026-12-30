import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import type { AssistantPart, FormField, HistoryEntry, PendingRequest, SessionSnapshot } from '../session.ts';
import { OpenCodeTelemetry, type UsageStore } from './opencodeTelemetry.ts';
import type { AgentAdapter, AgentEvent } from './types.ts';

/**
 * OpenCode adapter: one long-running `opencode serve` per herd, one session per
 * task, each in its own sandbox directory (set when the session is created and
 * sent with every request in the x-opencode-directory header). Events come from one SSE stream that covers
 * every directory of the server.
 *
 * Event mapping, checked against OpenCode 2.5.1:
 *   session.execution.started            → started
 *   session.step.started                 → busy (e.g. after a retry or a reply)
 *   permission.asked / form.created      → waiting-for-human
 *   permission.replied (also a rejection), form.replied|cancelled → busy
 *   session.retry.scheduled              → waiting-for-retry
 *   session.execution.succeeded|failed|interrupted → end of the execution
 * With a background command or subagent still running, session.execution.succeeded
 * only ends the turn: OpenCode resumes the session with the result by itself. The
 * work goes on (busy) until a turn ends with no background jobs left.
 * Only form.created carries the session id at data.form.sessionID.
 *
 * History and pending requests (OpenCode 2.5.1): GET /api/session/:id/message
 * (newest first), /permission and /form (pending only: answered forms leave the list).
 */
export class OpenCodeAdapter implements AgentAdapter {
  private readonly model: { providerID: string; id: string };
  private readonly log: (msg: string) => void;
  private readonly command: string;
  private readonly password = randomBytes(24).toString('base64url');
  private process?: ChildProcess;
  private baseUrl = '';
  private stream?: AbortController;
  private readonly queue: AgentEvent[] = [];
  private wake?: () => void;
  private stopped = false;
  private version?: string;
  private readonly telemetry: OpenCodeTelemetry;
  /** Sessions whose system prompt still has to be reported. */
  private readonly sandboxes = new Map<string, string>();
  /** Where each prompted session works, for requests made on its behalf. */
  private readonly directories = new Map<string, string>();
  /** Ended turns whose background jobs are being checked or awaited. */
  private readonly endedTurns = new Map<string, symbol>();
  /** When each session last showed that it lives, to say it only now and then. */
  private readonly signs = new Map<string, number>();
  private readonly backgroundPollMs: number;
  private readonly backgroundLimitMs: number;

  constructor(options: {
    model: string;
    log: (msg: string) => void;
    command?: string;
    usage?: UsageStore;
    backgroundPollMs?: number;
    backgroundLimitMs?: number;
  }) {
    const [providerID, ...rest] = options.model.split('/');
    this.model = { providerID, id: rest.join('/') };
    this.log = options.log;
    this.command = options.command ?? 'opencode';
    this.backgroundPollMs = options.backgroundPollMs ?? 5000;
    this.backgroundLimitMs = options.backgroundLimitMs ?? 15 * 60_000;
    this.telemetry = new OpenCodeTelemetry(
      (sessionId, origin, observation) => this.emit({ sessionId, kind: 'observation', origin, observation }),
      Date.now,
      options.usage,
    );
  }

  async start() {
    const port = await freePort();
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.process = spawn(this.command, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      env: { ...process.env, OPENCODE_SERVER_PASSWORD: this.password },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    this.process.stderr?.on('data', d => this.log(`opencode: ${String(d).trim()}`));
    this.process.on('exit', code => {
      if (!this.stopped) this.log(`opencode serve exited with code ${code}`);
    });
    await this.waitUntilReady();
    void this.listen();
  }

  describe() {
    return { tool: 'opencode', ...(this.version ? { version: this.version } : {}) };
  }

  async stop() {
    this.telemetry.flush();
    this.stopped = true;
    this.endedTurns.clear();
    this.stream?.abort();
    this.process?.kill('SIGTERM');
    this.wake?.();
  }

  async createSession(sandbox: string) {
    // The session's working directory comes from the body; the header alone
    // leaves it in the server's directory (OpenCode 2.5.1).
    const created = await this.call('POST', '/api/session', sandbox, {
      location: { directory: sandbox },
    });
    if (created.data.location?.directory !== sandbox) {
      throw new Error(`session opened in ${created.data.location?.directory}, expected ${sandbox}`);
    }
    const sessionId = created.data.id as string;
    this.telemetry.track(sessionId, true, sandbox);
    await this.call('POST', `/api/session/${sessionId}/model`, sandbox, { model: this.model });
    return sessionId;
  }

  async prompt(sessionId: string, sandbox: string, text: string, model?: string) {
    this.telemetry.track(sessionId, false, sandbox);
    this.sandboxes.set(sessionId, sandbox);
    this.directories.set(sessionId, sandbox);
    if (model !== undefined) {
      const [providerID, ...rest] = model.split('/');
      const id = rest.join('/');
      if (!providerID || !id) throw new Error('model must be provider/model');
      await this.call('POST', `/api/session/${sessionId}/model`, sandbox, { model: { providerID, id } });
    }
    await this.call('POST', `/api/session/${sessionId}/prompt`, sandbox, { text });
  }

  /**
   * PUT /api/session/:id/environment (OpenCode 2.5.1, in its OpenAPI spec but
   * not in the docs): "Replace the process environment used by local shell
   * commands for this session". Not stored in its database or logs; each call
   * replaces the previous variables of the session. It really replaces all of
   * them, PATH included, so the basic ones are passed along.
   */
  async setEnvironment(sessionId: string, sandbox: string, variables: Record<string, string>) {
    await this.call('PUT', `/api/session/${sessionId}/environment`, sandbox, {
      variables: { ...shellEnvironment(process.env), ...variables },
    });
  }

  async interrupt(sessionId: string, sandbox: string, signal?: AbortSignal) {
    const between = this.endedTurns.delete(sessionId);
    // Otherwise a job that ends later would wake the interrupted agent up.
    const jobs = await this.backgroundJobs(sessionId, sandbox, signal).catch(() => []);
    await this.cancelJobs(jobs, sandbox, signal);
    if (between && !(await this.isActive(sessionId, sandbox, signal))) {
      // Nothing runs, so OpenCode has nothing to interrupt and sends no event.
      this.emit({ sessionId, kind: 'interrupted' });
      return;
    }
    await this.call('POST', `/api/session/${sessionId}/interrupt`, sandbox, {}, signal);
  }

  /** Background commands and subagents that will still resume the session (experimental in OpenCode 2.5.1). */
  private async backgroundJobs(sessionId: string, sandbox: string, signal?: AbortSignal): Promise<{ id: string }[]> {
    const timeout = AbortSignal.timeout(5000);
    const res = await this.call('GET', `/api/experimental/job?sessionID=${encodeURIComponent(sessionId)}`, sandbox, undefined, signal ? AbortSignal.any([signal, timeout]) : timeout);
    return res?.data ?? [];
  }

  private async cancelJobs(jobs: { id: string }[], sandbox: string, signal?: AbortSignal) {
    await Promise.all(jobs.map(job =>
      this.call('POST', `/api/experimental/job/${encodeURIComponent(job.id)}/cancel`, sandbox, {}, signal)
        .catch(error => this.log(`background job not cancelled: ${error instanceof Error ? error.name : 'Error'}`))));
  }

  private async isActive(sessionId: string, sandbox: string, signal?: AbortSignal): Promise<boolean> {
    const res = await this.call('GET', '/api/session/active', sandbox, undefined, signal);
    return !!res?.data && Object.hasOwn(res.data, sessionId);
  }

  /**
   * A turn ended well. Without background jobs that is the end of the
   * execution. Otherwise the session stays busy until OpenCode resumes it (see
   * `onEvent`). Jobs over the limit are cancelled, which resumes it as well.
   */
  private async endTurn(sessionId: string) {
    const sandbox = this.directories.get(sessionId);
    const turn = Symbol(sessionId);
    this.endedTurns.set(sessionId, turn);
    const current = () => this.endedTurns.get(sessionId) === turn;
    const deadline = Date.now() + this.backgroundLimitMs;
    let waiting = false;
    let failures = 0;
    let idle = 0;
    while (sandbox && current()) {
      let jobs: { id: string }[] | undefined;
      try {
        jobs = await this.backgroundJobs(sessionId, sandbox);
        failures = 0;
      } catch (error) {
        if (current()) this.log(`background jobs not read: ${error instanceof Error ? error.name : 'Error'}`);
        // Without the experimental endpoint a turn ends the execution, as before.
        if (!waiting || ++failures >= 3) break;
      }
      if (!current()) return;
      if (jobs) {
        // After the last job the resumed turn may still be on its way: look twice.
        if (!jobs.length && (!waiting || ++idle >= 2)) break;
        if (jobs.length) {
          idle = 0;
          this.alive(sessionId); // these have a limit of their own
          if (!waiting) this.log(`${sessionId} waits for ${jobs.length} background job(s)`);
          waiting = true;
          if (Date.now() >= deadline) {
            this.log(`${sessionId}: background jobs cancelled after ${Math.round(this.backgroundLimitMs / 60_000)} min`);
            await this.cancelJobs(jobs, sandbox);
          }
        }
      }
      await sleep(this.backgroundPollMs);
    }
    if (sandbox && !current()) return;
    this.endedTurns.delete(sessionId);
    this.emit({ sessionId, kind: 'succeeded' });
  }

  async history(sessionId: string, sandbox: string): Promise<SessionSnapshot> {
    // The server allows at most 200 per page and sets both cursors whenever
    // there is data, so a full page is the only sign that older ones exist.
    const res = await this.call(
      'GET',
      `/api/session/${sessionId}/message?limit=${HISTORY_LIMIT}&order=desc`,
      sandbox,
    );
    const messages: any[] = res.data ?? [];
    const truncated = messages.length >= HISTORY_LIMIT;
    const entries = mapMessages([...messages].reverse());
    // Keep the whole answer well under 1 MB by dropping the oldest entries.
    let size = JSON.stringify(entries).length;
    let dropped = 0;
    while (size > MAX_JSON && dropped < entries.length - 1) size -= JSON.stringify(entries[dropped++]).length + 1;
    return {
      entries: entries.slice(dropped),
      pending: await this.pending(sessionId, sandbox),
      truncated: truncated || dropped > 0,
    };
  }

  async pending(sessionId: string, sandbox: string): Promise<PendingRequest[]> {
    const [permissions, forms] = await Promise.all([
      this.call('GET', `/api/session/${sessionId}/permission`, sandbox, undefined, AbortSignal.timeout(3000)),
      this.call('GET', `/api/session/${sessionId}/form`, sandbox, undefined, AbortSignal.timeout(3000)),
    ]);
    return [...(permissions.data ?? []).map(mapPermission), ...(forms.data ?? []).map(mapForm)];
  }

  async replyPermission(
    sessionId: string,
    sandbox: string,
    requestId: string,
    decision: 'once' | 'reject',
    message?: string,
  ) {
    if (decision !== 'once' && decision !== 'reject') throw new Error('only "once" and "reject" are allowed');
    await this.call(
      'POST',
      `/api/session/${sessionId}/permission/${encodeURIComponent(requestId)}/reply`,
      sandbox,
      { decision, ...(message ? { message } : {}) },
    );
  }

  async replyForm(sessionId: string, sandbox: string, formId: string, answer: Record<string, unknown>) {
    await this.call('POST', `/api/session/${sessionId}/form/${encodeURIComponent(formId)}/reply`, sandbox, {
      answer,
    });
  }

  async *events(): AsyncIterable<AgentEvent> {
    while (!this.stopped || this.queue.length) {
      const next = this.queue.shift();
      if (next) {
        yield next;
        continue;
      }
      await new Promise<void>(resolve => (this.wake = resolve));
    }
  }

  private emit(event: AgentEvent) {
    this.queue.push(event);
    this.wake?.();
  }

  private headers(sandbox?: string): Record<string, string> {
    return {
      authorization: `Basic ${Buffer.from(`opencode:${this.password}`).toString('base64')}`,
      'content-type': 'application/json',
      ...(sandbox ? { 'x-opencode-directory': sandbox } : {}),
    };
  }

  private async call(method: string, path: string, sandbox: string, body?: unknown, signal?: AbortSignal) {
    const res = await fetch(this.baseUrl + path, {
      method,
      signal,
      headers: this.headers(sandbox),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`opencode ${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  }

  private async waitUntilReady() {
    for (let i = 0; i < 100; i++) {
      try {
        const res = await fetch(`${this.baseUrl}/api/info`, { headers: this.headers() });
        if (res.ok) {
          this.version = ((await res.json().catch(() => undefined)) as { version?: string } | undefined)?.version;
          return;
        }
      } catch {
        // not listening yet
      }
      await sleep(200);
    }
    throw new Error('opencode serve did not start');
  }

  /** Reads the server-wide SSE stream and reconnects until stopped. */
  private async listen() {
    while (!this.stopped) {
      this.stream = new AbortController();
      try {
        const res = await fetch(`${this.baseUrl}/api/event`, {
          headers: this.headers(),
          signal: this.stream.signal,
        });
        if (!res.ok || !res.body) throw new Error(`event stream: ${res.status}`);
        let buffer = '';
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += Buffer.from(chunk).toString('utf8');
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (line.startsWith('data: ')) this.onEvent(JSON.parse(line.slice(6)));
          }
        }
      } catch (error) {
        if (this.stopped) return;
        this.log(`opencode event stream lost: ${error}`);
      }
      await sleep(1000);
    }
  }

  /**
   * The system prompt and the tool definitions belong to every model call but
   * are in no event. An experimental endpoint of OpenCode 2.5.1 has them; they
   * are read once per execution and left out if it is not there.
   */
  private async readSystemPrompt(sessionId: string) {
    const sandbox = this.sandboxes.get(sessionId);
    if (!sandbox) return;
    this.sandboxes.delete(sessionId);
    try {
      const { data, ...rest } = await this.call('GET', `/api/experimental/session/${sessionId}/context/raw?includePrompt=true`, sandbox, undefined, AbortSignal.timeout(5000));
      const parts: any[] = (data ?? rest).parts ?? [];
      this.telemetry.systemPrompt(sessionId, parts.filter(p => p.text).map(p => `# ${p.title}\n\n${p.text}`).join('\n\n'));
    } catch (error) {
      this.log(`system prompt not read: ${error instanceof Error ? error.name : 'Error'}`);
    }
  }

  /** Everything OpenCode says about a session or its subagents is a sign of life. */
  private alive(sessionId: string | undefined) {
    if (!sessionId || Date.now() - (this.signs.get(sessionId) ?? 0) < SIGN_EVERY_MS) return;
    this.signs.set(sessionId, Date.now());
    this.emit({ sessionId, kind: 'alive' });
  }

  onEvent(event: { id?: string; type: string; created?: number; data?: any }) {
    try {
      this.telemetry.onEvent(event);
    } catch (error) {
      this.log(`telemetry skipped ${event.type}: ${error instanceof Error ? error.name : 'Error'}`);
    }
    const sessionId: string | undefined = event.data?.sessionID ?? event.data?.form?.sessionID;
    if (!sessionId) return;
    this.alive(this.telemetry.rootOf(sessionId));
    if (event.type === 'session.step.first-token') void this.readSystemPrompt(sessionId);
    switch (event.type) {
      case 'session.execution.started':
        this.endedTurns.delete(sessionId); // resumed with the result of a background job
        return this.emit({ sessionId, kind: 'started' });
      case 'session.step.started':
      case 'permission.replied':
      case 'permission.rejected':
      case 'form.replied':
      case 'form.cancelled':
        return this.emit({ sessionId, kind: 'busy' });
      case 'permission.asked':
        return this.emit({ sessionId, kind: 'waiting-for-human', reason: 'permission' });
      case 'form.created': {
        const title = String(event.data?.form?.title ?? '');
        const refusalReason = title.startsWith('DEV refusal: ') ? title.slice('DEV refusal: '.length).trim().slice(0, 2000) : '';
        return this.emit({ sessionId, kind: 'waiting-for-human', reason: 'question', ...(refusalReason ? { refusalReason } : {}) });
      }
      case 'session.retry.scheduled':
        return this.emit({ sessionId, kind: 'waiting-for-retry' });
      case 'session.execution.succeeded':
        // Sessions this adapter did not prompt (e.g. subagents) have no execution to keep open.
        if (!this.directories.has(sessionId)) return this.emit({ sessionId, kind: 'succeeded' });
        void this.endTurn(sessionId);
        return;
      case 'session.execution.failed':
        return this.emit({
          sessionId,
          kind: 'failed',
          error: String(event.data?.error?.message ?? 'execution failed').slice(0, 2000),
        });
      case 'session.execution.interrupted':
        return this.emit({ sessionId, kind: 'interrupted' });
    }
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/**
 * What a shell needs to find programs and work as usual. A list of what is
 * allowed: the account's own logins (GITHUB_TOKEN, SSH_AUTH_SOCK, API keys)
 * must not reach the agent.
 */
const SHELL_VARIABLES = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TERM', 'TZ', 'LANG', 'LC_ALL', 'LC_CTYPE'];

export function shellEnvironment(env: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    SHELL_VARIABLES.flatMap(name => (env[name] ? [[name, env[name]]] : [])),
  );
}

const SIGN_EVERY_MS = 5000;
const HISTORY_LIMIT = 200;
const TEXT_LIMIT = 4000;
const MAX_JSON = 800_000;

const clip = (text: string, max = TEXT_LIMIT) => (text.length > max ? `${text.slice(0, max)}…` : text);
const iso = (ms: unknown) => new Date(typeof ms === 'number' ? ms : 0).toISOString();
const joinText = (content: any) =>
  Array.isArray(content)
    ? content
        .filter(c => c?.type === 'text' && typeof c.text === 'string')
        .map(c => c.text)
        .join('\n')
    : '';

/** Maps OpenCode messages (oldest first) to history entries; unknown or empty ones are skipped. */
export function mapMessages(messages: any[]): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  for (const m of messages) {
    const base = { id: String(m.id), at: iso(m.time?.created) };
    switch (m.type) {
      case 'user':
        entries.push({ kind: 'user', ...base, text: clip(String(m.text ?? ''), 20_000) });
        break;
      case 'assistant': {
        const parts: AssistantPart[] = [];
        for (const c of m.content ?? []) {
          if (c.type === 'text' && c.text) parts.push({ type: 'text', text: clip(String(c.text), 20_000) });
          else if (c.type === 'reasoning' && c.text) parts.push({ type: 'reasoning', text: clip(String(c.text)) });
          else if (c.type === 'tool') {
            const status = c.state?.status === 'streaming' ? 'pending' : c.state?.status;
            const output = joinText(c.state?.content);
            parts.push({
              type: 'tool',
              id: String(c.id),
              name: String(c.name),
              status: ['pending', 'running', 'completed', 'error'].includes(status) ? status : 'running',
              ...(c.state?.input !== undefined ? { input: clipInput(c.state.input) } : {}),
              ...(output ? { output: clip(output) } : {}),
              ...(c.state?.error ? { error: clip(errorText(c.state.error)) } : {}),
            });
          }
        }
        if (parts.length) entries.push({ kind: 'assistant', ...base, parts });
        break;
      }
      case 'shell':
        entries.push({
          kind: 'shell',
          ...base,
          command: clip(String(m.command ?? ''), 2000),
          status: String(m.status ?? ''),
          ...(typeof m.exit === 'number' || m.exit === null ? { exit: m.exit } : {}),
          ...(m.output?.output ? { output: clip(String(m.output.output)) } : {}),
        });
        break;
      case 'idle':
        entries.push({ kind: 'note', ...base, text: `Execution ${m.outcome ?? 'ended'}` });
        break;
      case 'model-switched':
        if (m.model) entries.push({ kind: 'note', ...base, text: `Model: ${m.model.providerID}/${m.model.id}` });
        break;
      case 'compaction':
        entries.push({ kind: 'note', ...base, text: 'Context compacted' });
        break;
      // system, synthetic, skill, location and agent selections carry nothing useful here
    }
  }
  return entries;
}

const errorText = (error: unknown) =>
  typeof error === 'string' ? error : String((error as any)?.message ?? JSON.stringify(error));

/** Tool input can be huge (whole files); keep it small enough to show. */
function clipInput(input: unknown): unknown {
  const json = JSON.stringify(input);
  if (json === undefined || json.length <= TEXT_LIMIT) return input;
  return clip(json);
}

export function mapPermission(p: any): PendingRequest {
  return {
    kind: 'permission',
    id: String(p.id),
    action: String(p.action),
    resources: (p.resources ?? []).map(String),
    ...(p.source?.type === 'tool' && p.source.id ? { toolCallId: String(p.source.id) } : {}),
    ...(p.message ? { message: String(p.message) } : {}),
  };
}

export function mapForm(f: any): PendingRequest {
  return {
    kind: 'form',
    id: String(f.id),
    title: String(f.title ?? ''),
    fields: (f.fields ?? []).filter((x: any) => !x?.hidden).flatMap(mapField),
  };
}

const pick = (src: any, keys: string[]) =>
  Object.fromEntries(keys.filter(k => src[k] !== undefined && src[k] !== null).map(k => [k, src[k]]));
const optionsOf = (src: any) =>
  (src.options ?? []).map((o: any) => pick(o, ['value', 'label', 'description']) as { value: string; label: string });

/** Keeps only the known properties of a field; fields of unknown type are dropped. */
function mapField(f: any): FormField[] {
  const base = pick(f, ['key', 'title', 'description', 'required']) as { key: string };
  switch (f.type) {
    case 'string':
      return [{ ...base, type: 'string', ...pick(f, ['custom', 'placeholder', 'default']), ...(f.options ? { options: optionsOf(f) } : {}) }];
    case 'multiselect':
      return [{ ...base, type: 'multiselect', options: optionsOf(f), ...pick(f, ['custom', 'minItems', 'maxItems', 'default']) }];
    case 'boolean':
      return [{ ...base, type: 'boolean', ...pick(f, ['default']) }];
    case 'number':
    case 'integer':
      return [{ ...base, type: f.type, ...pick(f, ['minimum', 'maximum', 'default']) }];
    case 'external':
      return [{ ...base, type: 'external', url: String(f.url ?? '') }];
    default:
      return [];
  }
}

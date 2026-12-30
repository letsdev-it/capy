import type { Observation, Usage } from '../telemetry.ts';

/** `origin` is the session the observation comes from: the session itself or one of its subagents. */
export type EmitObservation = (sessionId: string, origin: string, observation: Observation) => void;

/** Usage of a session reported so far. */
export type Reported = { usage: Usage; cost: number };

/** Keeps the totals of sessions across restarts of the runner. */
export type UsageStore = {
  load(sessionId: string): Reported | undefined;
  save(sessionId: string, reported: Reported): void;
};

type Attributes = NonNullable<Observation['attributes']>;
/** Chat messages, the form in which Langfuse shows a conversation. */
type Message = { role: 'system' | 'user' | 'tool'; content: unknown; tool_call_id?: string; name?: string };
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type Step = {
  number: number;
  input: Message[]; text: string[]; reasoning: string[]; calls: ToolCall[];
  start: number; first?: number; streamed?: number; model?: Observation['model']; agent?: string };
type Open = { id: string; name: string; label?: string; start: number; parentId?: string; attributes: Attributes; input?: unknown };
type Session = {
  /** The session of the Capy; differs for subagents. */
  root: string;
  subagentOf?: string;
  /** Where the session works, to show paths without it. */
  directory?: string;
  /** Model calls since the execution started or resumed. */
  count: number;
  /** The system prompt the model calls have shown so far. */
  system?: string;
  /** What the next model call sees for the first time. */
  fresh: Message[];
  inbox: Map<string, Message>;
  /** The first message, from which OpenCode makes the title. */
  opening?: unknown;
  /** Usage outside of the steps, until it is known whether it was the title. */
  auxiliary?: Observation;
  steps: Map<string, Step>;
  tools: Map<string, Open & { childSession?: string }>;
  waits: Map<string, Open>;
  retry?: Open;
  compaction?: { id: string; start: number };
  /** Unknown for a session from before the runner measured it. */
  reported?: Reported;
};

/**
 * Turns the events of OpenCode into observations. Checked against 2.5.1:
 *
 * - a step is one model call. `session.step.streamed` ends the call, while
 *   `session.step.ended` comes after its tools ran and brings tokens and cost;
 * - token counters are exclusive: input leaves out the cache, output leaves out
 *   reasoning. They are per step, so a continued session is not counted twice;
 * - a subagent works in its own session, which may outlive the call that made it;
 * - the title of a session is written by a model too, but the event stream shows
 *   it only as a difference in the running total (`session.usage.updated`).
 *
 * The input of a step holds the messages added since the previous step; together
 * the steps give the whole conversation, without repeating it in each of them.
 */
export class OpenCodeTelemetry {
  private readonly sessions = new Map<string, Session>();
  private readonly emit: EmitObservation;
  private readonly now: () => number;
  private readonly store?: UsageStore;

  constructor(emit: EmitObservation, now: () => number = Date.now, store?: UsageStore) {
    this.emit = emit;
    this.store = store;
    this.now = now;
  }

  /** Follows a session of a Capy. `created`: it has just been created, so nothing was used yet. */
  track(sessionId: string, created = false, directory?: string) {
    if (this.sessions.has(sessionId)) return;
    const session = newSession(sessionId, created);
    session.directory = directory;
    this.sessions.set(sessionId, session);
    // OpenCode may have finished a call after the runner died; the difference in the totals shows it.
    if (!created) session.reported = this.store?.load(sessionId);
  }

  /**
   * The system prompt is in no event. It is shown once, as the first message
   * of the model call running now, and again only after it changed.
   */
  systemPrompt(sessionId: string, content: string) {
    const session = this.sessions.get(sessionId);
    if (!session || !content || session.system === content) return;
    session.system = content;
    const step = [...session.steps.values()].at(-1);
    (step?.input ?? session.fresh).unshift({ role: 'system', content });
  }

  /** The session of the Capy a session belongs to; undefined for one nobody follows. */
  rootOf(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.root;
  }

  /** Closes everything still open, when OpenCode is about to stop. */
  flush() {
    for (const id of this.sessions.keys()) this.closeAll(id, this.now());
  }

  onEvent(event: { id?: string; type: string; created?: number; data?: any }) {
    const { type, data = {} } = event;
    const at = typeof event.created === 'number' ? event.created : this.now();
    if (type === 'session.created') return this.onCreated(data);
    const sessionId: string | undefined = data.sessionID ?? data.form?.sessionID;
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!sessionId || !session) return;
    if (type.startsWith('session.step.') || type.startsWith('session.execution.')) {
      this.closeOpen(sessionId, session.retry, at);
      session.retry = undefined;
    }

    switch (type) {
      case 'session.execution.started':
        session.count = 0;
        break;
      case 'session.inbox.enqueued': {
        const payload = data.item?.payload;
        session.inbox.set(data.inboxID, { role: 'user', content: payload?.text ?? payload ?? data.item });
        break;
      }
      case 'session.inbox.delivered': {
        const message = session.inbox.get(data.inboxID);
        session.inbox.delete(data.inboxID);
        if (message) session.fresh.push(message);
        session.opening ??= message?.content;
        break;
      }
      case 'session.text.ended':
        session.steps.get(data.assistantMessageID)?.text.push(String(data.text ?? ''));
        break;
      case 'session.reasoning.ended':
        if (data.text) session.steps.get(data.assistantMessageID)?.reasoning.push(String(data.text));
        break;
      case 'session.renamed':
        if (session.auxiliary) {
          session.auxiliary = {
            ...session.auxiliary, name: 'llm.title', input: session.opening, output: data.title,
            attributes: { ...session.auxiliary.attributes, purpose: 'title', content: 'reported' },
          };
          this.flushAuxiliary(sessionId, session);
        }
        break;
      case 'session.step.started':
        // A retried step starts again with the same input.
        session.steps.set(data.assistantMessageID, {
          number: session.steps.get(data.assistantMessageID)?.number ?? ++session.count,
          input: session.steps.get(data.assistantMessageID)?.input ?? session.fresh.splice(0), text: [], reasoning: [], calls: [], start: at, model: modelOf(data.model), agent: text(data.agent) });
        break;
      case 'session.step.first-token': {
        const step = session.steps.get(data.assistantMessageID);
        if (step) step.first ??= at;
        break;
      }
      case 'session.step.streamed': {
        const step = session.steps.get(data.assistantMessageID);
        if (step) step.streamed = at;
        break;
      }
      case 'session.step.ended':
      case 'session.step.failed':
        this.endStep(sessionId, session, data, at, type === 'session.step.failed');
        break;
      case 'session.tool.input.started':
        session.tools.set(data.id, {
          id: toolKey(data.id), name: `tool.${text(data.name) ?? 'unknown'}`, start: at, attributes: {},
          label: capital(text(data.name) ?? 'Unknown tool'),
          // A call seen without its model call hangs directly below the run.
          ...(session.steps.has(data.assistantMessageID) ? { parentId: stepKey(data.assistantMessageID) } : {}),
        });
        break;
      case 'session.tool.called': {
        // Writing the input belongs to the model call; the tool starts here.
        const tool = session.tools.get(data.id);
        if (tool) {
          tool.start = at;
          tool.input = data.input;
          tool.label = toolLabel(tool.name.slice('tool.'.length), data.input, session.directory);
          session.steps.get(data.assistantMessageID)?.calls.push({
            id: data.id, type: 'function',
            function: { name: tool.name.slice('tool.'.length), arguments: JSON.stringify(data.input ?? {}) },
          });
        }
        break;
      }
      case 'session.tool.success':
      case 'session.tool.failed': {
        const tool = session.tools.get(data.id);
        session.tools.delete(data.id);
        if (!tool) break;
        const failed = type === 'session.tool.failed';
        const exit = data.metadata?.exit;
        const output = contentOf(data.content);
        const error = failed ? messageOf(data.error) : undefined;
        session.fresh.push({ role: 'tool', tool_call_id: data.id, name: tool.name.slice('tool.'.length), content: output ?? error });
        this.closeOpen(sessionId, tool, at, failed ? 'error' : undefined, {
          ...(failed ? { error_type: text(data.error?.type) ?? 'unknown' } : {}),
          ...(typeof exit === 'number' ? { exit_code: exit } : {}),
        }, { output: output ?? error, error });
        break;
      }
      case 'permission.asked':
        this.openWait(session, data.id, at, 'permission', data.source?.type === 'tool' ? data.source.id : undefined, {
          ...(text(data.action) ? { action: text(data.action)! } : {}),
        }, { action: data.action, resources: data.resources, message: data.message });
        break;
      case 'form.created':
        this.openWait(session, data.form.id, at, 'question', data.form.metadata?.tool?.id, {}, { title: data.form.title, fields: data.form.fields });
        break;
      case 'permission.replied':
      case 'form.replied':
      case 'form.cancelled': {
        const id = data.requestID ?? data.id;
        const wait = session.waits.get(id);
        session.waits.delete(id);
        const resolution = type === 'permission.replied' ? replyOf(data.reply) : type === 'form.replied' ? 'answered' : 'cancelled';
        this.closeOpen(sessionId, wait, at, undefined, { resolution }, { output: data.answer ?? data.reply ?? resolution });
        break;
      }
      case 'session.retry.scheduled':
        session.retry = {
          id: `retry:${data.assistantMessageID}:${data.attempt}`,
          name: 'wait.retry',
          start: at,
          input: data.error,
          attributes: {
            attempt: Number(data.attempt) || 0,
            error_type: text(data.error?.type) ?? 'unknown',
            ...(typeof data.error?.status === 'number' ? { http_status: data.error.status } : {}),
          },
        };
        break;
      case 'session.compaction.started':
        session.compaction = { id: `compaction:${event.id ?? at}`, start: at };
        break;
      case 'session.compaction.ended':
      case 'session.compaction.failed': {
        const { id, start } = session.compaction ?? { id: `compaction:${event.id ?? at}`, start: at };
        session.compaction = undefined;
        this.generation(sessionId, session, {
          id, name: 'llm.compaction', start, end: at, model: modelOf(data.model),
          ...(type.endsWith('failed') ? { status: 'error' as const } : {}),
          input: 'The conversation so far',
          output: data.text,
          ...(data.error ? { error: messageOf(data.error) } : {}),
          attributes: { purpose: 'compaction' },
        }, data);
        break;
      }
      case 'session.usage.updated':
        this.reconcileUsage(sessionId, session, data, at, event.id);
        break;
      case 'session.execution.succeeded':
      case 'session.execution.failed':
      case 'session.execution.interrupted':
        this.closeAll(sessionId, at);
        break;
    }
  }

  private onCreated(data: any) {
    const parent = data.parentID ? this.sessions.get(data.parentID) : undefined;
    if (!parent) return;
    // The event does not name the tool call, so only a single candidate is trusted.
    const calls = [...parent.tools.values()].filter(t => SUBAGENT_TOOLS.has(t.name) && !t.childSession);
    const call = calls.length === 1 ? calls[0] : undefined;
    if (call) call.childSession = data.sessionID;
    const child = newSession(parent.root, true);
    child.directory = data.location?.directory ?? parent.directory;
    child.subagentOf = call?.id ?? parent.subagentOf ?? '';
    this.sessions.set(data.sessionID, child);
  }

  private endStep(sessionId: string, session: Session, data: any, at: number, failed: boolean) {
    const step = session.steps.get(data.assistantMessageID);
    session.steps.delete(data.assistantMessageID);
    // Without its start the step was seen only in part, e.g. after the event stream reconnected.
    this.generation(sessionId, session, {
      id: stepKey(data.assistantMessageID),
      name: 'llm.step',
      start: step?.start ?? at,
      end: step?.streamed ?? at,
      ...(step ? { label: `Generation ${step.number}` } : {}),
      firstTokenAt: step?.first,
      model: step?.model,
      ...conversation(step),
      ...(failed ? { status: 'error' as const, error: messageOf(data.error) } : {}),
      attributes: {
        purpose: 'step',
        ...(step ? {} : { timing: 'unknown' }),
        ...(step?.agent ? { agent: step.agent } : {}),
        ...(text(data.finish) ? { finish: text(data.finish)! } : {}),
        ...(failed ? { error_type: text(data.error?.type) ?? 'unknown' } : {}),
      },
    }, data);
  }

  private flushAuxiliary(sessionId: string, session: Session) {
    const { auxiliary } = session;
    session.auxiliary = undefined;
    if (auxiliary) this.report(sessionId, session, auxiliary);
  }

  /** A model call with whatever usage OpenCode reported for it. */
  private generation(sessionId: string, session: Session, observation: Omit<Observation, 'kind'>, data: any) {
    const usage = usageOf(data.tokens);
    const cost = typeof data.cost === 'number' ? data.cost : undefined;
    if (session.reported) {
      if (usage) session.reported.usage = combine(session.reported.usage, usage, 1);
      session.reported.cost += cost ?? 0;
      this.save(sessionId, session);
    }
    this.report(sessionId, session, measured({ ...observation, kind: 'generation' }, usage, cost));
  }

  /** What the running total holds beyond the calls seen so far: the title, or calls lost with the stream. */
  private reconcileUsage(sessionId: string, session: Session, data: any, at: number, eventId?: string) {
    const usage = usageOf(data.tokens);
    if (!usage || typeof data.cost !== 'number') return;
    const known = session.reported;
    session.reported = { usage, cost: data.cost };
    this.save(sessionId, session);
    if (!known) return;
    const extra = combine(usage, known.usage, -1);
    if (total(extra) <= 0 || Object.values(extra).some(n => n < 0)) return;
    const cost = data.cost - known.cost;
    this.flushAuxiliary(sessionId, session);
    session.auxiliary = measured({
      id: `usage:${eventId ?? at}`,
      kind: 'generation',
      name: 'llm.auxiliary',
      start: at,
      end: at,
      attributes: { purpose: 'auxiliary', timing: 'unknown', content: 'not reported by OpenCode' },
    }, extra, cost > 1e-12 ? cost : undefined);
  }

  private save(sessionId: string, session: Session) {
    if (session.reported && session.subagentOf === undefined) this.store?.save(sessionId, session.reported);
  }

  private openWait(session: Session, id: string, at: number, waitingFor: string, toolId: unknown, attributes: Attributes, input: unknown) {

    session.waits.set(id, {
      id: `wait:${id}`,
      name: 'wait.human',
      label: `Wait for human · ${waitingFor}`,
      start: at,
      ...(typeof toolId === 'string' ? { parentId: toolKey(toolId) } : {}),
      input,
      attributes: { waiting_for: waitingFor, ...attributes },
    });
  }

  private closeOpen(sessionId: string, open: Open | undefined, at: number, status?: Observation['status'], attributes?: Attributes, result?: Pick<Observation, 'output' | 'error'>) {
    const session = this.sessions.get(sessionId);
    if (!open || !session) return;
    this.report(sessionId, session, {
      id: open.id, name: open.name, ...(open.label ? { label: open.label } : {}), kind: 'span', start: open.start, end: at, input: open.input, ...result,
      ...(open.parentId ? { parentId: open.parentId } : {}),
      ...(status ? { status } : {}),
      attributes: { ...open.attributes, ...attributes },
    });
  }

  /** The execution ended: whatever did not finish was interrupted with it. */
  private closeAll(sessionId: string, at: number) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.flushAuxiliary(sessionId, session);
    for (const open of [...session.waits.values(), ...session.tools.values()]) this.closeOpen(sessionId, open, at, 'interrupted');
    this.closeOpen(sessionId, session.retry, at, 'interrupted');
    for (const [id, step] of session.steps) {
      this.report(sessionId, session, {
        id: stepKey(id), kind: 'generation', name: 'llm.step', label: `Generation ${step.number} · interrupted`, start: step.start, end: at, status: 'interrupted',
        firstTokenAt: step.first, model: step.model, ...conversation(step), attributes: { purpose: 'step', usage_reported: false, cost_source: 'unreported' },
      });
    }
    session.waits.clear();
    session.tools.clear();
    session.steps.clear();
    session.retry = undefined;
    session.compaction = undefined;
  }

  private report(sessionId: string, session: Session, observation: Observation) {
    const subagent = session.subagentOf !== undefined;
    this.emit(session.root, sessionId, {
      ...observation,
      end: Math.max(observation.start, observation.end),
      ...(!observation.parentId && session.subagentOf ? { parentId: session.subagentOf } : {}),
      attributes: { ...observation.attributes, ...(subagent ? { subagent: true } : {}) },
    });
  }
}

const SUBAGENT_TOOLS = new Set(['tool.subagent', 'tool.task']);
const toolKey = (id: string) => `tool:${id}`;
const stepKey = (id: string) => `step:${id}`;
const text = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 200) : undefined);
const replyOf = (reply: unknown) => text(reply) ?? text((reply as any)?.decision) ?? text((reply as any)?.type) ?? 'answered';

const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replaceAll('_', ' ');

/** The argument that says most about a call, by the tools of OpenCode 2.5.1. */
const TELLING = ['command', 'path', 'filePath', 'pattern', 'query', 'url', 'description', 'name'];

/** What a call did, taken from its input as it is, e.g. "Shell · git status". */
function toolLabel(tool: string, input: any, directory?: string): string {
  let detail = input?.questions?.[0]?.question ?? TELLING.map(key => input?.[key]).find(v => typeof v === 'string' && v);
  if (typeof detail !== 'string') return capital(tool);
  // macOS shows temporary directories with and without /private.
  for (const root of directory ? [`/private${directory}`, directory] : []) {
    detail = detail.replaceAll(`${root}/`, '').replaceAll(root, '.');
  }
  // Agents often start with a change of directory or of PATH that says nothing.
  detail = detail.trim().replace(/^(?:(?:cd|export) \S+\s*(?:&&|;|\n)\s*)+/, '').split('\n')[0].trim();
  return detail ? `${capital(tool)} · ${detail}` : capital(tool);
}

const messageOf = (error: any): string => (typeof error === 'string' ? error : String(error?.message ?? error?.type ?? 'unknown error'));

/** Text as text; anything else, e.g. a file, by its description instead of its bytes. */
function contentOf(content: any): unknown {
  if (!Array.isArray(content) || !content.length) return undefined;
  const parts = content.map(c => (c?.type === 'text' ? c.text : { type: c?.type, mime: c?.mime, name: c?.name }));
  return parts.every(p => typeof p === 'string') ? parts.join('\n') : parts;
}

function conversation(step: Step | undefined): Pick<Observation, 'input' | 'output'> {
  if (!step) return {};
  return {
    input: step.input,
    output: {
      role: 'assistant',
      content: step.text.join('\n'),
      ...(step.reasoning.length ? { reasoning: step.reasoning.join('\n') } : {}),
      ...(step.calls.length ? { tool_calls: step.calls } : {}),
    },
  };
}

const newSession = (root: string, created: boolean): Session => ({
  root,
  count: 0,
  fresh: [],
  inbox: new Map(),
  steps: new Map(),
  tools: new Map(),
  waits: new Map(),
  ...(created ? { reported: { usage: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0 } } : {}),
});

function modelOf(model: any): Observation['model'] {
  const provider = text(model?.providerID);
  const id = text(model?.id);
  if (!provider || !id) return undefined;
  return { provider, id, ...(text(model.variant) ? { variant: text(model.variant)! } : {}) };
}

function usageOf(tokens: any): Usage | undefined {
  if (!tokens) return undefined;
  const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
  return {
    input: count(tokens.input), output: count(tokens.output), reasoning: count(tokens.reasoning),
    cacheRead: count(tokens.cache?.read), cacheWrite: count(tokens.cache?.write),
  };
}

const total = (u: Usage) => u.input + u.output + u.reasoning + u.cacheRead + u.cacheWrite;
const combine = (a: Usage, b: Usage, sign: 1 | -1): Usage => ({
  input: a.input + sign * b.input,
  output: a.output + sign * b.output,
  reasoning: a.reasoning + sign * b.reasoning,
  cacheRead: a.cacheRead + sign * b.cacheRead,
  cacheWrite: a.cacheWrite + sign * b.cacheWrite,
});

/** OpenCode reports 0 when it has no counters or no price for a model; that is not "free". */
function measured(observation: Observation, usage: Usage | undefined, cost: number | undefined): Observation {
  const counted = !!usage && total(usage) > 0;
  const priced = cost !== undefined && cost > 0;
  return {
    ...observation,
    ...(counted ? { usage } : {}),
    ...(priced ? { costUsd: cost } : {}),
    attributes: { ...observation.attributes, usage_reported: counted, cost_source: priced ? 'opencode' : 'unreported' },
  };
}

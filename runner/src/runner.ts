import type { AgentAdapter, AgentEvent } from './adapters/types.ts';
import type { HerdConfig } from './config.ts';
import type { DevBranches } from './sandbox.ts';
import { needsGithub, TokenLease, type RequestGithubToken } from './github.ts';
import type { ExecutionRecord, ExecutionUsage, Journal, StopReason } from './journal.ts';
import type { PendingRequest, SessionHistory, SessionRequest, SessionResult } from './session.ts';
import { ExecutionTelemetry, type Usage } from './telemetry.ts';
import { createHash } from 'node:crypto';

/** Protocol shapes, mirrored from the capy plugin. */
export type CapyStatus = 'idle' | 'busy' | 'waiting-for-human' | 'waiting-for-quota' | 'waiting-for-retry';

/** When the runner ends an execution by itself. */
export type Limits = {
  /** Without any sign of life. */
  silenceMs: number;
  /** Of work, however lively. */
  workMs: number;
  /** What is left of the budget for this execution. */
  costUsd?: number;
  /** Without what was read from the cache. */
  tokens?: number;
};

export type DesiredCapy = {
  /** Assigned by the centrala. Entries without `board: true` are ignored. */
  capyId?: string | null;
  board?: true;
  name: string | null;
  taskId: string;
  assignmentId: string;
  executionId: string | null;
  /** `prompt` is the complete order of the centrala and is passed on as it is. */
  task?: { title: string; prompt: string; repo?: string; role: string; revision?: string; dev?: DevBranches; model?: string;
    /** The Capy only looks at `revision`: a token that can only read, and nothing of its own stays in the checkout. */
    access?: 'read';
    limits?: Limits };
  /** The assignment ended: stop, retire, keep the data. */
  status?: 'retired';
};

export type DesiredState = {
  type: 'desired';
  herds: Array<{ name: string; capies: DesiredCapy[] }>;
};

export type Heartbeat = {
  type: 'heartbeat';
  herds: Array<{
    name: string;
    boardSlots?: number;
    capies: Array<{
      capyId: string;
      board: true;
      accepted?: true;
      refusal?: string;
      name: string;
      taskId: string;
      assignmentId: string;
      status: CapyStatus;
      waitingFor?: 'question' | 'permission';
      pending?: PendingRequest[];
      execution: { id: string; state: 'running' | 'succeeded' | 'failed' | 'interrupted'; error?: string; refusalReason?: string; summary?: string } | null;
    }>;
  }>;
};

type Herd = { config: HerdConfig; adapter: AgentAdapter };

export type RunnerOptions = {
  herds: Herd[];
  journal: Journal;
  /** A sandbox named after the new Capy, or the Capy's existing one. */
  prepareSandbox: (
    capyId: string,
    repo?: string,
    revision?: string,
    existingSandbox?: string,
    dev?: DevBranches,
    env?: Record<string, string>,
    access?: 'read',
  ) => Promise<string>;
  /**
   * GitHub credentials: tokens from the centrala and the environment
   * that gives one to gh and Git. Without them executions get no GitHub setup.
   */
  github?: {
    requestToken: RequestGithubToken;
    env: (token: string | undefined, access?: 'read') => Record<string, string>;
  };
  onChange: () => void;
  log: (msg: string) => void;
  /** Measurements of executions; they never affect the work. */
  telemetry?: ExecutionTelemetry;
  /** How long to wait for a tool to confirm an interrupt. */
  interruptTimeoutMs?: number;
};

/** A longer pause between two checks means that the host slept. */
const SLEPT_MS = 60_000;

/** A call of a small model costs a part of a cent; two digits of it always show. */
function dollars(usd: number) {
  const digits = usd > 0 && usd < 0.1 ? Math.ceil(-Math.log10(usd)) + 1 : 2;
  return `$${usd.toFixed(Math.min(digits <= 2 ? 2 : Math.max(4, digits), 20))}`;
}
const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;
const spentTokens = ({ tokens: t }: ExecutionUsage) => t.input + t.output + t.reasoning + t.cacheWrite;

/** The first limit the execution is over, and how to say it. */
function overLimit(limits: Limits, usage: ExecutionUsage, silentMs: number): { reason: StopReason; error: string } | undefined {
  const { costUsd, tokens, workMs, silenceMs } = limits;
  if (costUsd !== undefined && (usage.costUsd ?? 0) >= costUsd) {
    return { reason: 'budget', error: `Used ${dollars(usage.costUsd ?? 0)}, and ${dollars(Math.max(0, costUsd))} was left of the budget` };
  }
  if (tokens !== undefined && spentTokens(usage) >= tokens) {
    return { reason: 'budget', error: `Used ${spentTokens(usage)} tokens, and ${Math.max(0, tokens)} were left of the budget` };
  }
  if (usage.workedMs >= workMs) return { reason: 'time', error: `Worked for ${minutes(usage.workedMs)}, the limit is ${minutes(workMs)}` };
  if (silentMs >= silenceMs) return { reason: 'stuck', error: `No sign of life for ${minutes(silentMs)}` };
  return undefined;
}

type Watch = {
  executionId: string;
  limits?: Limits;
  usage: ExecutionUsage;
  silentMs: number;
  /** Being ended for this; the tool has not confirmed it yet. */
  stopping?: { reason: StopReason; error: string };
};

const RESUME_PROMPT =
  'Praca nad tym zadaniem została przerwana. Sprawdź stan sandboxa i kontynuuj od miejsca przerwania.';

/**
 * Keeps the host's Capies in line with the desired state from the centrala
 * and reports their actual state.
 */
export class Runner {
  private readonly herds = new Map<string, Herd>();
  private readonly journal: Journal;
  private readonly options: RunnerOptions;
  private readonly status = new Map<string, CapyStatus>();
  private readonly waiting = new Map<string, Extract<AgentEvent, { kind: 'waiting-for-human' }>>();
  private readonly repliesInFlight = new Map<string, { digest: string; done: Promise<void> }>();
  private readonly refusals = new Map<string, string>();
  private readonly sessionToCapy = new Map<string, string>();
  private readonly waiters = new Map<string, (event: AgentEvent) => void>();
  /** The running execution's GitHub token per Capy; never persisted. */
  private readonly leases = new Map<string, TokenLease>();
  private readonly telemetry: ExecutionTelemetry;
  /** The running execution of each Capy, measured against its limits. */
  private readonly watches = new Map<string, Watch>();
  private checkedAt?: number;
  /** The execution that started a subagent; it may still report after the next one began. */
  private readonly origins = new Map<string, string>();
  /** Capies with work to continue, waiting for a free place in maxConcurrency, oldest first. */
  private readonly queued = new Set<string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(options: RunnerOptions) {
    this.options = options;
    this.journal = options.journal;
    this.telemetry = options.telemetry ?? new ExecutionTelemetry({ journal: options.journal, log: options.log });
    for (const herd of options.herds) this.herds.set(herd.config.name, herd);
    for (const capy of this.journal.activeCapies()) {
      if (capy.sessionId) this.sessionToCapy.set(JSON.stringify([capy.herd, capy.sessionId]), capy.capyId);
    }
  }

  /** Consumes adapter events until the adapters stop. */
  async listen() {
    await Promise.all(
      [...this.herds.entries()].map(async ([name, { adapter }]) => {
        for await (const event of adapter.events()) this.onEvent(event, name);
      }),
    );
  }

  /** Applies a desired state; calls are serialized. */
  reconcile(desired: DesiredState): Promise<void> {
    this.queue = this.queue
      .then(() => this.apply(desired))
      .catch(error => this.options.log(`reconcile failed: ${error}`));
    return this.queue;
  }

  heartbeat(): Heartbeat {
    const capies = this.journal.activeCapies();
    const refusals = this.journal.boardRefusals();
    return {
      type: 'heartbeat',
      herds: [...this.herds.keys()].map(name => ({
        name,
        boardSlots: this.boardSlots(name),
        capies: [
          ...capies
          .filter(c => c.herd === name && !refusals.some(r => r.capyId === c.capyId))
          .map(c => {
            const exec = this.journal.lastExecution(c.capyId);
            const status = !c.boardReady ? 'idle' : this.statusOf(c.capyId, exec);
            const waitingFor = status === 'waiting-for-human' ? this.waiting.get(c.capyId)?.reason : undefined;
            return {
              capyId: c.capyId,
              board: true as const,
              ...(!c.boardReady ? { accepted: true as const } : {}),
              name: c.name,
              taskId: c.taskId,
              assignmentId: c.assignmentId,
              status,
              ...(waitingFor ? { waitingFor } : {}),
              execution: exec
                ? {
                    id: exec.id,
                    // Suspended work is still owed; it resumes on the next desired state.
                    state: exec.state === 'suspended' ? 'running' : exec.state,
                    ...(exec.error ? { error: exec.error } : {}),
                    ...(exec.state !== 'running' && exec.state !== 'suspended' && this.telemetry.summary(c.capyId, exec.id)
                      ? { summary: this.telemetry.summary(c.capyId, exec.id) }
                      : {}),
                    ...(exec.stopped ? { stopped: exec.stopped } : {}),
                    ...(exec.usage && exec.state !== 'running' && exec.state !== 'suspended' ? { usage: exec.usage } : {}),
                    ...(this.refusals.has(c.capyId) ? { refusalReason: this.refusals.get(c.capyId) } : {}),
                  }
                : null,
            };
          }),
          ...refusals.filter(r => r.herd === name).map(({ herd, ...r }) => ({
            ...r, board: true as const, status: 'idle' as const, execution: null,
          })),
        ],
      })),
    };
  }

  /** Refresh actual pending requests before sending; omitted means the adapter could not report them. */
  async heartbeatWithPending(): Promise<Heartbeat> {
    const pending = new Map<string, { event: AgentEvent; executionId: string; requests: PendingRequest[] }>();
    const waiting = this.heartbeat().herds.flatMap(herd => herd.capies).filter(c => this.waiting.has(c.capyId));
    await Promise.all(waiting.map(async report => {
      const capy = this.journal.capy(report.capyId);
      const adapter = capy && this.herds.get(capy.herd)?.adapter;
      const event = this.waiting.get(report.capyId);
      if (!capy?.sessionId || !adapter?.pending || !event || !report.execution) return;
      try {
        const requests = await adapter.pending(capy.sessionId, capy.sandbox);
        pending.set(capy.capyId, { event, executionId: report.execution.id, requests });
      } catch (error) {
        this.options.log(`${capy.capyId}: could not read pending requests: ${error}`);
      }
    }));
    // An event may have arrived while querying the adapter. Report current state,
    // and only attach a snapshot belonging to the same execution and wait event.
    const heartbeat = this.heartbeat();
    for (const capy of heartbeat.herds.flatMap(herd => herd.capies)) {
      const snapshot = pending.get(capy.capyId);
      if (snapshot &&
          snapshot.event === this.waiting.get(capy.capyId) && snapshot.executionId === capy.execution?.id) {
        capy.pending = snapshot.requests.filter(p => !this.journal.answeredRequest(snapshot.executionId, p.kind, p.id));
        if (capy.pending.length) {
          capy.status = 'waiting-for-human';
          capy.waitingFor = capy.pending.some(p => p.kind === 'permission') ? 'permission' : 'question';
        } else if (capy.status === 'busy') {
          this.waiting.delete(capy.capyId);
        }
      }
    }
    return heartbeat;
  }

  private boardSlots(name: string) {
    const { config } = this.herds.get(name)!;
    if (config.enabled === false) return 0;
    const active = this.journal.activeCapies().filter(c => c.herd === name);
    const working = active.filter(c => {
      const exec = this.journal.lastExecution(c.capyId);
      return !c.boardReady || exec?.state === 'suspended' || this.statusOf(c.capyId, exec) === 'busy';
    });
    // Capies waiting to continue their work go before new assignments.
    const queued = active.filter(c => this.queued.has(c.capyId) && !working.includes(c));
    return Math.max(0, Math.min(1000, config.maxCapies - active.length, config.maxConcurrency - working.length - queued.length));
  }

  /**
   * Whether an existing Capy may start its next execution now. Without a
   * free place it waits; the centrala repeats the desired state, so it starts
   * once another Capy of the herd stops working. Suspended work of other
   * Capies does not count: it waits for its place here as well.
   */
  private mayContinue(herd: string, capyId: string) {
    const working = this.journal.activeCapies().filter(c => {
      if (c.herd !== herd || c.capyId === capyId) return false;
      const exec = this.journal.lastExecution(c.capyId);
      return !c.boardReady || (exec?.state === 'running' && this.statusOf(c.capyId, exec) === 'busy');
    });
    if (working.length < this.herds.get(herd)!.config.maxConcurrency) {
      this.queued.delete(capyId);
      return true;
    }
    if (!this.queued.has(capyId)) {
      this.queued.add(capyId);
      this.options.log(`${capyId} waits for a free place in ${herd}`);
      this.options.onChange();
    }
    return false;
  }

  /** Answers a session request from the centrala; never throws. */
  async handleSession(request: SessionRequest): Promise<SessionResult> {
    const type = request.type === 'session.history' ? 'session.history.result' : 'session.reply.result';
    try {
      if (request.type === 'session.history') {
        const history = await this.history(request.capy);
        return { type: 'session.history.result', requestId: request.requestId, ok: true, history };
      }
      await this.reply(request);
      return { type: 'session.reply.result', requestId: request.requestId, ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { type, requestId: request.requestId, ok: false, error: message.slice(0, 2000) };
    }
  }

  private async history(capyId: string): Promise<SessionHistory> {
    const { capy, herd } = this.sessionOf(capyId);
    if (!herd.adapter.history) throw new Error('not supported by this adapter');
    const snapshot = await herd.adapter.history(capy.sessionId!, capy.sandbox);
    const exec = this.journal.lastExecution(capyId);
    return {
      capy: capy.capyId,
      taskId: capy.taskId,
      assignmentId: capy.assignmentId,
      executionId: exec?.state === 'running' ? exec.id : null,
      ...snapshot,
    };
  }

  private async reply(request: Extract<SessionRequest, { type: 'session.reply' }>) {
    const { reply, executionId } = request;
    if (reply.kind === 'permission' && reply.decision !== 'once' && reply.decision !== 'reject') {
      throw new Error('only "once" and "reject" are allowed');
    }
    // The digest distinguishes a retry from a conflicting answer without persisting form values.
    const payload = reply.kind === 'permission'
      ? [reply.decision, reply.message ?? '']
      : Object.entries(reply.answer).sort(([a], [b]) => a.localeCompare(b));
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const key = JSON.stringify([executionId, reply.kind, reply.id]);
    if (this.journal.execution(executionId)?.capy === request.capy) {
      const answered = this.journal.answeredRequest(executionId, reply.kind, reply.id);
      if (answered) {
        if (answered !== digest) throw new Error('the request has already been answered');
        return;
      }
    }
    const inFlight = this.repliesInFlight.get(key);
    if (inFlight) {
      if (inFlight.digest !== digest || this.journal.execution(executionId)?.capy !== request.capy) {
        throw new Error('the request is already being answered');
      }
      return inFlight.done;
    }
    const done = this.forwardReply(request, digest);
    this.repliesInFlight.set(key, { digest, done });
    try {
      await done;
    } finally {
      this.repliesInFlight.delete(key);
    }
  }

  private async forwardReply(request: Extract<SessionRequest, { type: 'session.reply' }>, digest: string) {
    const { reply } = request;
    const { capy, herd } = this.sessionOf(request.capy);
    if (capy.retired) throw new Error('the Capy is retired');
    const exec = this.journal.lastExecution(capy.capyId);
    if (exec?.state !== 'running' || exec.id !== request.executionId) {
      throw new Error('the execution is no longer running');
    }
    const { adapter } = herd;
    if (!adapter.pending || !adapter.replyPermission || !adapter.replyForm) {
      throw new Error('not supported by this adapter');
    }
    const pending = await adapter.pending(capy.sessionId!, capy.sandbox);
    if (!pending.some(p => p.kind === reply.kind && p.id === reply.id)) {
      throw new Error('the request is no longer pending');
    }
    const current = this.journal.lastExecution(capy.capyId);
    if (current?.state !== 'running' || current.id !== request.executionId || this.journal.capy(capy.capyId)?.retired) {
      throw new Error('the execution is no longer running');
    }
    if (reply.kind === 'permission') {
      await adapter.replyPermission(capy.sessionId!, capy.sandbox, reply.id, reply.decision, reply.message);
    } else {
      await adapter.replyForm(capy.sessionId!, capy.sandbox, reply.id, reply.answer);
    }
    this.journal.recordAnsweredRequest(request.executionId, reply.kind, reply.id, digest);
    this.options.onChange();
  }

  private sessionOf(capyId: string) {
    const capy = this.journal.capy(capyId); // retired Capies stay readable
    if (!capy) throw new Error('no such Capy');
    if (!capy.sessionId) throw new Error('no session yet');
    return { capy, herd: this.herds.get(capy.herd)! };
  }

  private statusOf(capy: string, exec: ExecutionRecord | undefined): CapyStatus {
    if (exec?.state === 'suspended') return 'busy';
    if (exec?.state !== 'running') return 'idle';
    return this.status.get(capy) ?? 'busy';
  }

  private async apply(desired: DesiredState) {
    const wanted = new Map<string, { herd: string; entry: DesiredCapy }>();
    const retired: Array<{ herd: string; entry: DesiredCapy }> = [];
    for (const herd of desired.herds) {
      if (!this.herds.has(herd.name)) continue;
      for (const entry of herd.capies) {
        // Only the board flow exists; anything else is not ours to create.
        if (entry.board !== true || !entry.capyId) {
          this.options.log(`ignoring desired entry for assignment ${entry.assignmentId}: not a board Capy`);
          continue;
        }
        if (entry.status === 'retired') retired.push({ herd: herd.name, entry });
        else wanted.set(`${herd.name}/${entry.assignmentId}`, { herd: herd.name, entry });
      }
    }

    // Only the centrala ends an assignment; repeating it changes nothing.
    for (const { herd, entry } of retired) {
      if (entry.capyId && this.journal.clearBoardRefusal(entry.capyId)) {
        this.options.onChange();
      }
      const capy = this.journal.capyOfAssignment(herd, entry.assignmentId);
      if (!capy || capy.retired || (entry.capyId && capy.capyId !== entry.capyId)) continue;
      this.stopGithub(capy.capyId);
      if (!await this.stopRunning(capy.capyId, 'assignment ended')) continue;
      this.journal.retireCapy(capy.capyId);
      this.status.delete(capy.capyId);
      this.waiting.delete(capy.capyId);
      this.refusals.delete(capy.capyId);
      this.queued.delete(capy.capyId);
      this.options.log(`${capy.name} retired (assignment ${entry.assignmentId})`);
      this.options.onChange();
    }

    // A Capy missing from the desired state is not retired: no execution is wanted.
    for (const capy of this.journal.activeCapies()) {
      if (wanted.has(`${capy.herd}/${capy.assignmentId}`) || retired.some(r => r.herd === capy.herd && r.entry.assignmentId === capy.assignmentId)) continue;
      await this.stopRunning(capy.capyId, 'no execution wanted');
    }

    // Reserve all new board assignments before starting any slow sandbox preparation.
    for (const { herd, entry } of wanted.values()) {
      if (!entry.capyId || this.journal.capy(entry.capyId) ||
          this.journal.hasBoardRefusal(entry.capyId)) continue;
      try {
        if (!entry.name || !entry.executionId || !entry.task) throw new Error('incomplete board assignment');
        this.requireRole(herd, entry.task);
        if (this.boardSlots(herd) === 0) throw new Error('no free herd slots');
        this.journal.addCapy({
          capyId: entry.capyId, name: entry.name, herd, taskId: entry.taskId,
          assignmentId: entry.assignmentId, sandbox: '', sessionId: null,
        });
        this.options.onChange();
      } catch (error) {
        this.refuseBoard(herd, entry, error);
      }
    }

    // Capies that already wait for a free place go first, in the order they came.
    const place = new Map([...this.queued].map((capyId, index) => [capyId, index]));
    const order = ({ entry }: { entry: DesiredCapy }) => place.get(entry.capyId!) ?? place.size;
    const entries = [...wanted.values()].sort((a, b) => order(a) - order(b));
    for (const capyId of place.keys()) {
      if (!entries.some(({ entry }) => entry.capyId === capyId && entry.executionId)) this.queued.delete(capyId);
    }
    for (const { herd, entry } of entries) {
      try {
        await this.applyEntry(herd, entry);
      } catch (error) {
        this.options.log(`assignment ${entry.assignmentId}: ${error}`);
        if (entry.capyId) {
          const capy = this.journal.capy(entry.capyId);
          if (!capy?.boardReady) {
            this.refuseBoard(herd, entry, error);
          } else if (entry.executionId && !this.journal.execution(entry.executionId)) {
            this.failPreparation(capy.capyId, entry.executionId, error);
          }
        }
      }
    }
  }

  private requireRole(herd: string, task: NonNullable<DesiredCapy['task']>) {
    const role = this.herds.get(herd)!.config.role;
    if (task.role !== role) throw new Error(`herd ${herd} has role ${role}, assignment requires ${task.role}`);
  }

  private refuseBoard(herd: string, entry: DesiredCapy, error: unknown) {
    this.journal.refuseBoard({
      capyId: entry.capyId!, name: entry.name ?? entry.capyId!,
      herd, taskId: entry.taskId, assignmentId: entry.assignmentId,
    }, String(error).slice(0, 2000));
    this.options.onChange();
  }

  private async applyEntry(herdName: string, entry: DesiredCapy) {
    const herd = this.herds.get(herdName)!;
    let capy = this.journal.capyOfAssignment(herdName, entry.assignmentId);
    if (this.journal.hasBoardRefusal(entry.capyId)) return;
    if (capy?.retired) return; // retired is terminal
    if (entry.capyId && capy && entry.capyId !== capy.capyId) throw new Error('Capy ID mismatch');
    if (entry.executionId && entry.task?.repo &&
        (entry.task.access === 'read' || ['reviewer', 'rev', 'arbiter'].includes(entry.task.role.toLowerCase())) && !entry.task.revision) {
      throw new Error('review execution requires a revision');
    }

    if (!capy) throw new Error('board Capy not reserved for this assignment');

    const current = this.journal.lastExecution(capy.capyId);

    if (!entry.executionId) {
      // The centrala ended the execution; keep the Capy idle for its assignment.
      if (current?.state === 'running' || current?.state === 'suspended') {
        await this.stopRunning(capy.capyId, 'execution withdrawn');
      }
      return;
    }

    if (current?.id === entry.executionId) {
      if (current.state === 'suspended') {
        try {
          if (!entry.task) throw new Error('incomplete board assignment');
          this.requireRole(herdName, entry.task);
        } catch (error) {
          this.failPreparation(capy.capyId, current.id, error);
          return;
        }
        if (!this.mayContinue(herdName, capy.capyId)) return;
        await this.run(herd, capy.capyId, capy.sandbox, capy.sessionId!, current.id, `${RESUME_PROMPT}\n\n${entry.task.prompt}`, entry.task.model, entry);
      }
      return; // running or already finished: never a second copy
    }

    if (this.journal.execution(entry.executionId)) return; // finished earlier

    if (current?.state === 'running' || current?.state === 'suspended') {
      if (!await this.stopRunning(capy.capyId, 'replaced by a newer execution')) return;
    }
    if (!entry.task) return;
    this.requireRole(herdName, entry.task);
    // The first execution has its place since the assignment was reserved.
    if (capy.boardReady && !this.mayContinue(herdName, capy.capyId)) return;
    const { task, executionId } = entry;
    const { capyId, sandbox: existing } = capy;
    const env = await this.cloneEnv(entry, capyId);
    const sandbox = await this.telemetry.step(executionId, capyId, 'sandbox.prepare',
      () => this.options.prepareSandbox(capyId, task.repo, task.revision, existing || undefined, task.dev, env, task.access),
      {
        input: { repo: task.repo, revision: task.revision, ...task.dev, ...(task.access ? { access: task.access } : {}) },
        output: directory => ({ directory }),
        attributes: { reused: !!existing },
      });
    if (!capy.sandbox) {
      this.journal.setSandbox(capy.capyId, sandbox);
      capy = this.journal.capy(capy.capyId)!;
    }
    if (!capy.sessionId) {
      const sessionId = await this.telemetry.step(executionId, capyId, 'session.create', () => herd.adapter.createSession(sandbox), {
        input: { directory: sandbox },
        output: session => ({ session }),
      });
      this.journal.setSession(capy.capyId, sessionId);
      this.sessionToCapy.set(JSON.stringify([herdName, sessionId]), capy.capyId);
      capy = this.journal.capy(capy.capyId)!;
    }
    await this.run(herd, capy.capyId, capy.sandbox, capy.sessionId!, entry.executionId, entry.task.prompt, entry.task.model, entry);
  }

  private failPreparation(capyId: string, executionId: string, error: unknown) {
    this.journal.startExecution(executionId, capyId);
    this.journal.endExecution(executionId, 'failed', String(error).slice(0, 2000));
    this.telemetry.endRun(executionId, 'failed', String(error));
    this.status.set(capyId, 'idle');
    this.options.onChange();
  }

  /** A one-off token for cloning or fetching before the session runs. */
  private async cloneEnv(entry: DesiredCapy, capyId: string) {
    const { github } = this.options;
    if (!github || !entry.executionId || !needsGithub(entry.task)) return undefined;
    const token = await this.requestToken({
      assignmentId: entry.assignmentId,
      executionId: entry.executionId,
      capyId: entry.capyId ?? capyId,
    });
    return github.env(token.token, entry.task?.access);
  }

  private readonly requestToken: RequestGithubToken = request =>
    this.telemetry.step(request.executionId, request.capyId ?? '', 'github.token', () => this.options.github!.requestToken(request), {
      input: request,
      // Everything but the token.
      output: ({ role, repo, expiresAt }) => ({ role, repo, expiresAt }),
    });

  /**
   * Gives the session its own GitHub environment before the prompt: a token
   * for GitHub assignments, otherwise none at all, so that gh and Git never
   * fall back to the runner account's own login.
   */
  private async startGithub(herd: Herd, capy: string, sandbox: string, sessionId: string, executionId: string, entry?: DesiredCapy) {
    const { github } = this.options;
    const { adapter } = herd;
    if (!github || !adapter.setEnvironment) return;
    const name = this.journal.capy(capy)!.name;
    const apply = (token: string | undefined) => {
      const env = github.env(token, entry?.task?.access);
      if (token && entry?.task?.dev) {
        // Session-scoped Git identity, including renewals. Never change host Git config.
        const bot = process.env.CAPY_GIT_COMMITTER_NAME || 'Capy Runner';
        const email = process.env.CAPY_GIT_EMAIL || 'capy@users.invalid';
        env.GIT_AUTHOR_NAME = `${name} (Capy)`;
        env.GIT_AUTHOR_EMAIL = email;
        env.GIT_COMMITTER_NAME = bot;
        env.GIT_COMMITTER_EMAIL = email;
      }
      return adapter.setEnvironment!(sessionId, sandbox, env);
    };
    if (!needsGithub(entry?.task)) {
      await apply(undefined);
      return;
    }
    const lease = new TokenLease({
      request: this.requestToken,
      tokenRequest: { assignmentId: entry!.assignmentId, executionId, capyId: capy },
      apply,
      log: this.options.log,
    });
    await lease.start();
    this.leases.set(capy, lease);
  }

  private stopGithub(capy: string) {
    const lease = this.leases.get(capy);
    if (!lease) return;
    this.leases.delete(capy);
    void lease.stop();
  }

  private async run(herd: Herd, capy: string, sandbox: string, sessionId: string, executionId: string, prompt: string, model?: string, entry?: DesiredCapy) {
    this.stopGithub(capy);
    const resumed = !!this.journal.execution(executionId);
    this.journal.startExecution(executionId, capy);
    const { tool, version } = herd.adapter.describe?.() ?? { tool: herd.config.tool, version: undefined };
    this.telemetry.startRun(executionId, capy, {
      tool,
      ...(version ? { tool_version: version } : {}),
      configured_model: model ?? herd.config.model,
      resumed,
    }, prompt);
    this.status.set(capy, 'busy');
    this.watches.set(capy, {
      executionId,
      limits: entry?.task?.limits,
      // Resumed work goes on from what it has used.
      usage: this.journal.execution(executionId)?.usage ?? { tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, workedMs: 0 },
      silentMs: 0,
    });
    this.waiting.delete(capy);
    this.refusals.delete(capy);
    this.options.log(`${capy} starts ${executionId}`);
    this.options.onChange();
    try {
      await this.startGithub(herd, capy, sandbox, sessionId, executionId, entry);
      await herd.adapter.prompt(sessionId, sandbox, prompt, model);
      this.journal.markBoardReady(capy);
      this.options.onChange();
    } catch (error) {
      this.stopGithub(capy);
      const message = error instanceof Error ? error.message : String(error);
      this.journal.endExecution(executionId, 'failed', message.slice(0, 2000));
      this.telemetry.endRun(executionId, 'failed', message);
      this.status.set(capy, 'idle');
      this.options.onChange();
      throw error;
    }
  }

  /** Interrupts a running execution and waits for the tool to confirm it. */
  private async stopRunning(capyId: string, reason: string): Promise<boolean> {
    const exec = this.journal.lastExecution(capyId);
    if (!exec || (exec.state !== 'running' && exec.state !== 'suspended')) return true;
    const capy = this.journal.capy(capyId)!;
    if (exec.state === 'running') {
      if (!capy.sessionId) return false;
      const herd = this.herds.get(capy.herd)!;
      let timer: NodeJS.Timeout | undefined;
      const controller = new AbortController();
      const confirmed = new Promise<void>(resolve => {
        this.waiters.set(capyId, event => {
          if (['interrupted', 'succeeded', 'failed'].includes(event.kind)) resolve();
        });
      });
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('interrupt confirmation timed out'));
          controller.abort();
        }, this.options.interruptTimeoutMs ?? 10_000);
      });
      try {
        const interrupt = herd.adapter.interrupt(capy.sessionId, capy.sandbox, controller.signal);
        await Promise.race([
          Promise.all([interrupt, confirmed]),
          timeout,
        ]);
      } catch (error) {
        this.options.log(`${capyId}: interrupt failed: ${error}`);
        return false;
      } finally {
        clearTimeout(timer);
        this.waiters.delete(capyId);
      }
    }
    if (this.journal.execution(exec.id)!.state === 'suspended') {
      this.journal.endExecution(exec.id, 'interrupted', reason);
      this.telemetry.endRun(exec.id, 'interrupted', reason);
    }
    this.stopGithub(capyId);
    this.status.set(capyId, 'idle');
    this.options.log(`${capyId} stopped ${exec.id}: ${reason}`);
    this.options.onChange();
    return true;
  }

  onEvent(event: AgentEvent, herd: string) {
    const capy = this.sessionToCapy.get(JSON.stringify([herd, event.sessionId]));
    if (!capy) return;
    const watch = this.watches.get(capy);
    if (watch) watch.silentMs = 0;
    if (event.kind === 'alive') return;
    if (event.kind === 'observation') return this.observe(capy, herd, event);
    if (this.journal.capy(capy)?.retired) return; // retired Capies are no longer tracked
    const exec = this.journal.lastExecution(capy);
    if (event.kind === 'waiting-for-human') this.waiting.set(capy, event);
    // A reply may resume just one of several parallel tool calls.
    else if (event.kind !== 'busy') this.waiting.delete(capy);
    if (event.kind === 'waiting-for-human' && event.refusalReason) this.refusals.set(capy, event.refusalReason);
    else this.refusals.delete(capy);
    switch (event.kind) {
      case 'started':
      case 'busy':
        this.status.set(capy, 'busy');
        break;
      case 'waiting-for-human':
      case 'waiting-for-quota':
      case 'waiting-for-retry':
        this.status.set(capy, event.kind);
        break;
      case 'succeeded':
      case 'interrupted':
      case 'failed':
        this.stopGithub(capy);
        if (exec?.state === 'running') {
          const stop = watch?.executionId === exec.id ? watch.stopping : undefined;
          // It may still have finished before the interrupt came.
          if (stop && event.kind !== 'succeeded') this.endStopped(capy, exec.id, stop);
          else {
            this.journal.endExecution(exec.id, event.kind, event.kind === 'failed' ? event.error : undefined);
            this.telemetry.endRun(exec.id, event.kind, event.kind === 'failed' ? event.error : undefined);
            this.options.log(`${capy} ${event.kind} ${exec.id}`);
          }
        }
        this.watches.delete(capy);
        this.status.set(capy, 'idle');
        break;
    }
    this.waiters.get(capy)?.(event);
    this.options.onChange();
  }

  private observe(capy: string, herd: string, event: Extract<AgentEvent, { kind: 'observation' }>) {
    let execution = this.journal.lastExecution(capy)?.id;
    if (event.origin !== event.sessionId) {
      const key = JSON.stringify([herd, event.origin]);
      const known = this.origins.get(key);
      if (known) execution = known;
      else if (execution) this.origins.set(key, execution);
    }
    if (!execution) return;
    this.telemetry.record(execution, capy, event.observation);
    this.count(capy, execution, event.observation);
  }

  /** Adds a model call to what its execution has used; subagents count as well. */
  private count(capy: string, executionId: string, { usage: tokens, costUsd }: { usage?: Usage; costUsd?: number }) {
    const watch = this.watches.get(capy);
    if (watch?.executionId !== executionId || (!tokens && !costUsd)) return;
    const { usage } = watch;
    if (tokens) for (const key of Object.keys(usage.tokens) as Array<keyof Usage>) usage.tokens[key] += tokens[key] ?? 0;
    if (costUsd) usage.costUsd = (usage.costUsd ?? 0) + costUsd;
    this.journal.saveUsage(executionId, usage);
    this.enforce(capy, watch);
  }

  /**
   * Measures the time of running work and ends what is over a limit.
   * Called every few seconds, so that a host that slept does not count it.
   */
  checkLimits(at = Date.now()) {
    const passed = at - (this.checkedAt ?? at);
    this.checkedAt = at;
    if (passed <= 0 || passed > SLEPT_MS) return;
    for (const [capy, watch] of this.watches) {
      const exec = this.journal.lastExecution(capy);
      // Waiting for a person, quota or the provider is nobody's fault.
      if (exec?.id !== watch.executionId || exec.state !== 'running' || this.statusOf(capy, exec) !== 'busy') {
        watch.silentMs = 0;
        continue;
      }
      watch.usage.workedMs += passed;
      watch.silentMs += passed;
      this.journal.saveUsage(watch.executionId, watch.usage);
      this.enforce(capy, watch);
    }
  }

  private enforce(capyId: string, watch: Watch) {
    const over = watch.limits && !watch.stopping && overLimit(watch.limits, watch.usage, watch.silentMs);
    if (!over) return;
    watch.stopping = over;
    this.options.log(`${capyId} is stopped (${over.reason}): ${over.error}`);
    void this.stopOver(capyId, watch.executionId, over);
  }

  private async stopOver(capyId: string, executionId: string, over: NonNullable<Watch['stopping']>) {
    const capy = this.journal.capy(capyId);
    const limit = this.options.interruptTimeoutMs ?? 10_000;
    if (capy?.sessionId) {
      const { adapter } = this.herds.get(capy.herd)!;
      await adapter.interrupt(capy.sessionId, capy.sandbox, AbortSignal.timeout(limit))
        .catch(error => this.options.log(`${capyId}: interrupt failed: ${error}`));
      // The event that confirms it ends the execution. A tool that hangs sends none.
      await new Promise(done => setTimeout(done, limit).unref());
    }
    const exec = this.journal.lastExecution(capyId);
    if (exec?.id !== executionId || exec.state !== 'running') return;
    this.stopGithub(capyId);
    this.endStopped(capyId, executionId, over);
    this.watches.delete(capyId);
    this.waiting.delete(capyId);
    this.status.set(capyId, 'idle');
    this.options.onChange();
  }

  private endStopped(capyId: string, executionId: string, { reason, error }: NonNullable<Watch['stopping']>) {
    this.journal.endExecution(executionId, 'failed', error, reason);
    this.telemetry.endRun(executionId, 'failed', error);
    this.options.log(`${capyId} failed ${executionId}: ${error}`);
  }
}

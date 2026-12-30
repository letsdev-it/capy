import type { Knex } from 'knex';
import { ForemanInbox } from '../application/foremanInbox';
import { Herds } from '../application/herds';
import { Decisions } from '../application/decisions';
import { Cleanups } from '../application/cleanups';
import { Reviews } from '../application/reviews';
import { Scheduler } from '../application/scheduler';
import { Sources } from '../application/sources';
import {
  acceptPlan,
  restartTask,
  type HostRegistration,
  type StepAction,
  stepsOf,
  workView,
  developmentV4,
} from '../domain';
import type {
  GitDevCheck,
  GitPullRequest,
  GitReader,
  GitReviewSnapshot,
} from '@letsdev-it/capy-core';
import { RunnerProtocol } from '../runner/protocol';
import type {
  DesiredCapy,
  ReportedCapy,
  ReportedExecutionState,
} from '../runner/types';
import { readBoard } from '../store/read';
import type { Commit } from '../telemetry/boardSpans';
import { memoryDatabase, publish } from '../testUtils';

/**
 * A whole Capy environment without models, a network or a real host: Core on
 * an in-memory database, one runner that keeps the limits of its herds, and a
 * Git provider with pull requests. Scenarios say what people, Capies and the
 * provider do, and look at who works on what. They do not call the domain, so
 * they describe the behaviour and not how it is implemented.
 */

export const BOT = 'reviewer[bot]';
const REPO = 'acme/repo';
const START = Date.parse('2026-12-23T10:00:00Z');

export const sha = (letter: string) => letter.repeat(40);

type HerdSetup = {
  name: string;
  role: 'developer' | 'reviewer' | 'arbiter';
  maxCapies?: number;
  maxConcurrency?: number;
};

type Review = {
  id: number;
  login: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED';
  sha: string;
  body: string;
  at: number;
};

type PullRequest = {
  number: number;
  sha: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  reviews: Review[];
  comments: { name: string; body: string; at: number }[];
  /** What CI says about the head. */
  checks: GitReviewSnapshot['checks'];
};

/** What the runner says at the end of an execution. */
type Ended = Pick<NonNullable<ReportedCapy['execution']>, 'usage' | 'stopped'>;

/** A Capy as the runner keeps it in its journal. */
type HostedCapy = {
  entry: DesiredCapy;
  herd: string;
  execution?: {
    id: string;
    state: ReportedExecutionState;
    prompt: string;
    revision?: string;
    error?: string;
    refusalReason?: string;
    summary?: string;
  } & Ended;
  waiting?: 'question' | 'permission';
  done: Set<string>;
};

export type Work = {
  task: string;
  role: string;
  capy: string;
  executionId: string;
  prompt: string;
  revision?: string;
  limits?: NonNullable<DesiredCapy['task']>['limits'];
};

export class World {
  inbox!: ForemanInbox;
  herds!: Herds;
  runner!: RunnerProtocol;
  reviews!: Reviews;
  sources!: Sources;
  decisions!: Decisions;
  cleanups!: Cleanups;
  /** What the centrala wrote at the provider. */
  readonly written: string[] = [];
  readonly prs = new Map<string, PullRequest>();
  /** The provider does not answer. */
  gitDown = false;
  /** What is on the branches people work on; none for a branch that is not there. */
  readonly heads = new Map([['main', sha('0')]]);
  /** The host does not report. */
  hostDown = false;
  readonly warnings: string[] = [];
  /** Every written command, as telemetry gets it. */
  readonly commits: Commit[] = [];
  private hosted = new Map<string, HostedCapy>();
  private numbers = 0;
  private reviewIds = 100;

  private constructor(readonly db: Knex, private readonly setup: HerdSetup[]) {}

  static async create(
    setup: HerdSetup[] = [
      { name: 'devs', role: 'developer' },
      { name: 'revs', role: 'reviewer' },
    ],
    // Most scenarios are about DEV and REV; `checks.test.ts` adds CI.
    workflow = developmentV4,
  ) {
    // Only the clock is fake; the database needs its timers.
    jest.useFakeTimers({
      now: START,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    const world = new World(await memoryDatabase(), setup);
    await publish(world.db, workflow);
    world.restart();
    await world.herds.register('host', world.registration());
    return world;
  }

  async close() {
    jest.useRealTimers();
    await this.db.destroy();
  }

  private registration(): HostRegistration {
    return {
      host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
      herds: this.setup.map(h => ({
        name: h.name,
        role: h.role,
        tool: 'opencode',
        model: 'm',
        tags: [],
        maxCapies: h.maxCapies ?? 4,
        maxConcurrency: h.maxConcurrency ?? 4,
      })),
    };
  }

  /** The centrala loses everything it kept in memory. */
  restart() {
    this.inbox = new ForemanInbox(this.db, {
      onCommit: commit => this.commits.push(commit),
    });
    this.herds = new Herds(this.db, this.inbox);
    this.runner = new RunnerProtocol({
      knex: this.db,
      inbox: this.inbox,
      herds: this.herds,
      scheduler: new Scheduler({
        knex: this.db,
        inbox: this.inbox,
        herds: this.herds,
      }),
    });
    const git = () => ({
      reader: this.reader(),
      apps: { reviewerBotLogin: async () => BOT },
      writer: {
        closePullRequest: async (_repo: string, number: number) => {
          if (this.gitDown) throw new Error('HTTP 503');
          this.written.push(`close #${number}`);
          [...this.prs.values()].find(p => p.number === number)!.state =
            'closed';
        },
        comment: async (_repo: string, number: number, text: string) => {
          this.written.push(`#${number}: ${text}`);
        },
      },
    });
    this.cleanups = new Cleanups({
      knex: this.db,
      inbox: this.inbox,
      git,
      warn: message => this.warnings.push(message),
    });
    this.decisions = new Decisions({ knex: this.db, inbox: this.inbox, git });
    this.sources = new Sources({ knex: this.db, inbox: this.inbox, git });
    this.reviews = new Reviews({
      knex: this.db,
      inbox: this.inbox,
      git,
      notify: async () => {},
      warn: message => this.warnings.push(message),
    });
  }

  advance(seconds: number) {
    jest.setSystemTime(Date.now() + seconds * 1000);
  }

  // ─── People ─────────────────────────────────────────────────────────────

  async plan(tasks: Record<string, string[]>, workflowId?: string) {
    const result = await this.inbox.submit(b =>
      acceptPlan(
        b,
        {
          goal: { id: 'goal', title: 'Goal', description: 'why' },
          tasks: Object.keys(tasks).map(id => ({
            id,
            title: `Title of ${id}`,
            description: `Description of ${id}`,
            repo: REPO,
            baseBranch: 'main',
            ...(workflowId ? { workflowId } : {}),
          })),
          dependencies: Object.entries(tasks).flatMap(([id, on]) =>
            on.map(prerequisite => ({
              dependent: { kind: 'task' as const, id },
              prerequisite: { kind: 'task' as const, id: prerequisite },
            })),
          ),
        },
        { repoProblems: () => [] },
        { kind: 'human', id: 'anna' },
      ),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.rejections));
  }

  humanRequests(task: string, body: string, login = 'alice') {
    this.review(task, login, 'CHANGES_REQUESTED', body);
  }

  humanApproves(task: string, login = 'alice') {
    this.review(task, login, 'APPROVED', 'fine');
  }

  settle(task: string, state: 'merged' | 'closed') {
    this.pr(task).state = state;
  }

  pr(task: string) {
    const pr = this.prs.get(task);
    if (!pr) throw new Error(`No pull request of ${task}`);
    return pr;
  }

  async restartTask(task: string) {
    const { version } = await this.task(task);
    const result = await this.inbox.submit(b =>
      restartTask(b, { taskId: task, version }, { kind: 'human', id: 'anna' }),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.rejections));
  }

  /** A person decides about the open step, as seen on the board now. */
  async decide(
    action: Exclude<StepAction, 'answer' | 'decide_tasks'>,
    task: string,
  ) {
    const { version } = await this.task(task);
    const { stepId } = (await this.open(task))!;
    return this.decisions.decide(
      action,
      { taskId: task, version, stepId },
      { kind: 'human', id: 'anna' },
    );
  }

  // ─── Capies ─────────────────────────────────────────────────────────────

  /** What the agents work on right now. */
  working(): Work[] {
    return [...this.hosted.values()]
      .filter(c => c.execution?.state === 'running')
      .map(c => ({
        task: c.entry.taskId,
        role: c.entry.task!.role,
        capy: c.entry.name,
        executionId: c.execution!.id,
        prompt: c.execution!.prompt,
        revision: c.execution!.revision,
        limits: c.entry.task?.limits,
      }));
  }

  /** The same, short: `role:task`, sorted. */
  now() {
    return this.working()
      .map(w => `${w.role}:${w.task}`)
      .sort();
  }

  work(task: string): Work {
    const found = this.working().filter(w => w.task === task);
    if (found.length !== 1) {
      throw new Error(`${found.length} Capies work on ${task}: ${this.now()}`);
    }
    return found[0];
  }

  private expectRole(task: string, role: string): Work {
    const work = this.work(task);
    if (work.role !== role) {
      throw new Error(`${work.role} works on ${task}, not ${role}`);
    }
    return work;
  }

  /** A Capy publishes a commit and, the first time, a pull request. */
  push(task: string, letter: string, state: 'open' | 'draft' = 'open') {
    const known = this.prs.get(task);
    if (known) Object.assign(known, { sha: sha(letter), state, checks: [] });
    else {
      this.prs.set(task, {
        number: ++this.numbers,
        sha: sha(letter),
        state,
        mergeable: 'mergeable',
        reviews: [],
        comments: [],
        checks: [],
      });
    }
  }

  /** The agent working on the task ends its turn. */
  end(
    task: string,
    state: Exclude<ReportedExecutionState, 'running'> = 'succeeded',
    detail: {
      error?: string;
      refusalReason?: string;
      summary?: string;
    } & Ended = {},
  ) {
    const { executionId } = this.work(task);
    const capy = [...this.hosted.values()].find(
      c => c.execution?.id === executionId,
    )!;
    Object.assign(capy.execution!, { state, ...detail });
    capy.done.add(executionId);
    capy.waiting = undefined;
  }

  /** The agent asks a human, or goes on after the answer. */
  wait(task: string, reason?: 'question' | 'permission') {
    const { capy: name } = this.work(task);
    [...this.hosted.values()].find(c => c.entry.name === name)!.waiting =
      reason;
  }

  /** DEV publishes a commit and finishes. */
  async develops(task: string, letter: string) {
    this.expectRole(task, 'developer');
    this.push(task, letter);
    this.end(task);
    await this.sync();
  }

  /** DEV finishes without a new commit and says why on the pull request. */
  async declines(task: string, reason?: string) {
    const { capy } = this.expectRole(task, 'developer');
    if (reason) {
      this.pr(task).comments.push({ name: capy, body: reason, at: Date.now() });
    }
    this.end(task);
    await this.sync();
  }

  /** REV publishes its review of the commit it was given and finishes. */
  async reviewsAs(
    task: string,
    verdict: 'APPROVED' | 'CHANGES_REQUESTED',
    body = 'as discussed',
  ) {
    const { capy, revision } = this.expectRole(task, 'reviewer');
    this.review(
      task,
      BOT,
      verdict,
      `${body}\n\nReviewed by ${capy} 🦫`,
      revision,
    );
    this.end(task);
    await this.sync();
  }

  private review(
    task: string,
    login: string,
    state: Review['state'],
    body: string,
    revision = this.pr(task).sha,
  ) {
    this.pr(task).reviews.push({
      id: ++this.reviewIds,
      login,
      state,
      sha: revision,
      body,
      at: Date.now(),
    });
  }

  // ─── Time passes ────────────────────────────────────────────────────────

  /** Reports and polls until nothing new happens. */
  async sync() {
    for (let i = 0; i < 4; i++) {
      this.advance(1);
      await this.beat();
      await this.poll();
    }
    await this.beat();
  }

  async poll() {
    await this.reviews.poll();
    await this.reviews.drain();
    await this.sources.drain();
  }

  /** One heartbeat with the answer, as the runner handles it. */
  async beat() {
    if (this.hostDown) return;
    const stops = await this.runner.handleReport('host', {
      herds: this.setup.map(({ name }) => ({
        name,
        boardSlots: this.slots(name),
        capies: this.of(name).map(c => this.report(c)),
      })),
    });
    this.apply(stops.herds);
    this.apply((await this.runner.desired('host')).herds);
  }

  /** The runner loses its journal. */
  forget() {
    this.hosted = new Map();
  }

  private of(herd: string) {
    return [...this.hosted.values()].filter(c => c.herd === herd);
  }

  private limits(herd: string) {
    const setup = this.setup.find(h => h.name === herd)!;
    return {
      maxCapies: setup.maxCapies ?? 4,
      maxConcurrency: setup.maxConcurrency ?? 4,
    };
  }

  private busy(herd: string) {
    return this.of(herd).filter(
      c => c.execution?.state === 'running' && !c.waiting,
    ).length;
  }

  private slots(herd: string) {
    const { maxCapies, maxConcurrency } = this.limits(herd);
    return Math.max(
      0,
      Math.min(
        maxCapies - this.of(herd).length,
        maxConcurrency - this.busy(herd),
      ),
    );
  }

  private report({ entry, execution, waiting }: HostedCapy): ReportedCapy {
    const active = waiting ? 'waiting-for-human' : 'busy';
    const status = execution?.state === 'running' ? active : 'idle';
    return {
      board: true,
      name: entry.name,
      capyId: entry.capyId,
      taskId: entry.taskId,
      assignmentId: entry.assignmentId,
      status,
      ...(waiting ? { waitingFor: waiting } : {}),
      execution: execution
        ? {
            id: execution.id,
            state: execution.state,
            ...(execution.error ? { error: execution.error } : {}),
            ...(execution.summary ? { summary: execution.summary } : {}),
            ...(execution.usage ? { usage: execution.usage } : {}),
            ...(execution.stopped ? { stopped: execution.stopped } : {}),
            ...(execution.refusalReason
              ? { refusalReason: execution.refusalReason }
              : {}),
          }
        : null,
    };
  }

  private apply(herds: { name: string; capies: DesiredCapy[] }[]) {
    for (const { name: herd, capies } of herds) {
      for (const entry of capies) {
        const known = this.hosted.get(entry.capyId);
        if (entry.status === 'retired') {
          this.hosted.delete(entry.capyId);
          continue;
        }
        if (!entry.executionId) {
          if (known?.execution?.state === 'running') {
            known.execution.state = 'interrupted';
            known.done.add(known.execution.id);
          }
          continue;
        }
        if (
          known?.execution?.id === entry.executionId ||
          known?.done.has(entry.executionId)
        )
          continue;
        const { maxCapies, maxConcurrency } = this.limits(herd);
        if (this.busy(herd) >= maxConcurrency) continue;
        if (!known && this.of(herd).length >= maxCapies) continue;
        const capy: HostedCapy = known ?? { entry, herd, done: new Set() };
        // One Capy never runs two executions at once.
        if (capy.execution?.state === 'running') {
          throw new Error(`${entry.name} already works on ${entry.taskId}`);
        }
        capy.entry = entry;
        capy.execution = {
          id: entry.executionId,
          state: 'running',
          prompt: entry.task!.prompt,
          revision: entry.task!.revision,
        };
        this.hosted.set(entry.capyId, capy);
      }
    }
  }

  // ─── What Core remembers ────────────────────────────────────────────────

  board() {
    return readBoard(this.db);
  }

  async task(id: string) {
    return (await this.board()).tasks.find(t => t.id === id)!;
  }

  /** What the board shows about the open step of a task. */
  async open(task: string) {
    const [board, hosts, herds] = await Promise.all([
      this.board(),
      this.herds.hosts(),
      this.herds.allHerds(),
    ]);
    return workView(board, hosts, herds, 120_000, new Date()).find(
      w => w.taskId === task,
    );
  }

  /** The steps of a task in order, as `definition iteration state`. */
  async steps(task: string) {
    return stepsOf(await this.board(), task).map(
      s => `${s.definition} ${s.iteration} ${s.state}`,
    );
  }

  /** The executions of a task in order, as `role:state`. */
  async runs(task: string) {
    const board = await this.board();
    return board.executions!.flatMap(e => {
      const a = board.assignments.find(x => x.id === e.assignmentId)!;
      return a.taskId === task ? [`${a.role}:${e.state}`] : [];
    });
  }

  /** Names of the Capies that ever had the role. */
  async capies(task: string, role: string) {
    const board = await this.board();
    return board.assignments
      .filter(a => a.taskId === task && a.role === role)
      .map(a => board.capies.find(c => c.assignmentId === a.id)!.name);
  }

  // ─── The Git provider ───────────────────────────────────────────────────

  private taskOf = (pr: GitPullRequest) =>
    [...this.prs.values()].find(p => p.number === pr.number)!;

  private answer() {
    if (this.gitDown) throw new Error('HTTP 503');
  }

  protected reader(): GitReader {
    return {
      head: async (_repo, branch) => {
        this.answer();
        return this.heads.get(branch);
      },
      check: async (_repo, { branch }): Promise<GitDevCheck> => {
        const checkedAt = new Date().toISOString();
        if (this.gitDown) {
          return { state: 'unavailable', checkedAt, error: 'HTTP 503' };
        }
        const pr = this.prs.get(branch.replace('capy/board-', ''));
        if (!pr) return { state: 'missing', checkedAt, branchState: 'missing' };
        const settled = pr.state === 'merged' || pr.state === 'closed';
        return {
          state: settled ? 'closed' : (pr.state as 'open' | 'draft'),
          checkedAt,
          pr: {
            number: pr.number,
            sha: pr.sha,
            url: `https://example.org/${pr.number}`,
            ...(settled ? { merged: pr.state === 'merged' } : {}),
          },
        };
      },
      reviewSnapshot: async (_repo, ref): Promise<GitReviewSnapshot> => {
        this.answer();
        const pr = this.taskOf(ref);
        if (pr.sha !== ref.sha) throw new Error('The head has changed');
        const latest = new Map<string, Review>();
        for (const r of pr.reviews)
          if (r.sha === pr.sha) latest.set(r.login, r);
        const human = [...latest.values()].filter(r => r.login !== BOT);
        const requests = human.filter(r => r.state === 'CHANGES_REQUESTED');
        const approved = human.some(r => r.state === 'APPROVED');
        const decided = approved ? 'approved' : 'pending';
        return {
          decision: requests.length ? 'changes_requested' : decided,
          reviewers: [...latest.values()].map(r => ({
            name: r.login,
            state: r.state,
          })),
          checks: pr.checks,
          requests: requests.map(r => ({
            id: String(r.id),
            author: r.login,
            feedback: r.body,
          })),
          mergeable: pr.mergeable,
        };
      },
      approvedReview: async (_repo, ref, login, name, since) => {
        this.answer();
        return this.signed(ref, login, name, since, 'APPROVED')?.id;
      },
      reviewerRequest: async (_repo, ref, login, name, since) => {
        this.answer();
        const found = this.signed(ref, login, name, since, 'CHANGES_REQUESTED');
        return found && { id: String(found.id), feedback: found.body };
      },
      developerResponse: async (_repo, ref, since, until, name) => {
        this.answer();
        return this.taskOf(ref)
          .comments.filter(
            c =>
              c.name === name &&
              c.at >= since.getTime() &&
              (!until || c.at <= until.getTime()),
          )
          .at(-1)?.body;
      },
    };
  }

  /** The latest review of the App, if it has this verdict on this commit. */
  private signed(
    ref: GitPullRequest,
    login: string,
    name: string,
    since: Date,
    state: Review['state'],
  ) {
    const last = this.taskOf(ref)
      .reviews.filter(r => r.login === login)
      .at(-1);
    return last?.state === state &&
      last.sha === ref.sha &&
      last.at >= since.getTime() &&
      last.body.endsWith(`Reviewed by ${name} 🦫`)
      ? last
      : undefined;
  }
}

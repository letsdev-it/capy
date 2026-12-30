import { proposalMisfits } from './board/proposal';
import { proposalAt } from './workflow/propose';
import type { Proposal } from './workflow/proposalForm';
import {
  Board,
  CAPY_STATUSES,
  CapyStatus,
  dependenciesSatisfied,
  TASK_STATUSES,
  TaskStatus,
} from './board';
import {
  assignableRole,
  herdProfile,
  Herd,
  Host,
  isHostOnline,
  runnerEnabled,
} from './herds';
import {
  attemptsOf,
  capyOf,
  definitionOf,
  isOpenStep,
  lacksSource,
  type Question,
  runOfStep,
  type StepAction,
  stepActions,
  type StepCause,
  type StepOrder,
  type StepProblem,
  type WorkflowStep,
} from './workflow';

/**
 * Read models of the Capy API: hosts and herds, the Capies and the
 * overview, built from what the store reads. Pure; dates are ISO strings,
 * as they go over HTTP.
 */

/** How long a retired Capy stays in the list of Capies. */
export const RECENTLY_RETIRED_MS = 24 * 60 * 60 * 1000;

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export type HostView = {
  enabled: boolean;
  name: string;
  online: boolean;
  lastHeartbeatAt: string | null;
  registeredAt: string;
  registration: {
    type: 'workstation' | 'server';
    os: string;
    gui: boolean;
    capabilities: string[];
    tags?: string[];
    description?: string;
  };
};

export type HerdView = {
  enabled: boolean;
  runnerEnabled: boolean;
  name: string;
  host: string;
  tool: string;
  model: string | null;
  capabilities: string[];
  tags: string[];
  ownTags: string[];
  inheritedTags: string[];
  role: string;
  maxCapies: number;
  maxConcurrency: number;
  withdrawnAt: string | null;
  /** Board Capies of the herd that are not retired. */
  activeCapies: number;
  /** Of those, the ones that are busy. */
  busyCapies: number;
};

export type HerdsView = { hosts: HostView[]; herds: HerdView[] };

export function herdsView(
  hosts: readonly Host[],
  herds: readonly Herd[],
  board: Pick<Board, 'capies'>,
  heartbeatTimeoutMs: number,
  now: Date,
): HerdsView {
  const live = board.capies.filter(c => c.status !== 'retired');
  return {
    hosts: hosts.map(h => ({
      name: h.name,
      enabled: h.enabled,
      online: isHostOnline(h, heartbeatTimeoutMs, now),
      lastHeartbeatAt: iso(h.lastHeartbeatAt),
      registeredAt: h.registeredAt.toISOString(),
      registration: {
        type: h.registration.host.type,
        os: h.registration.host.os,
        gui: h.registration.host.gui,
        capabilities: h.registration.host.capabilities,
        ...(h.registration.host.tags ? { tags: h.registration.host.tags } : {}),
        ...(h.registration.host.description
          ? { description: h.registration.host.description }
          : {}),
      },
    })),
    herds: herds.map(h => {
      const host = hosts.find(item => item.name === h.host);
      const own = live.filter(c => c.herd === h.name);
      return {
        name: h.name,
        enabled: h.enabled,
        runnerEnabled: !!host && runnerEnabled(host, h),
        host: h.host,
        tool: h.tool,
        model: h.model,
        ...herdProfile(h, host),
        role: h.role,
        maxCapies: h.maxCapies,
        maxConcurrency: h.maxConcurrency,
        withdrawnAt: iso(h.withdrawnAt),
        activeCapies: own.length,
        busyCapies: own.filter(c => c.status === 'busy').length,
      };
    }),
  };
}

export type CapyView = {
  capyId: string;
  name: string;
  status: CapyStatus;
  waitingFor: string | null;
  host: string;
  herd: string;
  role: string | null;
  taskId: string | null;
  taskTitle: string | null;
  goalId: string | null;
  statusChangedAt: string;
  assignmentStartedAt: string | null;
  assignmentEndedAt: string | null;
  retiredAt: string | null;
};

/**
 * Capies of the board whose assignment is active, plus those retired within
 * `RECENTLY_RETIRED_MS`. Active ones first, newest change first.
 */
export function capiesView(
  board: Pick<Board, 'capies' | 'assignments' | 'tasks'>,
  now: Date,
): CapyView[] {
  const assignments = new Map(board.assignments.map(a => [a.id, a]));
  const tasks = new Map(board.tasks.map(t => [t.id, t]));
  return board.capies
    .filter(
      c =>
        !c.retiredAt ||
        now.getTime() - c.retiredAt.getTime() <= RECENTLY_RETIRED_MS,
    )
    .sort(
      (a, b) =>
        Number(!!a.retiredAt) - Number(!!b.retiredAt) ||
        b.statusChangedAt.getTime() - a.statusChangedAt.getTime(),
    )
    .map(c => {
      const assignment = assignments.get(c.assignmentId);
      const task = assignment && tasks.get(assignment.taskId);
      return {
        capyId: c.capyId,
        name: c.name,
        status: c.status,
        waitingFor: c.waitingFor,
        host: c.host,
        herd: c.herd,
        role: assignment?.role ?? null,
        taskId: assignment?.taskId ?? null,
        taskTitle: task?.title ?? null,
        goalId: task?.goalId ?? null,
        statusChangedAt: c.statusChangedAt.toISOString(),
        assignmentStartedAt: iso(assignment?.startedAt ?? null),
        assignmentEndedAt: iso(assignment?.endedAt ?? null),
        retiredAt: iso(c.retiredAt),
      };
    });
}

export type OverviewView = {
  hosts: { online: number; total: number };
  herds: { active: number; withdrawn: number };
  capies: Record<CapyStatus, number>;
  tasks: Record<TaskStatus, number>;
};

export function overviewView(
  hosts: readonly Host[],
  herds: readonly Herd[],
  board: Pick<Board, 'capies' | 'assignments' | 'tasks'>,
  heartbeatTimeoutMs: number,
  now: Date,
): OverviewView {
  const capies = Object.fromEntries(CAPY_STATUSES.map(s => [s, 0])) as Record<
    CapyStatus,
    number
  >;
  for (const c of capiesView(board, now)) capies[c.status]++;
  const tasks = Object.fromEntries(TASK_STATUSES.map(s => [s, 0])) as Record<
    TaskStatus,
    number
  >;
  for (const t of board.tasks) tasks[t.status]++;
  return {
    hosts: {
      online: hosts.filter(h => isHostOnline(h, heartbeatTimeoutMs, now))
        .length,
      total: hosts.length,
    },
    herds: {
      active: herds.filter(h => !h.withdrawnAt).length,
      withdrawn: herds.filter(h => h.withdrawnAt).length,
    },
    capies,
    tasks,
  };
}

/** What an open step waits for, so that a person sees whether to act. */
export type Waiting =
  | {
      kind:
        | 'no_herd'
        | 'herds_disabled'
        | 'hosts_offline'
        | 'free_place'
        | 'lost_capy'
        /** Handed over; the runner has not confirmed that it works. */
        | 'starting'
        /** The Capy asked a person. */
        | 'answer'
        | 'quota'
        | 'retry'
        /** A task it depends on was started again. */
        | 'dependency'
        /** The Capy finished; its result is not confirmed yet. */
        | 'result'
        | 'decision';
    }
  | { kind: 'herd_place'; herd: string }
  | { kind: 'host_offline'; host: string }
  /** Nobody knows yet which commit there is to read. */
  | { kind: 'repository'; problem: string | null };

export type TaskWork = {
  taskId: string;
  stepId: string;
  step: string;
  /** What the step is about, whatever the workflow calls it. */
  order: StepOrder;
  title: string;
  iteration: number;
  /** The number of the last attempt; 0 before the first one. */
  attempt: number;
  /** Null when a person does it. */
  role: string | null;
  /** What a person is asked right now. */
  question: Question | null;
  capy: string | null;
  readyAt: string;
  startedAt: string | null;
  waiting: Waiting | null;
  problem: StepProblem | null;
  problemDetail: string | null;
  causes: Pick<StepCause, 'source' | 'author' | 'content'>[];
  actions: StepAction[];
  /** Tasks a person has to decide about, and what is wrong with them. */
  proposal?: { value: Proposal; problems: string[] };
};

/** Why nobody has the step yet. The first thing in the way is named. */
function missingResource(
  role: string,
  hosts: readonly Host[],
  herds: readonly Herd[],
  heartbeatTimeoutMs: number,
  now: Date,
): Waiting {
  const able = herds.filter(h => assignableRole(h) === role);
  if (!able.length) return { kind: 'no_herd' };
  const hostOf = (herd: Herd) => hosts.find(h => h.name === herd.host);
  const enabled = able.filter(h => {
    const host = hostOf(h);
    return h.enabled && host?.enabled && runnerEnabled(host, h);
  });
  if (!enabled.length) return { kind: 'herds_disabled' };
  const online = enabled.some(h =>
    isHostOnline(hostOf(h)!, heartbeatTimeoutMs, now),
  );
  return { kind: online ? 'free_place' : 'hosts_offline' };
}

function waitingOf(
  board: Board,
  step: WorkflowStep,
  resource: () => Waiting,
): Waiting | null {
  if (step.state === 'waiting_for_human') return { kind: 'decision' };
  if (step.state === 'settling') return { kind: 'result' };
  if (step.action) return step.action.nextAt ? { kind: 'retry' } : null;
  const capy = capyOf(board, step.assignmentId);
  const task = board.tasks.find(t => t.id === step.taskId);
  if (step.state === 'ready' && task && !dependenciesSatisfied(board, task))
    return { kind: 'dependency' };
  if (step.state === 'ready' && lacksSource(board, step))
    return {
      kind: 'repository',
      problem: runOfStep(board, step).source?.problem ?? null,
    };
  if (!capy) return resource();
  if (capy.status === 'offline')
    return { kind: 'host_offline', host: capy.host };
  if (capy.status === 'error') return { kind: 'lost_capy' };
  if (step.state === 'ready') return { kind: 'herd_place', herd: capy.herd };
  if (attemptsOf(board, step.id).at(-1)?.state === 'pending')
    return { kind: 'starting' };
  switch (capy.status) {
    case 'waiting_for_human':
      return { kind: 'answer' };
    case 'waiting_for_quota':
      return { kind: 'quota' };
    case 'waiting_for_retry':
      return { kind: 'retry' };
    default:
      return null;
  }
}

/** The open steps: who has to do what, and why it is not moving. */
export function workView(
  board: Board,
  hosts: readonly Host[],
  herds: readonly Herd[],
  heartbeatTimeoutMs: number,
  now: Date,
): TaskWork[] {
  const tasks = new Map(board.tasks.map(t => [t.id, t]));
  return (board.steps ?? []).filter(isOpenStep).flatMap(step => {
    const task = tasks.get(step.taskId);
    if (!task) return [];
    const definition = definitionOf(board, step);
    const { order, title, requires } = definition;
    const actions = stepActions(board, task);
    const question = actions.includes('answer')
      ? definition.question!(step)
      : null;
    const proposal = actions.includes('decide_tasks')
      ? proposalAt(board, task, step)
      : undefined;
    const role = requires.capy?.role ?? null;
    return [
      {
        taskId: task.id,
        stepId: step.id,
        step: step.definition,
        order,
        title,
        iteration: step.iteration,
        attempt: step.action?.tries.length ?? attemptsOf(board, step.id).length,
        role,
        capy: capyOf(board, step.assignmentId)?.name ?? null,
        readyAt: step.readyAt.toISOString(),
        startedAt: iso(step.startedAt),
        question,
        waiting: waitingOf(board, step, () =>
          missingResource(role!, hosts, herds, heartbeatTimeoutMs, now),
        ),
        problem: step.problem,
        problemDetail: step.problemDetail,
        causes: (board.causes ?? [])
          .filter(c => c.stepId === step.id && !c.withdrawnAt)
          .map(({ source, author, content }) => ({ source, author, content })),
        actions,
        ...(proposal
          ? {
              proposal: {
                value: proposal,
                problems: proposalMisfits(board, proposal, task.id),
              },
            }
          : {}),
      },
    ];
  });
}

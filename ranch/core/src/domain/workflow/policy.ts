import type { Outcome, ReviewSnapshot } from '../board/types';
import {
  type FixOutput,
  isDraft,
  NO_EXPLANATION,
  type ReviewOutput,
} from './blocks/capy/codeSteps';
import { checksOf, showChecks } from './blocks/capy/checks';
import { blocksOf } from './blocks/capy/rules';
import { changesRepository, missingIn } from './blocks/registry';
import type { WorkflowDefinition } from './definition';
import { workerOf } from './variables';
import { flowPolicy } from './flow';
import { waysOf } from './route';
import { causeKey, isOpenStep } from './state';
import { endsOf, stepDefinitions } from './stepDefinitions';
import type {
  Decision,
  ObservedPullRequest,
  StepCause,
  StepDefinition,
  TaskState,
  WorkflowFacts,
  WorkflowPolicy,
  WorkflowStep,
} from './types';

/**
 * Runs a workflow given as data. The definition says where each result
 * leads; this file says what the results are. Everything that is about pull
 * requests, commits, reviews and conflicts is decided here and
 * nowhere else.
 */

// ─── Recording facts ───────────────────────────────────────────────────────

const scopeOf = (pr: { number: number }) => `pr:${pr.number}`;

/** A cause may change as long as no order contains it. */
const isUndelivered = (cause: StepCause, steps: WorkflowStep[]) =>
  !cause.stepId ||
  steps.some(s => s.id === cause.stepId && s.state === 'ready' && !s.sealedAt);

function recordReview(
  before: ReviewSnapshot | undefined,
  read: ReviewSnapshot | undefined,
): ReviewSnapshot | undefined {
  if (!read) return before;
  // The last known answers about this commit stay visible while the provider
  // computes new ones. Decisions use only what was just read.
  const mergeable =
    !read.mergeable || read.mergeable === 'unknown'
      ? before?.mergeable ?? read.mergeable
      : read.mergeable;
  return {
    ...read,
    decision:
      read.decision === 'unknown'
        ? before?.decision ?? 'unknown'
        : read.decision,
    ...(mergeable ? { mergeable } : {}),
  };
}

function record(
  { task, runId, steps, causes }: TaskState,
  { pullRequest: o }: WorkflowFacts,
): ReturnType<WorkflowPolicy['record']> {
  if (o?.kind !== 'confirmed') return { task: {}, causes: [] };
  const patch: Partial<TaskState['task']> = {};
  const at = o.at.toISOString();
  const same = task.pr?.number === o.pr.number && task.pr.sha === o.pr.sha;
  if (!same || task.pr?.state !== o.pr.state || task.pr?.url !== o.pr.url) {
    patch.pr = { ...o.pr, observedAt: at };
  }
  if (!same && task.refusalReason) patch.refusalReason = undefined;

  const { revision: _of, observedAt: _at, ...stored } = task.review ?? {};
  const before = same && task.review ? (stored as ReviewSnapshot) : undefined;
  const after = recordReview(before, o.review);
  if (JSON.stringify(after) !== JSON.stringify(before) || !same) {
    patch.review = after && {
      ...after,
      revision: o.pr.sha,
      observedAt: at,
    };
  }

  const scope = scopeOf(o.pr);
  const changed: StepCause[] = [];
  if (o.review) {
    const known = new Map(causes.map(c => [causeKey(c), c]));
    for (const request of o.review.requests) {
      const cause: StepCause = {
        taskId: task.id,
        runId,
        source: 'human',
        scope,
        externalId: request.id,
        stepId: null,
        author: request.author,
        content: request.feedback,
        revision: o.pr.sha,
        observedAt: o.at,
        withdrawnAt: null,
      };
      const earlier = known.get(causeKey(cause));
      if (!earlier) changed.push(cause);
      else if (
        // More was written before anybody got it.
        earlier.content !== cause.content &&
        !earlier.withdrawnAt &&
        isUndelivered(earlier, steps)
      ) {
        changed.push({ ...earlier, content: cause.content });
      }
    }
    // A request is taken back by dismissing it or by approving afterwards.
    const approvedBy = new Set(
      o.review.reviewers
        .filter(r => r.state.toUpperCase() === 'APPROVED')
        .map(r => r.name),
    );
    const requested = new Set(o.review.requests.map(r => r.id));
    for (const cause of causes) {
      if (cause.withdrawnAt || !isUndelivered(cause, steps)) continue;
      const takenBack =
        cause.source === 'human' &&
        !requested.has(cause.externalId) &&
        (cause.revision === o.pr.sha ||
          (!!cause.author && approvedBy.has(cause.author)));
      const resolved =
        cause.source === 'conflict' && o.review.mergeable === 'mergeable';
      if (takenBack || resolved) {
        changed.push({ ...cause, withdrawnAt: o.at });
      }
    }
  }
  return { task: patch, causes: changed };
}

// ─── What is next ──────────────────────────────────────────────────────────

const none: Decision = { kind: 'none' };

const isVerdict = (output: WorkflowStep['output']) =>
  !!output && 'verdict' in output;

/** What DEV did last: a change or a refusal to make one. */
const lastDevelopment = (steps: WorkflowStep[]) =>
  steps
    .filter(s => s.state === 'completed' && !!s.output && 'result' in s.output)
    .at(-1);

/** The verdict of REV about exactly this commit. */
export function verdictOn(
  steps: WorkflowStep[],
  sha: string,
): ReviewOutput | undefined {
  return steps
    .filter(s => s.state === 'completed' && isVerdict(s.output))
    .map(s => s.output as ReviewOutput)
    .filter(output => output.revision === sha && output.verdict !== 'none')
    .at(-1);
}

/** The ways of a definition that the rules below follow. */
type Routes = {
  start: string;
  definitions: Record<string, StepDefinition>;
  /** How the task ends in the blocks where it does. */
  ends: Record<string, 'done' | 'failed' | 'canceled'>;
  /** What interrupts the run at any step, the most important first. */
  triggers: {
    id: string;
    to: string;
    applies(facts: WorkflowFacts): boolean;
  }[];
  /** Where people, conflicts and CI send a change; undefined when nowhere. */
  causes: Record<'human' | 'conflict' | 'checks', string | undefined>;
  /** The block a step led to, through limits and conditions if there are any. */
  after(state: TaskState, step: WorkflowStep): string | undefined;
  /** The review of a commit DEV made and of one that came otherwise. */
  changed: string | undefined;
  updated: string | undefined;
};

/** The commit a step was about; undefined when there was none yet. */
const subjectOf = (step: WorkflowStep) =>
  (step.output?.revision ?? step.input.revision) as string | undefined;

function reconcile(
  routes: Routes,
  state: TaskState,
  facts: WorkflowFacts,
): Decision {
  const { task, runId, steps, causes, executions } = state;
  const o = facts.pullRequest;
  const step = steps.find(isOpenStep);
  const definition = step && routes.definitions[step.definition];
  const order = definition?.order;
  /** DEV and REV follow the pull request; other steps are only about it. */
  const inCode = ['implement', 'fix', 'review'].includes(order ?? '');

  const finish = (to: string): Decision => {
    const status = routes.ends[to];
    let outcome: Outcome | null = null;
    if (status === 'done' && task.pr?.state === 'merged') outcome = 'changed';
    else if (status === 'done' && !task.pr) outcome = 'no_change';
    return { kind: 'finish', status, outcome };
  };
  /** Goes on to a block for no other reason than the way to it. */
  const goTo = (
    to: string | undefined,
    input: Record<string, unknown>,
  ): Decision => {
    if (to && routes.ends[to]) return finish(to);
    if (!to || !routes.definitions[to]) return none;
    const { order: next } = routes.definitions[to];
    return {
      kind: 'open',
      definition: to,
      input: next === 'implement' ? {} : input,
      causes: [],
    };
  };
  const last = steps.at(-1);

  // Once a trigger led on, only the ways count: the pull request is over.
  if (steps.some(s => s.input.trigger)) {
    return step || last?.state !== 'completed'
      ? none
      : goTo(routes.after(state, last), {
          pullRequest: last.input.pullRequest,
          revision: last.input.revision,
        });
  }
  // Triggers are the only thing that interrupts work.
  const trigger = routes.triggers.find(t => t.applies(facts));
  if (trigger && o?.kind === 'confirmed') {
    if (routes.ends[trigger.to]) return finish(trigger.to);
    if (step) {
      return {
        kind: 'cancel_step',
        stepId: step.id,
        reason: `the pull request was ${o.pr.state}`,
      };
    }
    return goTo(trigger.to, {
      pullRequest: o.pr.number,
      revision: o.pr.sha,
      trigger: trigger.id,
    });
  }

  // A question may be taken back; what a Capy or an operator has may not.
  if (step && step.state !== 'ready' && !definition?.retractable) return none;
  if (!steps.length) {
    // Tasks finished before the workflow steps have none and stay as they are.
    return state.dependenciesMet && ['planned', 'ready'].includes(task.status)
      ? { kind: 'open', definition: routes.start, input: {}, causes: [] }
      : none;
  }
  // There is no change yet that anything could happen to.
  if (!step && last?.state === 'completed' && !subjectOf(last))
    return goTo(routes.after(state, last), {});
  if (step && !inCode && !step.input.revision) return none;
  if (order === 'implement' || o?.kind !== 'confirmed') return none;

  const { sha } = o.pr;
  const input = { pullRequest: o.pr.number, revision: sha };
  const moved = step && step.input.revision !== sha;
  // A repeated attempt keeps its causes; only a review follows the commit.
  if (step?.sealedAt && !definition?.retractable) {
    return moved && order === 'review'
      ? { kind: 'update', stepId: step.id, input, causes: [] }
      : none;
  }

  const verdict = verdictOn(steps, sha);
  const conflicting = o.review?.mergeable === 'conflicting';
  // Checks that fail later, e.g. after they were run again. A step that waits
  // for them or has seen them fail speaks for itself.
  const checks = checksOf(o.review);
  const failing =
    checks.state === 'failed' &&
    !steps.some(
      s =>
        routes.definitions[s.definition].order === 'checks' &&
        s.input.revision === sha &&
        (isOpenStep(s) ||
          (s.state === 'completed' && s.output?.exit === 'failed')),
    );
  const cause = (
    source: StepCause['source'],
    externalId: string,
    author: string | null,
    content: string,
  ): StepCause => ({
    taskId: task.id,
    runId,
    source,
    scope: scopeOf(o.pr),
    externalId,
    stepId: null,
    author,
    content,
    revision: sha,
    observedAt: o.at,
    withdrawnAt: null,
  });
  // REV's request and a conflict are stored once a step takes them. One that
  // was withdrawn before anybody got it may come back.
  const reviewed = steps
    .filter(s => isVerdict(s.output) && s.output?.revision === sha)
    .at(-1);
  /** What an arbiter or a person last decided about this commit. */
  const decided = steps
    .filter(
      s =>
        s.state === 'completed' &&
        !!s.output &&
        'exit' in s.output &&
        s.input.revision === sha,
    )
    .at(-1);
  const said =
    decided && routes.definitions[decided.definition].said?.(decided.output!);
  /** The step it led to; undefined when it led to people or an end. */
  const ledTo = (from: WorkflowStep | undefined) => {
    const to = from && routes.after(state, from);
    return to && routes.definitions[to] ? to : undefined;
  };
  const targets: Record<StepCause['source'], string | undefined> = {
    ...routes.causes,
    reviewer: ledTo(reviewed),
    arbiter: undefined,
    block: undefined,
    ...(said ? { [said.source]: ledTo(decided) } : {}),
  };
  const isNew = (c: StepCause) =>
    !causes.some(k => !k.withdrawnAt && causeKey(k) === causeKey(c));
  const fresh = [
    // What REV or an arbiter said about an earlier commit ended with it.
    ...causes.filter(
      c =>
        !c.stepId &&
        !c.withdrawnAt &&
        (['human', 'conflict'].includes(c.source) || c.revision === sha),
    ),
    ...[
      ...(verdict?.verdict === 'changes_requested' && verdict.reviewId
        ? [cause('reviewer', verdict.reviewId, 'REV', verdict.feedback ?? '')]
        : []),
      ...(decided && said
        ? [cause(said.source, decided.id, said.author, said.content)]
        : []),
      ...(conflicting ? [cause('conflict', sha, null, '')] : []),
      ...(failing
        ? [cause('checks', sha, 'CI', showChecks(checks.failed))]
        : []),
    ].filter(isNew),
  ].filter(c => targets[c.source]);
  // Causes that lead elsewhere wait for the end of the step they do not fit.
  const isFix = (c: StepCause) =>
    routes.definitions[targets[c.source]!].order === 'fix';
  // What people ask for goes before a dispute between Capies.
  const first = fresh.find(isFix) ?? fresh[0];
  const target =
    order === 'fix' ? step!.definition : first && targets[first.source];
  const taken = fresh.filter(c => targets[c.source] === target);
  // What led to a question or an action goes on with what came of it.
  const carried =
    said?.source === 'block' && !!target && target === targets.block
      ? causes.filter(c => c.stepId === decided!.id && !c.withdrawnAt)
      : [];

  if (step && !inCode) {
    if (!moved && !fresh.some(isFix)) return none;
    return {
      kind: 'cancel_step',
      stepId: step.id,
      reason: moved ? 'the commit has changed' : 'people decided first',
    };
  }

  if (step && order === 'fix') {
    const kept = causes.some(c => c.stepId === step.id && !c.withdrawnAt);
    if (!kept && !taken.length) {
      return {
        kind: 'cancel_step',
        stepId: step.id,
        reason: 'nothing left to fix',
      };
    }
    return moved || taken.length
      ? { kind: 'update', stepId: step.id, input, causes: taken }
      : none;
  }
  if (fresh.length) {
    return step
      ? {
          kind: 'cancel_step',
          stepId: step.id,
          reason: 'the change goes back to DEV first',
        }
      : {
          kind: 'open',
          definition: target!,
          input: routes.definitions[target!].order === 'implement' ? {} : input,
          causes: [...carried, ...taken],
        };
  }
  if (isDraft(o)) {
    return step
      ? {
          kind: 'cancel_step',
          stepId: step.id,
          reason: 'the pull request became a draft',
        }
      : { kind: 'await_human', reason: 'pr_review' };
  }

  const development = lastDevelopment(steps);
  const answer = development?.output as FixOutput | undefined;
  const current = answer?.revision === sha ? answer : undefined;
  const declined = current?.result === 'declined' ? current : undefined;
  const reviewStep =
    Object.values(routes.definitions).some(d => d.order === 'review') &&
    (current?.result === 'changed' ? routes.changed : routes.updated);
  // Where the last thing that happened to this commit led; one nobody here
  // made has its own way.
  const about = steps
    .filter(
      s =>
        s.state === 'completed' &&
        !!s.output &&
        !s.output.outdated &&
        s.output.verdict !== 'none' &&
        subjectOf(s) === sha,
    )
    .at(-1);
  const to = about ? routes.after(state, about) : routes.updated;
  if (step && (step.definition === to || !about)) {
    return moved
      ? { kind: 'update', stepId: step.id, input, causes: [] }
      : none;
  }
  // A fix is opened only by something to respond to.
  if (!step && to && routes.definitions[to]?.order !== 'fix') {
    const next = goTo(to, input);
    if (next.kind !== 'none') return next;
  }
  if (step) {
    return {
      kind: 'cancel_step',
      stepId: step.id,
      reason: 'this commit has been reviewed',
    };
  }

  // The provider decides whether people approved; silence changes nothing.
  const decision = o.review?.decision ?? 'unknown';
  // An arbiter that sided with DEV has overruled REV, and so may a person.
  const overruled =
    !!decided &&
    about === decided &&
    !!routes.definitions[decided.definition].overrules;
  const approved =
    (!reviewStep || overruled || verdict?.verdict === 'approved') &&
    !conflicting &&
    (decision === 'approved' ||
      (decision === 'unknown' && task.statusReason === 'merge'));
  let refusalReason: string | undefined;
  if (declined) {
    const attempt = executions.filter(e => e.stepId === development!.id).at(-1);
    const later =
      o.refusal && o.refusal.executionId === attempt?.id
        ? o.refusal.reason
        : undefined;
    refusalReason =
      declined.reason ??
      attempt?.refusalReason ??
      later ??
      task.refusalReason ??
      NO_EXPLANATION;
  }
  return {
    kind: 'await_human',
    reason: approved ? 'merge' : 'pr_review',
    ...(refusalReason ? { refusalReason } : {}),
  };
}

/**
 * REV is done with an approved change until its commit changes; the verdict
 * stays. DEV is kept for the changes people may still ask for.
 */
function mayRelease({ task, steps }: TaskState, role: string): boolean {
  return (
    role === 'reviewer' &&
    task.statusReason === 'merge' &&
    task.pr?.state === 'open' &&
    verdictOn(steps, task.pr.sha)?.verdict === 'approved'
  );
}

const pullRequestIs =
  (state: ObservedPullRequest['state']) =>
  ({ pullRequest: o }: WorkflowFacts) =>
    o?.kind === 'confirmed' && o.pr.state === state;

const TRIGGERS: Record<string, Routes['triggers'][number]['applies']> = {
  'pull_request.merged': pullRequestIs('merged'),
  'pull_request.closed': pullRequestIs('closed'),
};

/** The policy a valid definition describes. */
function build(workflow: WorkflowDefinition): WorkflowPolicy {
  const { start, triggers } = workflow;
  const definitions = stepDefinitions(workflow);
  const [[, pr]] = blocksOf(workflow, 'pull_request');
  const [[, developer]] = blocksOf(workflow, 'capy.change');
  /** A way that leads to a step, and not straight to people. */
  const toStep = (id: string | undefined) =>
    id && definitions[id] ? id : undefined;
  const routes: Routes = {
    start,
    definitions,
    ends: endsOf(workflow),
    triggers: triggers.map(t => ({
      id: t.id,
      to: t.to,
      applies: TRIGGERS[t.on],
    })),
    causes: {
      human: pr.next.changes_requested,
      conflict: pr.next.conflict,
      checks: pr.next.checks_failed,
    },
    after: ({ steps, task, run }, step) =>
      waysOf(workflow, steps, { task, run }).get(step.id)?.at(-1),
    changed: toStep(developer.next.changed),
    updated: toStep(pr.next.updated),
  };
  return {
    definitions,
    record,
    reconcile: (state, facts) => reconcile(routes, state, facts),
    mayRelease,
  };
}

/** A run waits in front of a block that is missing, and of its Capy. */
const stopAtMissing = (
  workflow: WorkflowDefinition,
  policy: WorkflowPolicy,
): WorkflowPolicy => {
  const missing = missingIn(workflow);
  if (!missing.length) return policy;
  return {
    ...policy,
    reconcile: (state, facts) => {
      const decision = policy.reconcile(state, facts);
      const { definition } = decision as { definition?: string };
      const stops =
        decision.kind === 'open' &&
        [definition!, workerOf(workflow, { definition: definition! })].some(
          id => missing.includes(id),
        );
      return stops ? { kind: 'await_human', reason: 'block' } : decision;
    },
  };
};

const policies = new WeakMap<WorkflowDefinition, WorkflowPolicy>();

/** Definitions never change, so each is translated once. */
export function workflowPolicy(definition: WorkflowDefinition): WorkflowPolicy {
  let policy = policies.get(definition);
  if (!policy) {
    policy = stopAtMissing(
      definition,
      changesRepository(definition)
        ? build(definition)
        : flowPolicy(definition),
    );
    // What is missing now may be there later.
    if (!missingIn(definition).length) policies.set(definition, policy);
  }
  return policy;
}

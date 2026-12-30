import { acceptPlan } from '../board/commands';
import { Draft } from '../board/draft';
import type {
  Board,
  BoardChanges,
  BoardExecution,
  CommandResult,
  ReviewSnapshot,
  WorkflowLimits,
} from '../board/types';
import type { WorkflowDefinition } from './definition';
import {
  advanceTask,
  definitionOf,
  issueStep,
  startReadyTasks,
} from './engine';
import { causeKey, lastAttempt, openStepOf, stepsOf } from './state';
import type { PullRequestObservation, Verdict } from './types';
import { developmentV4 } from './workflows';

export const T0 = Date.parse('2026-12-23T10:00:00Z');
export const A = 'a'.repeat(40);
export const B = 'b'.repeat(40);
export const C = 'c'.repeat(40);
export const request = (
  id: string,
  author = 'alice',
  feedback = `note ${id}`,
) => ({
  id,
  author,
  feedback,
});

/** For tests: one task `t` on a board in memory. Applies each change as the store does. */
export class Sim {
  board: Board = {
    goals: [],
    tasks: [],
    dependencies: [],
    assignments: [],
    capies: [],
    // Most tests are about DEV and REV; `checks.test.ts` adds CI.
    workflows: [developmentV4],
  };
  seconds = 0;
  private runs = 0;

  constructor(
    dependencies: Record<string, string[]> = { t: [] },
    workflow?: WorkflowDefinition,
    workflowId?: string,
    limits?: WorkflowLimits,
  ) {
    this.board.limits = limits;
    if (workflow) {
      // As if `t` had started when this workflow was the current one.
      this.board.runs = [
        {
          id: 't:run:1',
          taskId: 't',
          number: 1,
          workflow,
          state: 'running',
          signals: { address: 'https://capy.test/signals', secret: 's' },
          startedAt: this.now,
          endedAt: null,
          endReason: null,
        },
      ];
    }
    const plan = acceptPlan(
      this.board,
      {
        goal: { id: 'n', title: 'n', description: '' },
        divide: workflow?.kind === 'planning',
        tasks: Object.keys(dependencies).map(id => ({
          id,
          title: id,
          description: 'do it',
          repo: workflowId ? null : 'acme/api',
          workflowId,
          baseBranch: 'main',
        })),
        dependencies: Object.entries(dependencies).flatMap(([id, on]) =>
          on.map(other => ({
            dependent: { kind: 'task' as const, id },
            prerequisite: { kind: 'task' as const, id: other },
          })),
        ),
      },
      { repoProblems: () => [] },
      { kind: 'planner' },
    );
    if (!plan.ok) throw new Error('rejected');
    this.apply(plan.changes);
    this.change(startReadyTasks);
  }

  get now() {
    return new Date(T0 + this.seconds * 1000);
  }

  private apply(changes: BoardChanges) {
    const merge = <T>(
      base: T[] = [],
      changed: T[] = [],
      id: (x: T) => string,
    ) => [
      ...base.map(x => changed.find(c => id(c) === id(x)) ?? x),
      ...changed.filter(c => !base.some(x => id(x) === id(c))),
    ];
    const b = this.board;
    this.board = {
      goals: merge(b.goals, changes.goals, x => x.id),
      tasks: merge(b.tasks, changes.tasks, x => x.id),
      dependencies: [...b.dependencies, ...changes.dependencies],
      assignments: merge(b.assignments, changes.assignments, x => x.id),
      capies: merge(b.capies, changes.capies, x => x.capyId),
      executions: merge(b.executions, changes.executions, x => x.id),
      runs: merge(b.runs, changes.runs, x => x.id),
      steps: merge(b.steps, changes.steps, x => x.id),
      causes: merge(b.causes, changes.causes, causeKey),
      limits: b.limits,
      signalAddress: b.signalAddress,
      signals: [...(b.signals ?? []), ...(changes.signals ?? [])],
      workflows: b.workflows,
    };
  }

  change(work: (draft: Draft) => void) {
    this.seconds++;
    const draft = new Draft(this.board, this.now);
    work(draft);
    const changes = draft.changes();
    this.apply(changes);
    return changes;
  }

  /** Runs a command of the board; returns the codes of a rejection. */
  command(run: (board: Board, now: Date) => CommandResult): string[] {
    this.seconds++;
    const result = run(this.board, this.now);
    if (!result.ok) return result.rejections.map(r => r.code);
    this.apply(result.changes);
    return [];
  }

  get task() {
    return this.board.tasks.find(t => t.id === 't')!;
  }
  get step() {
    return openStepOf(this.board, 't');
  }
  get steps() {
    return stepsOf(this.board, 't').map(
      s => `${s.definition} ${s.iteration} ${s.state}`,
    );
  }
  get causes() {
    return (this.board.causes ?? [])
      .filter(c => c.stepId === this.step?.id && !c.withdrawnAt)
      .map(c => `${c.source}:${c.externalId}`);
  }

  /** Gives the open step to a Capy, which starts at once. */
  issue() {
    const step = this.step!;
    const role = definitionOf(this.board, step).requires.capy!.role;
    const id = `run-${++this.runs}`;
    this.change(draft => {
      let assignment = draft.board.assignments.find(
        a => a.role === role && !a.endedAt,
      );
      if (!assignment) {
        assignment = {
          id: `as-${id}`,
          taskId: 't',
          role,
          herd: role,
          startedAt: draft.now,
          endedAt: null,
          endReason: null,
        };
        draft.addAssignment(assignment, { kind: 'foreman' });
      }
      issueStep(draft, step, {
        assignment,
        capy: { name: `${role}-capy` },
        executionId: id,
      });
    });
    this.report('running');
    return lastAttempt(this.board, step.id)!;
  }

  report(state: BoardExecution['state'], more: Partial<BoardExecution> = {}) {
    const run = lastAttempt(this.board, this.step!.id)!;
    return this.change(draft => {
      draft.executions.set(run.id, {
        ...run,
        state,
        endedAt: state === 'running' ? null : draft.now,
        ...more,
      });
      advanceTask(draft, 't');
    });
  }

  observe(
    o: PullRequestObservation extends infer O
      ? O extends { at: Date }
        ? Omit<O, 'at'> & { at?: Date }
        : never
      : never,
  ) {
    return this.change(draft =>
      advanceTask(draft, 't', {
        at: draft.now,
        ...o,
      } as PullRequestObservation),
    );
  }

  /** Reads an open pull request. */
  sees(
    sha: string,
    {
      requests = [],
      mergeable = 'mergeable',
      decision = 'pending',
      reviewers = [],
      verdict = null,
      state = 'open',
      number = 1,
      checks = [],
      checksRunning,
      refusal,
      at,
    }: {
      requests?: ReturnType<typeof request>[];
      mergeable?: 'mergeable' | 'conflicting' | 'unknown';
      decision?: 'approved' | 'pending' | 'changes_requested' | 'unknown';
      reviewers?: { name: string; state: string }[];
      verdict?: Verdict | null;
      state?: 'open' | 'draft' | 'merged' | 'closed';
      number?: number;
      checks?: ReviewSnapshot['checks'];
      checksRunning?: boolean;
      refusal?: { executionId: string; reason: string };
      at?: Date;
    } = {},
  ) {
    return this.observe({
      kind: 'confirmed',
      pr: { number, sha, url: `https://example.org/${number}`, state },
      verdict,
      ...(refusal ? { refusal } : {}),
      ...(state === 'open'
        ? {
            review: {
              decision,
              reviewers,
              checks,
              ...(checksRunning ? { checksRunning } : {}),
              requests,
              mergeable,
            },
          }
        : {}),
      ...(at ? { at } : {}),
    });
  }

  verdict(
    decision: Verdict['decision'],
    reviewId = 'r1',
    feedback = 'as discussed',
  ): Verdict {
    const run = lastAttempt(this.board, this.step!.id)!;
    return {
      executionId: run.id,
      revision: run.revision!,
      decision,
      reviewId,
      feedback,
    };
  }

  develop(sha: string) {
    this.issue();
    this.report('succeeded');
    this.sees(sha);
  }

  review(sha: string, decision: Verdict['decision'], reviewId = 'r1') {
    this.issue();
    this.report('succeeded');
    this.sees(sha, { verdict: this.verdict(decision, reviewId) });
  }
}

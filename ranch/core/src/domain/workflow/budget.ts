import type { Board, BoardExecution, ExecutionUsage } from '../board/types';
import { workflowPolicy } from './policy';
import { attemptsOf, runsOf, stepsOf } from './state';
import type { CapyLimits, WorkflowStep } from './types';
import { workerOf } from './variables';

/**
 * How long a Capy may work and how much it may use. The block says it,
 * the runner measures and ends what is over, and what comes next is decided by
 * the engine. The time counts for each attempt, the budget for all uses of the
 * block in a run, or every round of corrections would get a new one.
 */

export const DEFAULT_SILENCE_MS = 15 * 60_000;
export const DEFAULT_WORK_MS = 2 * 3600_000;

/** Undefined when nobody reported anything: missing is not zero. */
export function totalUsage(
  executions: readonly Pick<BoardExecution, 'usage'>[],
): ExecutionUsage | undefined {
  const known = executions.flatMap(e => e.usage ?? []);
  if (!known.length) return undefined;
  const sum = (pick: (usage: ExecutionUsage) => number) =>
    known.reduce((total, usage) => total + pick(usage), 0);
  const priced = known.some(u => u.costUsd !== undefined);
  return {
    tokens: {
      input: sum(u => u.tokens.input),
      output: sum(u => u.tokens.output),
      reasoning: sum(u => u.tokens.reasoning),
      cacheRead: sum(u => u.tokens.cacheRead),
      cacheWrite: sum(u => u.tokens.cacheWrite),
    },
    ...(priced ? { costUsd: sum(u => u.costUsd ?? 0) } : {}),
    workedMs: sum(u => u.workedMs),
  };
}

/** A call of a small model costs a part of a cent; two digits of it always show. */
export function showUsd(usd: number): string {
  const digits = usd > 0 && usd < 0.1 ? Math.ceil(-Math.log10(usd)) + 1 : 2;
  return `$${usd.toFixed(Math.min(digits <= 2 ? 2 : Math.max(4, digits), 20))}`;
}

/** What a budget in tokens counts: reading from the cache is nearly free. */
export const countedTokens = ({ tokens }: ExecutionUsage) =>
  tokens.input + tokens.output + tokens.reasoning + tokens.cacheWrite;

function limitsOfStep(board: Board, step: WorkflowStep) {
  const run = runsOf(board, step.taskId).find(r => r.id === step.runId)!;
  const { capy } = workflowPolicy(run.workflow).definitions[step.definition]
    .requires;
  const limits: CapyLimits = capy?.limits ?? {};
  return { workflow: run.workflow, limits };
}

/**
 * What is left for a step of the budget of its block. A person may have raised
 * it, each time by as much as it was at first.
 */
export function budgetLeft(
  board: Board,
  step: WorkflowStep,
): { costUsd?: number; tokens?: number } {
  const { workflow, limits } = limitsOfStep(board, step);
  const { budgetUsd, budgetTokens } = limits;
  if (budgetUsd === undefined && budgetTokens === undefined) return {};
  const worker = workerOf(workflow, step);
  const others = stepsOf(board, step.taskId).filter(
    s => s.runId === step.runId && s.id !== step.id,
  );
  const uses = [...others, step].filter(s => workerOf(workflow, s) === worker);
  const times = uses.reduce((sum, s) => sum + (s.raised ?? 0), 1);
  const used = totalUsage(uses.flatMap(s => attemptsOf(board, s.id)));
  // Sums of prices such as 0.1 and 0.2 are not exact.
  const round = (x: number) => Math.round(x * 1e12) / 1e12;
  return {
    ...(budgetUsd === undefined
      ? {}
      : { costUsd: round(budgetUsd * times - (used?.costUsd ?? 0)) }),
    ...(budgetTokens === undefined
      ? {}
      : { tokens: budgetTokens * times - (used ? countedTokens(used) : 0) }),
  };
}

/** Why the step cannot begin; undefined while something is left. */
export function budgetGone(
  board: Board,
  step: WorkflowStep,
): string | undefined {
  const { costUsd = 1, tokens = 1 } = budgetLeft(board, step);
  if (costUsd <= 0) {
    const { budgetUsd = 0 } = limitsOfStep(board, step).limits;
    return `The budget of ${showUsd(budgetUsd)} is used up`;
  }
  return tokens <= 0 ? 'The budget of tokens is used up' : undefined;
}

/** What the runner has to watch while it works on the step. */
export function runnerLimits(board: Board, step: WorkflowStep) {
  const { silenceMs, workMs } = limitsOfStep(board, step).limits;
  return {
    silenceMs: silenceMs ?? DEFAULT_SILENCE_MS,
    workMs: workMs ?? DEFAULT_WORK_MS,
    ...budgetLeft(board, step),
  };
}

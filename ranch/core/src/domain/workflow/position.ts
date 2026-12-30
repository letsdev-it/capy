import type { Board, Capy, Task } from '../board/types';
import { isTerminal } from '../board/statuses';
import type { BlockLook, Check } from './blocks/base';
import { countedTokens, totalUsage } from './budget';
import {
  events,
  isMissing,
  outputsOfBlock,
  typeOf,
  usesRepository,
} from './blocks/registry';
import type { WorkflowBlock, WorkflowDefinition } from './definition';
import { type RunContext, waysOf } from './route';
import {
  currentStepsOf,
  isOpenStep,
  openStepOf,
  runningRunOf,
  runsOf,
  stepsOf,
  attemptsOf,
} from './state';
import { showTemplate } from './template';
import type { StepState, WorkflowRun, WorkflowStep } from './types';
import { showReference, workerOf } from './variables';
import { currentWorkflow } from './workflows';

/** The run came to a block. */
export type Move = {
  block: string;
  at: Date;
  /** The step it did there. */
  stepId: string | null;
  /**
   * When a Capy began to work; until then the block waited for one. Null while
   * it waits. Other blocks wait for nobody and have none.
   */
  workedFrom?: Date | null;
  /** Why a condition led where it did. */
  choice?: Choice;
};

export type Choice = {
  /** The way it took, as people read it. */
  way: string;
  /** The comparisons it made, up to the first one that held. */
  checks: Check[];
};

/** The current or last run of a task on the drawing of its workflow. */
export type TaskWorkflow = {
  definition: WorkflowDefinition;
  /** Null before the first step: a run would follow this version now. */
  run: Pick<WorkflowRun, 'id' | 'number' | 'state'> | null;
  /** The block the task is at; null before the start. */
  current: string | null;
  /** That block has its order but no Capy at work yet. */
  waiting: boolean;
  /** How many times the run has used each block and trigger, if at all. */
  visits: Record<string, number>;
  /** The way of the run through blocks and triggers, to be played again. */
  moves: Move[];
  /** The steps of the run, oldest first, by the block that ordered them. */
  steps: {
    id: string;
    block: string;
    worker: string;
    iteration: number;
    state: StepState;
    /** What a Capy answered, as people read it. */
    answer: string | null;
    /** What its Capy block gave to later ones when it ended. */
    variables: Record<string, unknown> | null;
    /** What its attempts used; null when nobody has reported it. */
    usage: { costUsd: number | null; tokens: number } | null;
    /** Who does it or did it; null while it waits for one. */
    capy: Pick<Capy, 'name' | 'status'> | null;
  }[];
};

/**
 * Rebuilt from what is stored about steps, so it is there for every run. It
 * ends at the block the task is at.
 */
function movesOf(
  { workflow, state, endedAt }: WorkflowRun,
  context: RunContext,
  steps: WorkflowStep[],
  pullRequest: { state?: string } | null | undefined,
  current: string | null,
): Move[] {
  const { blocks, triggers } = workflow;
  const moves: Move[] = [];
  const choices = new Map<string, Choice>();
  const ways = waysOf(workflow, steps, context, (stepId, id, scope, exit) => {
    const { explain } = typeOf(blocks[id]);
    if (!explain) return;
    choices.set(`${stepId}/${id}`, {
      way: outputsOfBlock(blocks[id]).find(o => o.id === exit)!.label,
      checks: explain(blocks[id].config, scope, reference =>
        showReference(scope, reference),
      ),
    });
  });
  for (const step of steps) {
    const stepId = step.id;
    const worker = workerOf(workflow, step);
    const { trigger } = step.input;
    if (trigger)
      moves.push({ block: String(trigger), at: step.readyAt, stepId: null });
    if (worker === step.definition) {
      moves.push({ block: worker, at: step.readyAt, stepId });
    } else {
      moves.push({ block: step.definition, at: step.readyAt, stepId });
      // The order is there at once; it is the Capy that keeps the run waiting.
      moves.push({
        block: worker,
        at: step.readyAt,
        stepId,
        workedFrom: step.startedAt,
      });
    }
    // These come with their own steps.
    for (const to of ways.get(stepId) ?? []) {
      const choice = choices.get(`${stepId}/${to}`);
      if (step.endedAt && !typeOf(blocks[to]).step) {
        moves.push({
          block: to,
          at: step.endedAt,
          stepId: null,
          ...(choice ? { choice } : {}),
        });
      }
    }
  }
  const last = moves.at(-1);
  const at = endedAt ?? steps.at(-1)?.endedAt ?? last?.at;
  // Only triggers end a run together with its pull request.
  const event = `pull_request.${pullRequest?.state}`;
  const fired = triggers.find(t => t.on === event);
  // An interrupted run ended by a restart, whatever became of the change.
  const seen = steps.some(s => s.input.trigger);
  if (at && fired && !seen && ['completed', 'canceled'].includes(state)) {
    moves.push({ block: fired.id, at, stepId: null });
  }
  if (at && current && moves.at(-1)?.block !== current) {
    moves.push({ block: current, at, stepId: null });
  }
  return moves;
}

function usageOf(board: Board, step: WorkflowStep) {
  const used = totalUsage(attemptsOf(board, step.id));
  return used
    ? { costUsd: used.costUsd ?? null, tokens: countedTokens(used) }
    : null;
}

function answerOf(worker: WorkflowBlock, step: WorkflowStep): string | null {
  return step.state === 'completed' && step.output
    ? typeOf(worker).shows?.(worker.config, step.output) ?? null
    : null;
}

/** The missing block a run stopped in front of. */
function stoppedAt(
  steps: WorkflowStep[],
  workflow: WorkflowDefinition,
  context: RunContext,
) {
  const last = steps.at(-1);
  const to = last && waysOf(workflow, steps, context).get(last.id)?.at(-1);
  return to && isMissing(workflow.blocks[to]) ? to : undefined;
}

/** The end the last step led to; none when a trigger ended the run. */
function ended(
  steps: WorkflowStep[],
  workflow: WorkflowDefinition,
  context: RunContext,
) {
  const { blocks } = workflow;
  const last = steps.at(-1);
  const to = last && waysOf(workflow, steps, context).get(last.id)?.at(-1);
  return to && typeOf(blocks[to]).ends ? to : undefined;
}

/**
 * The block a run waits at while no Capy has a step, by its title: people have
 * the pull request. Null when a step is open or nothing goes on.
 */
export function waitsAt(board: Board, taskId: string): string | null {
  const run = runningRunOf(board, taskId);
  if (!run || openStepOf(board, taskId)) return null;
  const { blocks } = run.workflow;
  const task = board.tasks.find(t => t.id === taskId);
  const missing = stoppedAt(currentStepsOf(board, taskId), run.workflow, {
    task,
    run,
  });
  if (missing) return blocks[missing].title;
  return Object.values(blocks).find(b => typeOf(b).elsewhere)?.title ?? null;
}

/** Null for tasks that finished before there were runs. */
export function taskWorkflow(
  board: Board,
  task: Task,
  /** The last one when not given. */
  number?: number,
): TaskWorkflow | null {
  const runs = runsOf(board, task.id);
  const run = number ? runs.find(x => x.number === number) : runs.at(-1);
  if (!run) {
    return isTerminal(task.status)
      ? null
      : {
          definition: currentWorkflow(board, task.workflowId),
          run: null,
          current: null,
          waiting: false,
          visits: {},
          moves: [],
          steps: [],
        };
  }
  const { blocks } = run.workflow;
  const steps = stepsOf(board, task.id).filter(s => s.runId === run.id);
  const find = (is: (block: WorkflowBlock) => unknown) =>
    Object.keys(blocks).find(id => is(blocks[id])) ?? null;
  const end = (status: string) =>
    find(b => typeOf(b).ends?.(b.config) === status);
  const open = steps.find(isOpenStep);

  let current: string | null = null;
  const led = ended(steps, run.workflow, { task, run });
  if (run.state === 'completed') current = led ?? end('done');
  else if (run.state === 'failed') current = led ?? end('failed');
  else if (run.state === 'canceled') current = led ?? end('canceled');
  else if (open) current = workerOf(run.workflow, open);
  else if (run.state === 'running' && steps.length)
    current =
      stoppedAt(steps, run.workflow, { task, run }) ??
      find(b => typeOf(b).elsewhere);

  const moves = movesOf(
    run,
    { task, run },
    steps,
    run === runs.at(-1) ? task.pr : run.pullRequest,
    current,
  );
  const visits: Record<string, number> = {};
  for (const { block } of moves) visits[block] = (visits[block] ?? 0) + 1;

  return {
    definition: run.workflow,
    run: { id: run.id, number: run.number, state: run.state },
    current,
    waiting:
      !!open &&
      open.state !== 'waiting_for_human' &&
      !open.action &&
      (open.state === 'ready' || !open.startedAt),
    visits,
    moves,
    steps: steps.map(s => {
      const capy = board.capies.find(
        x => !!s.assignmentId && x.assignmentId === s.assignmentId,
      );
      return {
        id: s.id,
        block: s.definition,
        worker: workerOf(run.workflow, s),
        iteration: s.iteration,
        state: s.state,
        variables: s.variables ?? null,
        usage: usageOf(board, s),
        answer: answerOf(blocks[workerOf(run.workflow, s)], s),
        capy: capy ? { name: capy.name, status: capy.status } : null,
      };
    }),
  };
}

/** A workflow with what is needed to draw it without knowing the types. */
export type WorkflowView = Pick<
  WorkflowDefinition,
  'id' | 'version' | 'title' | 'start' | 'kind'
> & {
  /** Whether a task with it needs a repository. */
  usesRepository: boolean;
  blocks: {
    id: string;
    type: string;
    typeTitle: string;
    look: Pick<BlockLook, 'icon' | 'color' | 'capy'>;
    /** How the task ends here; null for blocks where it goes on. */
    ends: 'done' | 'failed' | 'canceled' | null;
    title: string;
    settings: { label: string; value: string }[];
    /** Its type is not installed now. */
    missing?: true;
  }[];
  /** Rules for any step, the most important first. */
  triggers: { id: string; title: string; to: string }[];
  ways: {
    from: string;
    output: string;
    label: string;
    to: string;
  }[];
};

/** The settings of a block as people read them. */
export function settingsOf(
  definition: WorkflowDefinition,
  block: WorkflowBlock,
): { label: string; value: string }[] {
  const type = typeOf(block);
  /** Names blocks by their titles. */
  const show = (text: string) =>
    definition.format === 2
      ? showTemplate(text, reference => showReference(definition, reference))
      : text;
  return (
    type.describe?.(block.config, show) ??
    type.fields.flatMap(field => {
      if (field.kind !== 'choice') return [];
      const value = block.config[field.key];
      const option = field.options.find(o => o.value === value);
      return [{ label: field.label, value: option?.label ?? String(value) }];
    })
  );
}

export function workflowView(definition: WorkflowDefinition): WorkflowView {
  const { id, version, title, start, kind } = definition;
  const blocks = Object.entries(definition.blocks);
  return {
    id,
    version,
    title,
    start,
    ...(kind ? { kind } : {}),
    usesRepository: usesRepository(definition),
    blocks: blocks.map(([name, block]) => {
      const type = typeOf(block);
      return {
        id: name,
        type: type.type,
        typeTitle: type.title,
        look: {
          icon: type.look.icon,
          color: type.look.color,
          ...(type.look.capy ? { capy: true as const } : {}),
        },
        ends: type.ends?.(block.config) ?? null,
        title: block.title,
        settings: settingsOf(definition, block),
        ...(isMissing(block) ? { missing: true as const } : {}),
      };
    }),
    triggers: definition.triggers.map(t => ({
      id: t.id,
      title: events().get(t.on)?.label ?? t.on,
      to: t.to,
    })),
    ways: blocks.flatMap(([name, block]) =>
      outputsOfBlock(block)
        .filter(output => block.next[output.id])
        .map(output => ({
          from: name,
          output: output.id,
          label: output.label,
          to: block.next[output.id],
        })),
    ),
  };
}

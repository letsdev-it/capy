import type { WorkflowDefinition } from './definition';
import { waysOf } from './route';
import { endsOf, stepDefinitions } from './stepDefinitions';
import type { Decision, TaskState, WorkflowPolicy } from './types';

/**
 * Runs a workflow of prompts and answers. Nothing here knows what the
 * work is about: the answer of a Capy picks the way out of its block, and the
 * run follows the ways until an end.
 */
export function flowPolicy(workflow: WorkflowDefinition): WorkflowPolicy {
  const { start } = workflow;
  const definitions = stepDefinitions(workflow);
  const ends = endsOf(workflow);

  const reconcile = ({
    task,
    run,
    steps,
    dependenciesMet,
  }: TaskState): Decision => {
    const last = steps.at(-1);
    if (!last) {
      return dependenciesMet && ['planned', 'ready'].includes(task.status)
        ? { kind: 'open', definition: start, input: {}, causes: [] }
        : { kind: 'none' };
    }
    const to = waysOf(workflow, steps, { task, run }).get(last.id)?.at(-1);
    if (!to) return { kind: 'none' };
    return ends[to]
      ? { kind: 'finish', status: ends[to], outcome: null }
      : { kind: 'open', definition: to, input: {}, causes: [] };
  };

  return {
    definitions,
    record: () => ({ task: {}, causes: [] }),
    reconcile,
    // A later step may still need any of them.
    mayRelease: () => false,
  };
}

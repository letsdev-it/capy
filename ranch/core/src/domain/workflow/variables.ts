import type { Task } from '../board/types';
import { blockType, outputsOfBlock } from './blocks/registry';
import type { WorkflowDefinition } from './definition';
import { roundOf } from './signals';
import type { WorkflowRun, WorkflowStep } from './types';

/**
 * The variables of a run, the same for prompts and conditions. They are
 * read only: constants come with the workflow, and what a block gives is
 * worked out by its own code when a step ends and is stored with that step.
 *
 * A stored workflow names a block by its id, which never changes. People see
 * the title instead.
 */

type Base = 'string' | 'number' | 'boolean' | 'json';
export type VariableType = Base | `${Base}[]`;
export type Variables = Record<string, unknown>;

export const isList = (type: VariableType) => type.endsWith('[]');

/** Prefixes that are not blocks. */
export const RESERVED = ['const', 'task', 'run'];

const TASK: Record<string, [VariableType, (task: Task) => unknown]> = {
  id: ['string', t => t.id],
  title: ['string', t => t.title],
  description: ['string', t => t.description],
  repo: ['string', t => t.repo],
  base_branch: ['string', t => t.baseBranch],
};
export type RunFacts = Pick<WorkflowRun, 'number' | 'startedAt'> &
  Partial<Pick<WorkflowRun, 'id' | 'signals'>>;
const RUN: Record<string, [VariableType, (run: RunFacts) => unknown]> = {
  number: ['number', r => r.number],
  started_at: ['string', r => r.startedAt.toISOString()],
};

const own = <T>(record: Record<string, T> | undefined, key: string) =>
  record && Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;

type Reference = {
  prefix: string;
  name: string;
  /** What is taken from a list; all of it when neither is given. */
  count: boolean;
  last?: number;
};

/** `reviewer.feedback`, `reviewer.feedback.last(3)`, `reviewer.feedback.count`. */
export function parseReference(text: string): Reference | undefined {
  const match =
    /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)(?:\.(count|last\(([1-9]\d?)\)))?$/.exec(
      text,
    );
  if (!match) return undefined;
  const [, prefix, name, pick, last] = match;
  return {
    prefix,
    name,
    count: pick === 'count',
    ...(last ? { last: Number(last) } : {}),
  };
}

type Declared = Pick<WorkflowDefinition, 'blocks' | 'constants'>;

function declaredType(
  { blocks, constants }: Declared,
  { prefix, name }: Reference,
): VariableType | undefined {
  if (prefix === 'const') {
    const value = own(constants, name);
    return value === undefined ? undefined : (typeof value as Base);
  }
  if (prefix === 'task') return own(TASK, name)?.[0];
  if (prefix === 'run') return own(RUN, name)?.[0];
  const block = own(blocks, prefix);
  const type = block && blockType(block.type, block.version);
  return own(type?.variables?.(block!.config), name);
}

/** What the variable is; undefined when the workflow has no such variable. */
export function typeOfReference(
  definition: Declared,
  text: string,
): VariableType | undefined {
  const reference = parseReference(text);
  const type = reference && declaredType(definition, reference);
  if (!type || (!reference.count && !reference.last)) return type;
  if (!isList(type)) return undefined;
  return reference.count ? 'number' : type;
}

/** Variables of an order, known only to the texts of its block. */
export function ownVariables({
  type,
  version,
  config,
}: WorkflowDefinition['blocks'][string]): ListedVariable[] {
  return Object.entries(blockType(type, version)?.own?.(config) ?? {}).map(
    ([key, kind]) => ({
      name: `order.${key}`,
      title: `order.${key}`,
      type: kind,
    }),
  );
}

export type ListedVariable = {
  name: string;
  /** With the title of the block instead of its id. */
  title: string;
  type: VariableType;
};

/** Every variable of a workflow, for people to pick from. */
export function listVariables(definition: Declared): ListedVariable[] {
  const { blocks, constants = {} } = definition;
  const names = [
    ...Object.keys(blocks).flatMap(id => {
      const { type, version, config } = blocks[id];
      let given = {};
      try {
        given = blockType(type, version)?.variables?.(config) ?? {};
      } catch {
        // Settings of a draft may not be complete yet.
      }
      return Object.keys(given).map(name => `${id}.${name}`);
    }),
    ...Object.keys(constants).map(name => `const.${name}`),
    ...Object.keys(TASK).map(name => `task.${name}`),
    ...Object.keys(RUN).map(name => `run.${name}`),
  ];
  return names
    .flatMap(name =>
      isList(typeOfReference(definition, name)!)
        ? [name, `${name}.count`]
        : [name],
    )
    .map(name => ({
      name,
      title: name.startsWith('const.') ? name : showReference(definition, name),
      type: typeOfReference(definition, name)!,
    }));
}

/** What a run knows at some moment. */
export type Scope = Declared & {
  task?: Task;
  run?: RunFacts;
  /** What each block gave last. */
  given: ReadonlyMap<string, Variables>;
  /** The steps so far, for what blocks know in advance. */
  steps?: readonly WorkflowStep[];
};

/** What a block can say before the run has come to it. */
function knownBy({ blocks, run, steps = [] }: Scope, id: string) {
  const block = own(blocks, id);
  const type = block && blockType(block.type, block.version);
  return run && type?.known?.(id, roundOf(steps, id), run);
}

/** Undefined when nothing has given it yet. */
export function valueOf(scope: Scope, text: string): unknown {
  const reference = parseReference(text);
  if (!reference) return undefined;
  const { prefix, name, count, last } = reference;
  let value: unknown;
  if (prefix === 'const') value = own(scope.constants, name);
  else if (prefix === 'task')
    value = scope.task && own(TASK, name)?.[1](scope.task);
  else if (prefix === 'run')
    value = scope.run && own(RUN, name)?.[1](scope.run);
  else
    value =
      own(knownBy(scope, prefix), name) ?? own(scope.given.get(prefix), name);
  if (count) return Array.isArray(value) ? value.length : 0;
  return last && Array.isArray(value) ? value.slice(-last) : value;
}

/** The variable as people read it: the title of the block instead of its id. */
export function showReference(definition: Declared, text: string): string {
  const reference = parseReference(text);
  if (!reference) return text;
  const { prefix, name } = reference;
  if (prefix === 'const')
    return `${name} (${String(own(definition.constants, name))})`;
  const title = own(definition.blocks, prefix)?.title;
  return title ? `${title}${text.slice(prefix.length)}` : text;
}

/** The block that does a step: the one it gives an order to, or itself. */
export function workerOf(
  { blocks }: Pick<WorkflowDefinition, 'blocks'>,
  { definition }: Pick<WorkflowStep, 'definition'>,
): string {
  const block = blocks[definition];
  const [output] = outputsOfBlock(block);
  return output && output.gives !== 'result'
    ? block.next[output.id]
    : definition;
}

/** What the blocks have given so far in these steps of one run. */
export function givenBy(
  definition: Pick<WorkflowDefinition, 'blocks'>,
  steps: readonly WorkflowStep[],
): Map<string, Variables> {
  const given = new Map<string, Variables>();
  for (const step of steps) {
    if (step.variables) given.set(workerOf(definition, step), step.variables);
  }
  return given;
}

/**
 * What the Capy block of a step gives once the step has this output. Its code
 * gets what it gave the last time in the run, so it may add to a list, count
 * or begin anew.
 */
export function saveVariables(
  definition: WorkflowDefinition,
  /** The steps of the run before this one. */
  earlier: readonly WorkflowStep[],
  step: WorkflowStep,
  output: Record<string, unknown>,
): Variables | null {
  if (definition.format !== 2) return null;
  const id = workerOf(definition, step);
  const { type, version, config } = definition.blocks[id];
  return (
    blockType(type, version)?.save?.(
      givenBy(definition, earlier).get(id) ?? {},
      output,
      config,
    ) ?? null
  );
}

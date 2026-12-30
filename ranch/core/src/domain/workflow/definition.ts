import { z } from 'zod/v3';
import './blocks';
import { type BlockOutput, DIVIDED, type Fact, SAID } from './blocks/base';
import {
  blockType,
  changesRepository,
  events,
  missingIn,
  outputsOfBlock,
  typeOf,
  usesRepository,
} from './blocks/registry';
import { templateVariables } from './template';
import { ownVariables, RESERVED, typeOfReference } from './variables';

/** The most a block may allow; see `guard.ts`. */
export const MAX_PASSES = 99;

/**
 * A workflow as data: blocks and the ways between them. It can be
 * stored, sent to a browser and read back without losing anything. A version
 * never changes once a task has started on it.
 */

const id = z.string().regex(/^[a-z][a-z0-9_]*$/);

const blockSchema = z
  .object({
    type: z.string(),
    /** The version of the block type. */
    version: z.number().int().positive(),
    title: z.string().min(1),
    config: z.record(z.unknown()),
    /** Where each output leads. */
    next: z.record(id),
    /**
     * How many times a run may come here before a person is asked.
     * Only in workflows of format 2, where 10 is the default.
     */
    max_passes: z.number().int().min(1).max(MAX_PASSES).optional(),
  })
  .strict();

const triggerSchema = z
  .object({
    id,
    /** An event some block of the workflow brings. */
    on: z.string(),
    /** The attempt in progress is stopped. */
    effect: z.literal('interrupt'),
    to: id,
  })
  .strict();

const definitionSchema = z
  .object({
    id,
    version: z.number().int().positive(),
    /**
     * 2 has workflow variables, conditions and the guard against loops.
     * Workflows published before have none and keep their limits.
     */
    format: z.literal(2).optional(),
    /** What it is for: it divides goals, or else it does a task. */
    kind: z.literal('planning').optional(),
    title: z.string().min(1),
    /** Read as `const.<name>`. */
    constants: z
      .record(id, z.union([z.string(), z.number(), z.boolean()]))
      .optional(),
    start: id,
    blocks: z.record(id, blockSchema),
    /** Rules for any step. The first one that applies wins. */
    triggers: z.array(triggerSchema),
  })
  .strict();

export type WorkflowBlock = z.infer<typeof blockSchema>;
export type WorkflowTrigger = z.infer<typeof triggerSchema>;
export type WorkflowDefinition = z.infer<typeof definitionSchema>;

export class WorkflowDefinitionError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid workflow: ${problems.join('; ')}`);
    this.name = 'WorkflowDefinitionError';
  }
}

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

/** A block that decides about the way at once, without a step. */
const isOnTheWay = (block: WorkflowBlock) => !!typeOf(block).choose;
/** A block a run can come to when no step has led there. */
const canBegin = (block: WorkflowBlock) => !!typeOf(block).step;

/**
 * Whether the run could go round for ever. Some ways out of a block are taken
 * a limited number of times, so only the others count.
 */
function hasEndlessLoop(blocks: Record<string, WorkflowBlock>): boolean {
  const open = new Set<string>();
  const seen = new Set<string>();
  const visit = (name: string): boolean => {
    if (open.has(name)) return true;
    const block = own(blocks, name);
    if (!block || seen.has(name)) return false;
    seen.add(name);
    open.add(name);
    const { bounded = [] } = typeOf(block);
    const loops = Object.entries(block.next).some(
      ([output, to]) => !bounded.includes(output) && visit(to),
    );
    open.delete(name);
    return loops;
  };
  return Object.keys(blocks).some(visit);
}

/** Whether blocks without steps lead only to each other. */
function goesRoundAtOnce(blocks: Record<string, WorkflowBlock>): boolean {
  const visit = (name: string, path: string[]): boolean => {
    const block = own(blocks, name);
    if (!block || !isOnTheWay(block)) return false;
    return (
      path.includes(name) ||
      Object.values(block.next).some(to => visit(to, [...path, name]))
    );
  };
  return Object.keys(blocks).some(name => visit(name, []));
}

/**
 * What is true at every block whatever way a run came there, followed along
 * the ways until nothing changes.
 */
function factsAt({
  blocks,
  start,
  triggers,
}: WorkflowDefinition): Map<string, ReadonlySet<Fact>> {
  const known = new Map<string, ReadonlySet<Fact>>();
  const leave = (
    block: WorkflowBlock,
    { gives, silent, adds = [], drops = [] }: BlockOutput,
    facts: ReadonlySet<Fact>,
  ) => {
    const next = new Set([...facts, ...adds]);
    if (gives === 'result' && !isOnTheWay(block)) {
      if (silent) next.delete(SAID);
      else next.add(SAID);
    }
    drops.forEach(fact => next.delete(fact));
    return next;
  };
  const arrive = (name: string, facts: ReadonlySet<Fact>) => {
    const block = own(blocks, name);
    if (!block) return;
    const before = known.get(name);
    const now = before
      ? new Set([...before].filter(fact => facts.has(fact)))
      : facts;
    if (before && now.size === before.size) return;
    known.set(name, now);
    for (const output of outputsOfBlock(block)) {
      const to = own(block.next, output.id);
      if (to) arrive(to, leave(block, output, now));
    }
  };
  arrive(start, new Set());
  for (const { on, to } of triggers) {
    arrive(to, new Set(events().get(on)?.adds ?? []));
  }
  return known;
}

/** What only one of the two formats allows. */
function formatProblems(workflow: WorkflowDefinition): string[] {
  const { blocks, constants, format } = workflow;
  const problems: string[] = [];
  const titles = new Map<string, string>();
  if (constants && format !== 2)
    problems.push('workflow: constants need format 2');
  for (const [name, block] of Object.entries(blocks)) {
    const { format: only, templates } = typeOf(block);
    if (only === 2 && format !== 2) problems.push(`${name}: needs format 2`);
    if (only === 1 && format === 2)
      problems.push(`${name}: ${block.type} is not for format 2`);
    if (format !== 2) {
      if (block.max_passes) problems.push(`${name}.max_passes: needs format 2`);
      continue;
    }
    if (RESERVED.includes(name)) problems.push(`${name}: the id is reserved`);
    const twin = titles.get(block.title);
    if (twin) problems.push(`${name}: has the same title as ${twin}`);
    titles.set(block.title, name);
    const texts = templates?.(block.config) ?? [];
    const ofOrder = new Set(ownVariables(block).map(v => v.name));
    for (const v of new Set(texts.flatMap(templateVariables))) {
      if (!ofOrder.has(v) && !typeOfReference(workflow, v))
        problems.push(`${name}: unknown variable {{${v}}}`);
    }
  }
  return problems;
}

/** What is wrong about the shape alone, by the path to it. */
export const shapeProblems = (input: unknown): string[] =>
  definitionSchema
    .safeParse(input)
    .error?.issues.map(
      i => `${i.path.join('.') || 'workflow'}: ${i.message}`,
    ) ?? [];

/** Missing settings are common in a draft, so they are said plainly. */
const plainly: z.ZodErrorMap = (_issue, { defaultError, data }) => ({
  message:
    data === '' || data === undefined ? 'has to be filled in' : defaultError,
});

/** Blocks whose settings are wrong, with the reasons. */
function configProblems(
  blocks: Record<string, WorkflowBlock>,
): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [name, block] of Object.entries(blocks)) {
    const type = blockType(block.type, block.version);
    if (!type) {
      found.set(name, [
        `${name}: unknown block ${block.type}@${block.version}`,
      ]);
      continue;
    }
    const config = type.config.safeParse(block.config, { errorMap: plainly });
    if (!config.success) {
      found.set(
        name,
        config.error.issues.map(
          i => `${name}.${i.path.join('.') || 'config'}: ${i.message}`,
        ),
      );
    }
  }
  return found;
}

/** Why the engine could not run this workflow; empty when it can. */
export function workflowProblems(input: unknown): string[] {
  const shape = shapeProblems(input);
  if (shape.length) return shape;
  const workflow = definitionSchema.parse(input);
  const settings = [...configProblems(workflow.blocks).values()].flat();
  // Ways can be checked only between blocks that are understood.
  return settings.length ? settings : wayProblems(workflow);
}

/**
 * As much as can be told about a workflow somebody is still working on: ways
 * are checked between the blocks that are understood already.
 */
export function draftProblems(workflow: WorkflowDefinition): string[] {
  const settings = configProblems(workflow.blocks);
  return [
    ...[...settings.values()].flat(),
    ...wayProblems(workflow, name => !settings.has(name)),
  ];
}

function wayProblems(
  workflow: WorkflowDefinition,
  isUnderstood: (name: string) => boolean = () => true,
): string[] {
  const { blocks, start, triggers, format } = workflow;
  const problems: string[] = [];
  const whole = Object.keys(blocks).every(isUnderstood);

  const reached = new Set<string>();
  const visit = (name: string) => {
    const block = own(blocks, name);
    if (!block || reached.has(name)) return;
    reached.add(name);
    Object.values(block.next).forEach(visit);
  };
  visit(start);
  triggers.forEach(t => visit(t.to));

  /** Why a way that gives this cannot lead to the block. */
  const mismatch = (gives: string, name: string, from?: WorkflowBlock) => {
    if (!isUnderstood(name)) return undefined;
    const to = blocks[name];
    const takes = typeOf(to).takes(to.config);
    if (gives === takes) return undefined;
    const { title, follows } = typeOf(to);
    return (
      follows?.(to.config) ??
      (from && typeOf(from).leads) ??
      `${title} takes ${takes}, not ${gives}`
    );
  };

  const first = own(blocks, start);
  const unfit = first && mismatch('result', start);
  if (!first) problems.push(`start: no block ${start}`);
  else if (unfit) problems.push(`start: ${unfit}`);
  else if (isUnderstood(start) && !canBegin(first))
    problems.push('start: the first block has to do something');

  for (const [name, block] of Object.entries(blocks)) {
    if (!reached.has(name)) problems.push(`${name}: nothing leads here`);
    if (!isUnderstood(name)) continue;
    const { elsewhere, problems: find } = typeOf(block);
    const outputs = outputsOfBlock(block);
    for (const output of outputs) {
      const to = own(block.next, output.id);
      if (!to) {
        if (output.required)
          problems.push(`${name}.${output.id}: leads nowhere`);
        continue;
      }
      const target = own(blocks, to);
      const wrong = target && mismatch(output.gives, to, block);
      if (!target) problems.push(`${name}.${output.id}: no block ${to}`);
      else if (wrong) problems.push(`${name}.${output.id}: ${wrong}`);
      else if (elsewhere && isUnderstood(to) && !canBegin(target))
        problems.push(`${name}.${output.id}: ${to} does nothing by itself`);
    }
    for (const key of Object.keys(block.next)) {
      if (!outputs.some(o => o.id === key))
        problems.push(`${name}.${key}: no such output`);
    }
    if (whole) problems.push(...(find?.(name, workflow) ?? []));
  }

  const brought = new Set(
    Object.values(blocks).flatMap(b =>
      Object.keys(blockType(b.type, b.version)?.events ?? {}),
    ),
  );
  for (const [i, { id: name, on, to }] of triggers.entries()) {
    const target = own(blocks, to);
    if (own(blocks, name) || triggers.findIndex(t => t.id === name) !== i)
      problems.push(`${name}: the name is taken`);
    if (triggers.findIndex(t => t.on === on) !== i)
      problems.push(`${name}: another trigger responds to ${on}`);
    // A missing block may be the one that brings it.
    if (!brought.has(on) && !missingIn(workflow).length)
      problems.push(`${name}: nothing brings ${on}`);
    const wrong = target && mismatch('result', to);
    if (!target) problems.push(`${name}: no block ${to}`);
    else if (wrong) problems.push(`${name}: ${wrong}`);
    else if (isUnderstood(to) && !canBegin(target) && !typeOf(target).ends)
      problems.push(`${name}: ${to} does nothing by itself`);
  }
  // Without them what happened elsewhere would leave the task open for ever.
  for (const on of brought) {
    if (!triggers.some(t => t.on === on))
      problems.push(`workflow: nothing responds to ${on}`);
  }

  // The rest is about the workflow as a whole.
  if (!whole) return [...new Set(problems)];

  const facts = factsAt(workflow);
  for (const [name, block] of Object.entries(blocks)) {
    const needs = typeOf(block).needs?.(block.config, workflow) ?? [];
    for (const fact of needs) {
      if (facts.has(name) && !facts.get(name)!.has(fact))
        problems.push(`${name}: a run may come here without ${fact}`);
    }
  }
  const isPlanning = workflow.kind === 'planning';
  for (const [name, block] of Object.entries(blocks)) {
    const { only, ends } = typeOf(block);
    if (only?.(block.config) === 'planning' && !isPlanning)
      problems.push(`${name}: only a Planning workflow can have this`);
    if (
      isPlanning &&
      ends?.(block.config) === 'done' &&
      facts.has(name) &&
      !facts.get(name)!.has(DIVIDED)
    )
      problems.push(`${name}: a run may come here without ${DIVIDED}`);
  }
  if (isPlanning && changesRepository(workflow))
    problems.push('workflow: a Planning workflow can only read a repository');
  if (goesRoundAtOnce(blocks))
    problems.push('workflow: blocks without steps lead only to each other');
  // Later workflows have the guard; around a pull request people watch.
  if (format !== 2 && !changesRepository(workflow) && hasEndlessLoop(blocks))
    problems.push('workflow: a loop has to go through a limit');
  problems.push(...formatProblems(workflow));
  return [...new Set(problems)];
}

/**
 * A version as it was published. Only its shape is checked: it was valid
 * once, and rules that came later must not keep the board from being read.
 */
export function readWorkflow(input: unknown): WorkflowDefinition {
  const problems = shapeProblems(input);
  if (problems.length) throw new WorkflowDefinitionError(problems);
  return definitionSchema.parse(input);
}

export function parseWorkflow(input: unknown): WorkflowDefinition {
  const problems = workflowProblems(input);
  if (problems.length) throw new WorkflowDefinitionError(problems);
  return definitionSchema.parse(input);
}

export { changesRepository, outputsOfBlock, usesRepository };

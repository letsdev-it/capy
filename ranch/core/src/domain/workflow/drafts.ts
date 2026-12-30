import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/v3';
import {
  type Addition,
  type BlockField,
  type BlockLook,
  type BlockOffer,
  type BlockOutput,
  type EndStatus,
  GROUPS,
  type WorkflowKind,
} from './blocks/base';
import {
  blockType,
  blockTypes,
  events,
  outputsOfBlock,
  usesRepository,
} from './blocks/registry';
import {
  draftProblems,
  parseWorkflow,
  shapeProblems,
  workflowProblems,
  type WorkflowDefinition,
} from './definition';
import { settingsOf } from './position';
import { showTemplate } from './template';
import {
  type ListedVariable,
  listVariables,
  ownVariables,
  parseReference,
  showReference,
} from './variables';

/**
 * A workflow somebody is working on. It may lack anything but its
 * shape, so that it can be stored at every moment. It becomes a version only
 * when nothing is wrong with it.
 */

const name = z.string().regex(/^[a-z][a-z0-9_]*$/);

export const draftSchema = z
  .object({
    title: z.string().max(200),
    /** Never changes once there is a version. */
    kind: z.literal('planning').optional(),
    constants: z.record(name, z.union([z.string(), z.number(), z.boolean()])),
    /** Null until people say what comes first. */
    start: z.string().nullable(),
    blocks: z.record(
      name,
      z
        .object({
          type: z.string(),
          version: z.number().int().positive(),
          title: z.string().max(200),
          config: z.record(z.unknown()),
          next: z.record(z.string()),
          max_passes: z.number().optional(),
        })
        .strict(),
    ),
    triggers: z.array(
      z
        .object({ id: name, on: z.string(), to: z.string().nullable() })
        .strict(),
    ),
  })
  .strict();
export type WorkflowDraft = z.infer<typeof draftSchema>;

/** Where blocks stand on the drawing, by their ids; apart from the workflow. */
export const layoutSchema = z.record(
  z.object({ x: z.number(), y: z.number() }).strict(),
);
export type WorkflowLayout = z.infer<typeof layoutSchema>;

export const emptyDraft = (
  title: string,
  kind?: WorkflowDraft['kind'],
): WorkflowDraft => ({
  title,
  ...(kind ? { kind } : {}),
  constants: {},
  start: null,
  blocks: {},
  triggers: [],
});

/** A draft to change a version; undefined for those from before format 2. */
export function draftOf({
  title,
  kind,
  format,
  constants = {},
  start,
  blocks,
  triggers,
}: WorkflowDefinition): WorkflowDraft | undefined {
  return format === 2
    ? {
        title,
        ...(kind ? { kind } : {}),
        constants,
        start,
        blocks,
        triggers: triggers.map(({ id, on, to }) => ({ id, on, to })),
      }
    : undefined;
}

const definitionFrom = (
  id: string,
  version: number,
  { title, kind, constants, start, blocks, triggers }: WorkflowDraft,
): WorkflowDefinition => ({
  id,
  version,
  format: 2,
  ...(kind ? { kind } : {}),
  title,
  ...(Object.keys(constants).length ? { constants } : {}),
  start: start ?? '',
  blocks,
  triggers: triggers.map(({ to, ...trigger }) => ({
    ...trigger,
    effect: 'interrupt',
    to: to ?? '',
  })),
});

export type Problem = {
  /** The block or trigger it is about; the whole workflow when not given. */
  block?: string;
  /** The setting by its path, or the way out. */
  at?: string;
  message: string;
};

/** Every problem begins with its place: `block.setting: what is wrong`. */
function locate(problem: string, definition: WorkflowDefinition): Problem {
  const [, place, text] = /^(\S+): ([\s\S]*)$/.exec(problem)!;
  // People know blocks by their titles.
  const named = [...events()].reduce(
    (said, [on, { label }]) => said.replaceAll(on, `“${label}”`),
    text.replace(
      /^unknown block (\w+)@(\d+)$/,
      'this block is missing ($1, version $2). Install its plugin again or put another block here',
    ),
  );
  const message = showTemplate(named, v =>
    showReference(definition, v),
  ).replace(/\b[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\b/g, reference => {
    const { prefix } = parseReference(reference)!;
    return Object.hasOwn(definition.blocks, prefix)
      ? showReference(definition, reference)
      : reference;
  });
  const [block, ...path] = place.split('.');
  const known =
    Object.hasOwn(definition.blocks, block) ||
    definition.triggers.some(t => t.id === block);
  if (!known) return { message };
  return { block, ...(path.length ? { at: path.join('.') } : {}), message };
}

/** The shape of a definition said in the words of the editor. */
function holesOf(definition: WorkflowDefinition): string[] {
  const { title, start, blocks, triggers } = definition;
  const holes: string[] = [];
  if (!title.trim()) holes.push('workflow: the workflow has no title');
  if (!Object.keys(blocks).length) {
    holes.push('workflow: there are no blocks yet');
  } else if (!Object.hasOwn(blocks, start)) {
    holes.push('workflow: Start leads nowhere');
  }
  for (const [id, block] of Object.entries(blocks)) {
    if (!block.title.trim()) holes.push(`${id}.title: has to be filled in`);
  }
  for (const { id, to } of triggers) {
    if (!to) holes.push(`${id}: leads nowhere`);
  }
  const said = /^(title|start|blocks\.\w+\.title|triggers\.\d+\.to):/;
  return [
    ...holes,
    ...shapeProblems(definition)
      .filter(p => !said.test(p))
      .map(p => p.replace(/^blocks\./, '')),
  ];
}

const attempt = <T>(read: () => T, otherwise: T): T => {
  try {
    return read();
  } catch {
    // Settings that are not complete can be read by nobody.
    return otherwise;
  }
};

/** Tasks that have not started yet were made for the current version. */
function useProblems(current: WorkflowDefinition, next: WorkflowDefinition) {
  if (current.kind !== next.kind)
    return ['workflow: its kind cannot change; make a new workflow instead'];
  if (usesRepository(current) === usesRepository(next)) return [];
  return [
    `workflow: ${
      usesRepository(current)
        ? 'tasks of this workflow have a repository, and nothing here uses it'
        : 'tasks of this workflow have no repository, and something here needs one'
    }; make a new workflow instead`,
  ];
}

/**
 * Why an earlier version cannot be the current one again: the blocks
 * and the rules may have changed since it was published.
 */
export function versionProblems(
  definition: WorkflowDefinition,
  current: WorkflowDefinition,
): Problem[] {
  const found = workflowProblems(definition);
  return (found.length ? found : useProblems(current, definition)).map(p =>
    locate(p, definition),
  );
}

export type DraftCheck = {
  problems: Problem[];
  /** What the blocks are with their present settings, as far as is known. */
  blocks: Record<
    string,
    {
      takes: string | null;
      outputs: Pick<BlockOutput, 'id' | 'label' | 'gives' | 'required'>[];
      settings: { label: string; value: string }[];
      /** How the task ends here, if it does. */
      ends: EndStatus | null;
      /** What the system says besides the texts of the block. */
      adds: Addition[];
      /** Those only the texts of this block can have. */
      variables: ListedVariable[];
      /** What it would be in a newer version of its type. */
      newer: { version: number; config: Record<string, unknown> } | null;
    }
  >;
  variables: ListedVariable[];
  /** The version new runs start with; null before the first one. */
  current: number | null;
  /** The number the next version would get. */
  next: number;
  /** Whether it differs from the current version in more than the drawing. */
  changed: boolean;
};

export function checkDraft(
  id: string,
  draft: WorkflowDraft,
  {
    current,
    next,
  }: {
    /** The version new runs start with; none before the first one. */
    current: WorkflowDefinition | undefined;
    next: number;
  },
): DraftCheck {
  const definition = definitionFrom(id, next, draft);
  const found = [
    ...holesOf(definition),
    ...draftProblems(definition).filter(
      p => !/^start: no block |^\w+: no block $/.test(p),
    ),
  ];
  if (current && !found.length) found.push(...useProblems(current, definition));
  return {
    problems: [...new Set(found)].map(p => locate(p, definition)),
    blocks: Object.fromEntries(
      Object.entries(definition.blocks).map(([key, block]) => {
        const type = blockType(block.type, block.version);
        return [
          key,
          {
            takes: attempt(() => type?.takes(block.config) ?? null, null),
            outputs: attempt(() => outputsOfBlock(block), []).map(
              ({ id: output, label, gives, required }) => ({
                id: output,
                label,
                gives,
                required,
              }),
            ),
            settings: attempt(() => settingsOf(definition, block), []),
            ends: attempt(() => type?.ends?.(block.config) ?? null, null),
            adds: attempt(() => type?.adds?.(key, definition) ?? [], []),
            variables: attempt(() => ownVariables(block), []),
            newer: attempt(() => type?.newer?.(block.config) ?? null, null),
          },
        ];
      }),
    ),
    variables: attempt(() => listVariables(definition), []),
    current: current?.version ?? null,
    next,
    changed: !current || !isDeepStrictEqual(draftOf(current), draft),
  };
}

/** The version a draft without problems becomes. */
export const versionFrom = (
  id: string,
  version: number,
  draft: WorkflowDraft,
): WorkflowDefinition => parseWorkflow(definitionFrom(id, version, draft));

/** What the editor has to know about a type of block. */
export type BlockTypeView = {
  type: string;
  version: number;
  title: string;
  description: string;
  look: BlockLook;
  ends: boolean;
  /** Whether the number of passes of a run is limited. */
  guarded: boolean;
  fields: BlockField[];
  events: { on: string; label: string }[];
  offers: (BlockOffer & { takes: string | null; only?: WorkflowKind })[];
};

export function blockTypeViews(
  /** What can be picked for each `source` field. */
  sources: Record<string, { value: string; label: string }[]> = {},
): BlockTypeView[] {
  const resolve = (field: BlockField): BlockField => {
    const { key, label, help } = field;
    switch (field.kind) {
      case 'source':
        return {
          kind: 'choice',
          key,
          label,
          help,
          options: sources[field.source] ?? [],
        };
      case 'group':
        return { ...field, fields: field.fields.map(resolve) };
      case 'list':
        return { ...field, item: field.item.map(resolve) };
      case 'variants':
        return {
          ...field,
          options: field.options.map(o => ({
            ...o,
            fields: o.fields.map(resolve),
          })),
        };
      default:
        return field;
    }
  };
  const place = ({ look }: { look: BlockLook }) => {
    const at = GROUPS.indexOf(look.group);
    return at < 0 ? GROUPS.length : at;
  };
  const types = [...blockTypes()].sort((a, b) => place(a) - place(b));
  return types.map(type => ({
    type: type.type,
    version: type.version,
    title: type.title,
    description: type.description,
    look: type.look,
    ends: !!type.ends,
    guarded: !type.ends && !type.elsewhere,
    fields: type.fields.map(resolve),
    events: Object.keys(type.events ?? {}).map(on => ({
      on,
      label: events().get(on)!.label,
    })),
    offers: (type.offers ?? []).map(offer => ({
      ...offer,
      takes: attempt(() => type.takes(offer.config), null),
      only: attempt(() => type.only?.(offer.config), undefined),
    })),
  }));
}

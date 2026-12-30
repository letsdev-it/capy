import { START } from '../workflowLayout';
import type { Point } from '../workflowTypes';
import type { BlockKind, Draft, DraftBlock, Offer, Work } from './types';

/** What people do to a draft, without anything about the screen. */

/** Prefixes of variables that are not blocks. */
const RESERVED = ['const', 'task', 'run'];

/** A name for the code made of what people wrote. */
export function slug(text: string): string {
  const plain = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[_0-9]+|_+$/g, '')
    .slice(0, 40);
  return plain || 'x';
}

/** The first of `x`, `x_2`, `x_3` that is not taken. */
export function free(
  wanted: string,
  taken: (name: string) => boolean,
  between = '_',
): string {
  let name = wanted;
  for (let i = 2; taken(name); i++) name = `${wanted}${between}${i}`;
  return name;
}

export const kindOf = (
  kinds: BlockKind[],
  { type, version }: Pick<DraftBlock, 'type' | 'version'>,
) => kinds.find(k => k.type === type && k.version === version);

/** Adds a trigger, unless there is one: only one may respond to an event. */
export function addTrigger(
  { draft, layout }: Work,
  on: string,
  at?: Point,
  to: string | null = null,
): Work & { added: string } {
  const there = draft.triggers.find(t => t.on === on);
  if (there) return { draft, layout, added: there.id };
  const added = free(
    slug(on.split('.').at(-1)!),
    n => n in draft.blocks || draft.triggers.some(t => t.id === n),
  );
  return {
    draft: { ...draft, triggers: [...draft.triggers, { id: added, on, to }] },
    layout: at ? { ...layout, [added]: at } : layout,
    added,
  };
}

export function removeTrigger({ draft, layout }: Work, id: string): Work {
  const { [id]: _, ...places } = layout;
  return {
    draft: { ...draft, triggers: draft.triggers.filter(t => t.id !== id) },
    layout: places,
  };
}

/** Adds what was picked, and connects it to a way out that has no end yet. */
export function addOffer(
  { draft, layout }: Work,
  kinds: BlockKind[],
  kind: Pick<BlockKind, 'type' | 'version'>,
  offer: Offer,
  at: Point,
  from?: { block: string; output?: string },
): Work & { added: string } {
  const blocks = { ...draft.blocks };
  const places = { ...layout };
  const put = (
    { type, version }: Pick<BlockKind, 'type' | 'version'>,
    name: string,
    config: Record<string, unknown>,
    place: Point,
  ) => {
    const id = free(
      slug(name),
      n =>
        n in blocks ||
        RESERVED.includes(n) ||
        draft.triggers.some(t => t.id === n),
    );
    const title = free(
      name,
      n => Object.values(blocks).some(b => b.title === n),
      ' ',
    );
    blocks[id] = { type, version, title, config, next: {} };
    places[id] = place;
    return id;
  };
  const added = put(kind, offer.name ?? offer.title, offer.config, at);
  if (offer.then) {
    const { output, name, config, ...other } = offer.then;
    const second = put(other, name, config, { x: at.x, y: at.y + 150 });
    blocks[added] = { ...blocks[added], next: { [output]: second } };
  }
  let { start, triggers } = draft;
  if (from?.block === START || (!start && !Object.keys(draft.blocks).length)) {
    start = added;
  } else if (from && triggers.some(t => t.id === from.block)) {
    triggers = triggers.map(t =>
      t.id === from.block ? { ...t, to: added } : t,
    );
  } else if (from?.output && blocks[from.block]) {
    const block = blocks[from.block];
    blocks[from.block] = {
      ...block,
      next: { ...block.next, [from.output]: added },
    };
  }
  let work: Work = {
    draft: { ...draft, blocks, start, triggers },
    layout: places,
  };
  // What a block brings has to be responded to, so that comes along.
  (kindOf(kinds, kind)?.events ?? []).forEach(({ on }, i) => {
    work = addTrigger(work, on, { x: at.x + 260, y: at.y + i * 90 });
  });
  return { ...work, added };
}

export function removeBlock(
  { draft, layout }: Work,
  kinds: BlockKind[],
  id: string,
): Work {
  const { [id]: _block, ...rest } = draft.blocks;
  const { [id]: _place, ...places } = layout;
  const blocks = Object.fromEntries(
    Object.entries(rest).map(([key, block]) => [
      key,
      {
        ...block,
        next: Object.fromEntries(
          Object.entries(block.next).filter(([, to]) => to !== id),
        ),
      },
    ]),
  );
  const events = (block: DraftBlock) =>
    (kindOf(kinds, block)?.events ?? []).map(e => e.on);
  const still = Object.values(blocks).flatMap(events);
  const gone = events(draft.blocks[id]).filter(on => !still.includes(on));
  return {
    draft: {
      ...draft,
      blocks,
      start: draft.start === id ? null : draft.start,
      // Nothing brings their events any more.
      triggers: draft.triggers
        .filter(t => !gone.includes(t.on))
        .map(t => (t.to === id ? { ...t, to: null } : t)),
    },
    layout: places,
  };
}

export const change = (
  draft: Draft,
  id: string,
  patch: Partial<DraftBlock>,
): Draft => ({
  ...draft,
  blocks: { ...draft.blocks, [id]: { ...draft.blocks[id], ...patch } },
});

/**
 * Puts another block in the place of one, with its name and its ways. Those the
 * new one does not have are shown as wrong until people lead them anew.
 */
export const replaceBlock = (
  draft: Draft,
  id: string,
  kind: Pick<BlockKind, 'type' | 'version'>,
  offer: Pick<Offer, 'config'>,
): Draft =>
  change(draft, id, {
    type: kind.type,
    version: kind.version,
    config: offer.config,
  });

/** Leads a way out of a block, the start or a trigger somewhere, or nowhere. */
export function connect(
  draft: Draft,
  from: string,
  output: string | null | undefined,
  to: string | null,
): Draft {
  if (from === START) return { ...draft, start: to };
  if (draft.triggers.some(t => t.id === from)) {
    return {
      ...draft,
      triggers: draft.triggers.map(t => (t.id === from ? { ...t, to } : t)),
    };
  }
  const block = draft.blocks[from];
  if (!block || !output) return draft;
  const { [output]: _, ...others } = block.next;
  return change(draft, from, {
    next: to ? { ...others, [output]: to } : others,
  });
}

/** A way out got another name, or none when it is gone. */
export function renameWay(
  next: DraftBlock['next'],
  from: string,
  to: string | null,
): DraftBlock['next'] {
  if (!(from in next) || (to !== null && to in next)) return next;
  return Object.fromEntries(
    Object.entries(next).flatMap(([key, target]) => {
      if (key !== from) return [[key, target]];
      return to === null ? [] : [[to, target]];
    }),
  );
}

const inBraces = (text: string, replace: (reference: string) => string) =>
  text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_, v) => `{{${replace(v)}}}`);

/** Variables are stored with ids of blocks, and people see the titles. */
export function toTitles(text: string, { blocks }: Draft): string {
  return inBraces(text, reference => {
    const [prefix] = reference.split('.', 1);
    const title = Object.hasOwn(blocks, prefix) ? blocks[prefix].title : '';
    return !title || RESERVED.includes(title) || /[{}]/.test(title)
      ? reference
      : title + reference.slice(prefix.length);
  });
}

export function toIds(text: string, { blocks }: Draft): string {
  const byTitle = Object.entries(blocks)
    .filter(([, b]) => b.title && !RESERVED.includes(b.title))
    // One title may begin with another.
    .sort(([, a], [, b]) => b.title.length - a.title.length);
  return inBraces(text, reference => {
    const found = byTitle.find(([, b]) => reference.startsWith(`${b.title}.`));
    return found
      ? found[0] + reference.slice(found[1].title.length)
      : reference;
  });
}

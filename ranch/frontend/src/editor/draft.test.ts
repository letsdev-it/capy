import { START } from '../workflowLayout';
import {
  addOffer,
  addTrigger,
  connect,
  free,
  removeBlock,
  removeTrigger,
  renameWay,
  slug,
  toIds,
  toTitles,
} from './draft';
import type { BlockKind, Draft, Offer, Work } from './types';

const offer = (title: string, more: Partial<Offer> = {}): Offer => ({
  title,
  description: '',
  config: {},
  takes: 'result',
  ...more,
});
const kind = (type: string, events: BlockKind['events'] = []): BlockKind => ({
  type,
  version: 1,
  title: type,
  description: '',
  look: { group: 'All', icon: '', color: 'grey' },
  ends: false,
  guarded: true,
  fields: [],
  events,
  offers: [],
});
const kinds = [
  kind('prompt'),
  kind('capy'),
  kind('watch', [{ on: 'thing.merged', label: 'Merged' }]),
];
const empty: Work = {
  draft: { title: 'T', constants: {}, start: null, blocks: {}, triggers: [] },
  layout: {},
};
const pair = offer('Prompt and Capy', {
  name: 'Prompt',
  then: { output: 'next', type: 'capy', version: 1, name: 'Capy', config: {} },
});
const at = { x: 0, y: 0 };

it('makes ids of titles', () => {
  expect(slug('Zażółć gęślą JAŹŃ!')).toBe('zazolc_gesla_jazn');
  expect(slug('2 opinie')).toBe('opinie');
  expect(slug('???')).toBe('x');
  expect(free('a', n => ['a', 'a_2'].includes(n))).toBe('a_3');
});

it('adds a block with the one that comes along, and begins with the first', () => {
  const one = addOffer(empty, kinds, kinds[0], pair, at);
  expect(one.draft).toMatchObject({
    start: 'prompt',
    blocks: {
      prompt: { title: 'Prompt', next: { next: 'capy' } },
      capy: { title: 'Capy', next: {} },
    },
  });
  const two = addOffer(one, kinds, kinds[0], pair, at, {
    block: 'capy',
    output: 'done',
  });
  expect(two.added).toBe('prompt_2');
  expect(two.draft.start).toBe('prompt');
  expect(two.draft.blocks.capy.next).toEqual({ done: 'prompt_2' });
  // Titles are how people tell blocks apart.
  expect(two.draft.blocks.capy_2.title).toBe('Capy 2');
});

it('keeps a trigger for every event while a block brings it', () => {
  const work = addOffer(empty, kinds, kinds[2], offer('Merged'), at);
  expect(work.draft.blocks).toHaveProperty('merged');
  expect(work.draft.triggers).toEqual([
    { id: 'merged_2', on: 'thing.merged', to: null },
  ]);
  const led = connect(work.draft, 'merged_2', null, 'merged');
  expect(led.triggers[0].to).toBe('merged');
  const gone = removeBlock({ ...work, draft: led }, kinds, 'merged');
  expect(gone.draft).toMatchObject({ start: null, blocks: {}, triggers: [] });
});

it('lets people add and remove triggers of their own', () => {
  const one = addTrigger(empty, 'thing.merged', at);
  expect(one).toMatchObject({
    added: 'merged',
    draft: { triggers: [{ id: 'merged', on: 'thing.merged', to: null }] },
    layout: { merged: at },
  });
  // An event has one trigger, so the block that brings it finds it there.
  expect(addTrigger(one, 'thing.merged').draft).toBe(one.draft);
  const work = addOffer(one, kinds, kinds[2], offer('Watch'), at);
  expect(work.draft.triggers).toHaveLength(1);
  // Another block takes nothing away.
  const more = addOffer(work, kinds, kinds[1], offer('Capy'), at);
  expect(more.draft.triggers).toHaveLength(1);
  const { draft, layout } = removeTrigger(more, 'merged');
  expect(draft.triggers).toEqual([]);
  expect(layout).not.toHaveProperty('merged');
});

it('takes the ways to a removed block off', () => {
  const one = addOffer(empty, kinds, kinds[0], pair, at);
  const { draft, layout } = removeBlock(one, kinds, 'capy');
  expect(draft.blocks.prompt.next).toEqual({});
  expect(layout).toEqual({ prompt: at });
  expect(connect(draft, START, null, null).start).toBeNull();
});

it('lets a way follow the name of its way out', () => {
  expect(renameWay({ a: 'x', b: 'y' }, 'a', 'c')).toEqual({ c: 'x', b: 'y' });
  expect(renameWay({ a: 'x', b: 'y' }, 'a', null)).toEqual({ b: 'y' });
  // While somebody types, it may be the name of another one for a moment.
  expect(renameWay({ a: 'x', b: 'y' }, 'a', 'b')).toEqual({ a: 'x', b: 'y' });
});

it('shows variables with the titles of blocks and stores their ids', () => {
  const block = (title: string) => ({
    type: 'capy',
    version: 1,
    title,
    config: {},
    next: {},
  });
  const draft: Draft = {
    ...empty.draft,
    blocks: {
      capy: block('Writer'),
      capy_2: block('Writer. Again'),
      odd: block('task'),
    },
  };
  const stored =
    '{{capy.result}} {{capy_2.results.last(3)}} {{odd.result}} {{task.title}} {{no}}';
  const shown =
    '{{Writer.result}} {{Writer. Again.results.last(3)}} {{odd.result}} {{task.title}} {{no}}';
  expect(toTitles(stored, draft)).toBe(shown);
  expect(toIds(shown, draft)).toBe(stored);
  expect(toIds('{{ capy.result }}', draft)).toBe('{{capy.result}}');
});

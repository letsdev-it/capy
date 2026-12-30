import { render } from '@testing-library/react';
import type { Edge, ReactFlowProps } from '@xyflow/react';
import { Canvas } from './Canvas';
import { layoutWorkflow } from '../workflowLayout';
import type { BlockKind, Check, Draft, Work } from './types';

// Nothing has a size in jsdom, so the library would draw no ways here.
let flow: ReactFlowProps;
jest.mock('@xyflow/react', () => ({
  ...jest.requireActual('@xyflow/react'),
  ReactFlow: (props: ReactFlowProps) => {
    flow = props;
    return null;
  },
}));

const kinds: BlockKind[] = ['order', 'worker'].map(type => ({
  type,
  version: 1,
  title: type,
  description: '',
  look: { group: 'All', icon: '', color: 'grey' },
  ends: false,
  guarded: true,
  fields: [],
  events: [],
  offers: [],
}));
const block = (type: string, next: Record<string, string> = {}) => ({
  type,
  version: 1,
  title: type,
  config: {},
  next,
});
const output = (gives: string) => [
  { id: 'next', label: '', gives, required: true },
];
const check: Check = {
  problems: [],
  blocks: {
    a: { takes: 'result', settings: [], outputs: output('order') },
    b: { takes: 'order', settings: [], outputs: output('result') },
    c: { takes: 'order', settings: [], outputs: output('result') },
  },
  variables: [],
  next: 1,
  changed: true,
};

const draw = (draft: Partial<Draft>) => {
  const work: Work = {
    draft: {
      title: 'T',
      constants: {},
      start: 'a',
      blocks: {},
      triggers: [],
      ...draft,
    },
    layout: {},
  };
  const onConnect = jest.fn();
  render(
    <Canvas
      work={work}
      check={check}
      kinds={kinds}
      selected={null}
      onSelect={() => {}}
      onMove={() => {}}
      onConnect={onConnect}
      onRemove={() => {}}
      onDrop={() => {}}
      corner={null}
    />,
  );
  return onConnect;
};

it('draws every way, and in red one whose end takes something else', () => {
  draw({
    blocks: {
      a: block('order', { next: 'b' }),
      b: block('worker', { next: 'c' }),
      c: block('worker'),
    },
  });
  // From the start, to the worker that fits and to the one that does not.
  expect(
    flow.edges!.map((e: Edge) => [e.source, e.target, e.data!.mark]),
  ).toEqual([
    ['#start', 'a', undefined],
    ['a', 'b', undefined],
    ['b', 'c', 'wrong'],
  ]);
});

const drop = (from: string, on: string | null, isValid = false) => {
  const node = document.createElement('div');
  node.className = 'react-flow__node';
  node.innerHTML = '<div><span></span></div>';
  if (on) node.setAttribute('data-id', on);
  // Not on its handle, but anywhere on it.
  document.elementFromPoint = () => node.querySelector('span');
  flow.onConnectEnd!(new MouseEvent('mouseup', { clientX: 5, clientY: 5 }), {
    isValid,
    fromHandle: { type: 'source', nodeId: from, id: 'next' },
  } as any);
};

it('connects a block when the way is dropped anywhere on it', () => {
  const onConnect = draw({
    blocks: { a: block('order'), b: block('worker'), c: block('worker') },
  });
  drop('a', 'b');
  expect(onConnect).toHaveBeenLastCalledWith('a', 'next', 'b');
  // It says why it does not fit instead of doing nothing.
  drop('b', 'c');
  expect(onConnect).toHaveBeenLastCalledWith('b', 'next', 'c');
  expect(onConnect).toHaveBeenCalledTimes(2);
  // Beside the blocks, on itself, and where the library connects by itself.
  drop('a', null);
  drop('a', 'a');
  drop('a', 'b', true);
  expect(onConnect).toHaveBeenCalledTimes(2);
});

it('is the same drawing as in the list of workflows', () => {
  const blocks = {
    a: block('order', { next: 'b' }),
    b: block('worker', { next: 'a' }),
  };
  draw({ blocks });
  const { blocks: places, ways } = layoutWorkflow({
    start: 'a',
    blocks: ['a', 'b'].map(id => ({ id, ends: null })),
    triggers: [],
    ways: [
      { from: 'a', output: 'next', label: '', to: 'b' },
      { from: 'b', output: 'next', label: '', to: 'a' },
    ],
  });
  for (const { id, position, width, height } of flow.nodes!) {
    expect({ ...position, width, height }).toEqual(places.get(id));
  }
  expect(flow.edges!.map(e => e.data!.points)).toEqual(ways.map(w => w.points));
});

it('offers the ways out that lead nowhere yet', () => {
  draw({
    start: null,
    blocks: { a: block('order', { next: 'gone' }), b: block('worker') },
  });
  const open = (id: string) =>
    (flow.nodes!.find(n => n.id === id)!.data as any).outputs.map(
      (o: any) => o.open,
    );
  expect(open('#start')).toEqual([true]);
  expect(open('b')).toEqual([true]);
  expect(flow.edges).toEqual([]);
});

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { BlockKind, Check, Draft } from './types';
import WorkflowEditor from './WorkflowEditor';

const fetchMock = jest.fn();
jest.mock('@backstage/core-plugin-api', () => {
  // The same objects every time, as in Backstage.
  const apis: Record<string, object> = {
    discovery: { getBaseUrl: async () => '/api/capy' },
    fetch: { fetch: (...args: unknown[]) => fetchMock(...args) },
  };
  return {
    discoveryApiRef: 'discovery',
    fetchApiRef: 'fetch',
    useApi: (ref: string) => apis[ref],
  };
});

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (global as any).DOMMatrixReadOnly = class {
    m22 = 1;
  };
});

/** The editor knows neither of these. */
const kinds: BlockKind[] = [
  {
    type: 'oracle',
    version: 4,
    title: 'Oracle',
    description: 'Knows it all.',
    look: { group: 'Magic', icon: 'M0 0h1v1z', color: 'violet' },
    ends: false,
    guarded: true,
    events: [{ on: 'stars.aligned', label: 'Stars aligned' }],
    fields: [
      {
        kind: 'text',
        key: 'riddle',
        label: 'Riddle',
        lines: true,
        variables: true,
      },
      {
        kind: 'variants',
        key: 'mode',
        label: 'Mode',
        options: [
          { value: 'plain', label: 'Plain', initial: {}, fields: [] },
          {
            value: 'many',
            label: 'Many answers',
            initial: { answers: [{ id: 'a', label: 'A' }] },
            fields: [
              {
                kind: 'list',
                key: 'answers',
                label: 'Answers',
                add: 'Add an answer',
                identity: 'id',
                initial: { id: 'answer', label: '' },
                item: [
                  { kind: 'text', key: 'label', label: 'Label' },
                  { kind: 'text', key: 'id', label: 'Value' },
                ],
              },
            ],
          },
        ],
      },
      { kind: 'flag', key: 'loud', label: 'Out loud' },
      { kind: 'json', key: 'extra', label: 'Extra', optional: true },
      {
        kind: 'choice',
        key: 'pace',
        label: 'Pace',
        none: 'As usual',
        options: [{ value: 'fast', label: 'Fast' }],
      },
      { kind: 'number', key: 'price', label: 'Price' },
    ],
    offers: [
      {
        title: 'Oracle',
        description: 'Knows it all.',
        config: { riddle: '', mode: 'plain' },
        takes: 'result',
      },
    ],
  },
  {
    type: 'stop',
    version: 1,
    title: 'Stop',
    description: 'The end.',
    look: { group: 'Ends', icon: 'M0 0h1v1z', color: 'grey' },
    ends: true,
    guarded: false,
    events: [],
    fields: [],
    offers: [
      { title: 'Stop', description: 'The end.', config: {}, takes: 'result' },
    ],
  },
];

/** As the backend would, for these two. */
function check(draft: Draft): Check {
  const blocks: Check['blocks'] = {};
  const problems: Check['problems'] = [];
  for (const [id, block] of Object.entries(draft.blocks)) {
    const { mode, answers = [], riddle } = block.config as any;
    const ids = mode === 'many' ? answers.map((a: any) => a.id) : ['next'];
    blocks[id] = {
      takes: 'result',
      settings: [],
      outputs:
        block.type === 'stop'
          ? []
          : ids.map((x: string) => ({
              id: x,
              label: x === 'next' ? '' : x,
              gives: 'result',
              required: true,
            })),
      ...(block.type === 'oracle'
        ? {
            adds: [
              {
                title: 'Who asks',
                text: 'You are asked by ‹person›.',
                place: 'order.who',
                placed: String(riddle).includes('{{order.who}}'),
              },
              { title: 'Manners', text: 'Be polite.' },
            ],
            newer:
              riddle === 'old' && block.version === 4
                ? { version: 5, config: { ...block.config, riddle: 'new' } }
                : null,
            variables: [
              { name: 'order.who', title: 'order.who', type: 'string' },
            ],
          }
        : {}),
    };
    for (const o of blocks[id].outputs)
      if (!block.next[o.id])
        problems.push({ block: id, at: o.id, message: 'leads nowhere' });
    if (block.type === 'oracle' && !riddle)
      problems.push({
        block: id,
        at: 'riddle',
        message: 'has to be filled in',
      });
  }
  return {
    problems,
    blocks,
    variables: [
      { name: 'task.title', title: 'task.title', type: 'string' },
      ...Object.entries(draft.blocks)
        .filter(([, b]) => b.type === 'oracle')
        .map(([id, b]) => ({
          name: `${id}.result`,
          title: `${b.title}.result`,
          type: 'string',
        })),
    ],
    next: 1,
    changed: true,
  };
}

let stored: { draft: Draft; layout: object; revision: number };
let refuse: { status: number; body: object } | undefined;
const sent: { path: string; body: any }[] = [];

beforeEach(() => {
  stored = {
    draft: { title: 'T', constants: {}, start: null, blocks: {}, triggers: [] },
    layout: {},
    revision: 1,
  };
  refuse = undefined;
  sent.length = 0;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = url.replace('/api/capy', '');
    const reply = (body: object, status = 200) => ({
      ok: status < 400,
      status,
      statusText: '',
      json: async () => JSON.parse(JSON.stringify(body)),
    });
    if (!init) {
      return reply(
        path === '/workflows/blocks'
          ? { blocks: kinds }
          : { ...stored, base: null, check: check(stored.draft) },
      );
    }
    const body = JSON.parse(String(init.body));
    sent.push({ path, body });
    if (refuse) return reply(refuse.body, refuse.status);
    if (path.endsWith('/draft')) {
      stored = { ...body, revision: body.revision + 1 };
      return reply({
        revision: stored.revision,
        check: check(stored.draft),
      });
    }
    return reply({ version: 1, created: true });
  });
});

const open = async () => {
  const close = jest.fn();
  const published = jest.fn();
  const view = render(
    <WorkflowEditor id="w" close={close} published={published} />,
  );
  await screen.findByRole('complementary', { name: 'Blocks' });
  return { ...view, close, published };
};
const palette = () =>
  within(screen.getByRole('complementary', { name: 'Blocks' }));
const add = async (title: string) => {
  fireEvent.click(palette().getByRole('button', { name: title }));
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pick = async (label: string, option: string) => {
  fireEvent.mouseDown(screen.getByLabelText(label));
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
const saved = () => screen.findByText(/Draft saved/);

it('builds a workflow of blocks it does not know and publishes it', async () => {
  const { close, published } = await open();
  await add('Oracle');
  // Stored although it cannot be published yet.
  await waitFor(() => expect(stored.revision).toBe(2));
  await saved();
  expect(stored.draft.start).toBe('oracle');
  expect(screen.getByText('has to be filled in')).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Publish version 1' }),
  ).toBeDisabled();

  type('Riddle', 'What is ');
  fireEvent.click(
    screen.getByRole('button', { name: 'Insert a variable into Riddle' }),
  );
  fireEvent.click(
    await screen.findByRole('menuitem', { name: /^Oracle\.result/ }),
  );
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.config.riddle).toContain(
      '{{oracle.result}}',
    ),
  );
  expect(screen.getByLabelText('Riddle')).toHaveValue(
    stored.draft.blocks.oracle.config
      .riddle!.toString()
      .replace('oracle.result', 'Oracle.result'),
  );

  // Connected at once, as the oracle has a way out that leads nowhere.
  await saved();
  await add('Stop');
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.next).toEqual({ next: 'stop' }),
  );
  await saved();
  fireEvent.click(screen.getByRole('button', { name: 'Publish version 1' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(published).toHaveBeenCalled();
  expect(sent.at(-1)).toEqual({
    path: '/workflows/w/publish',
    body: { revision: stored.revision },
  });
});

it('shows what the system adds and lets the text say where', async () => {
  await open();
  await add('Oracle');
  expect(await screen.findByText('What the system adds')).toBeInTheDocument();
  expect(screen.getByText('You are asked by ‹person›.')).toBeInTheDocument();
  expect(screen.getByText('Manners').closest('summary')).toHaveTextContent(
    'after the text',
  );
  const who = () => screen.getByText('Who asks').closest('summary');
  expect(who()).toHaveTextContent('after the text');
  fireEvent.click(
    screen.getByRole('button', { name: 'Insert a variable into Riddle' }),
  );
  expect(await screen.findByText('This order')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: /^order\.who/ }));
  await waitFor(() => expect(who()).toHaveTextContent('{{order.who}}'));
});

it('offers a newer version of a block, and going back undoes it', async () => {
  await open();
  await add('Oracle');
  type('Riddle', 'old');
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.config.riddle).toBe('old'),
  );
  const update = await screen.findByRole('button', {
    name: 'Update the block',
  });
  // Changes that come at once are undone together.
  const later = Date.now() + 5000;
  const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
  fireEvent.click(update);
  clock.mockRestore();
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.config.riddle).toBe('new'),
  );
  expect(
    screen.queryByRole('button', { name: 'Update the block' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.config.riddle).toBe('old'),
  );
});

it('keeps a block that is not installed until another one takes its place', async () => {
  stored = {
    draft: {
      title: 'W',
      constants: {},
      start: 'gone',
      blocks: {
        gone: {
          type: 'crystal_ball',
          version: 2,
          title: 'Look ahead',
          config: { secret: 1 },
          next: { next: 'stop' },
        },
        stop: { type: 'stop', version: 1, title: 'Stop', config: {}, next: {} },
      },
      triggers: [],
    },
    layout: {},
    revision: 1,
  };
  await open();
  const block = () => document.querySelector('[data-id="gone"]')!;
  expect(block()).toHaveTextContent('Missing block');
  expect(block()).toHaveTextContent('Look ahead');
  fireEvent.click(block());
  expect(
    await screen.findByText(/Here was the block “crystal_ball”, version 2/),
  ).toBeInTheDocument();
  await pick('Put another block here', 'Oracle');
  await waitFor(() =>
    expect(stored.draft.blocks.gone).toEqual({
      type: 'oracle',
      version: 4,
      title: 'Look ahead',
      config: { riddle: '', mode: 'plain' },
      next: { next: 'stop' },
    }),
  );
  expect(block()).not.toHaveTextContent('Missing block');
});

it('changes settings by their kinds, and ways out follow their names', async () => {
  await open();
  await add('Oracle');
  await pick('Mode', 'Many answers');
  fireEvent.click(screen.getByRole('button', { name: 'Add an answer' }));
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.config).toEqual({
      riddle: '',
      mode: 'many',
      answers: [
        { id: 'a', label: 'A' },
        { id: 'answer_2', label: '' },
      ],
    }),
  );
  await screen.findByLabelText('answer_2');
  await pick('answer_2', 'Oracle');
  fireEvent.change(screen.getAllByLabelText('Value')[1], {
    target: { value: 'no' },
  });
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.next).toEqual({ no: 'oracle' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Remove Answers 2' }));
  fireEvent.click(screen.getByLabelText('Out loud'));
  type('Extra', '{"a": ');
  expect(screen.getByText(/Not JSON yet/)).toBeInTheDocument();
  type('Extra', '{"a": 1}');
  await waitFor(() =>
    expect(stored.draft.blocks.oracle).toMatchObject({
      config: { loud: true, extra: { a: 1 } },
      next: {},
    }),
  );
  // What only one variant has goes away with it.
  await pick('Mode', 'Plain');
  await waitFor(() =>
    expect(stored.draft.blocks.oracle.config).toEqual({
      riddle: '',
      mode: 'plain',
      loud: true,
      extra: { a: 1 },
    }),
  );
});

it('leaves out settings nobody has picked', async () => {
  await open();
  await add('Oracle');
  const config = () => stored.draft.blocks.oracle.config;
  await pick('Pace', 'Fast');
  type('Price', '1.5');
  await waitFor(() =>
    expect(config()).toEqual({
      riddle: '',
      mode: 'plain',
      pace: 'fast',
      price: 1.5,
    }),
  );
  await pick('Pace', 'As usual');
  type('Price', '');
  await waitFor(() => expect(config()).toEqual({ riddle: '', mode: 'plain' }));
});

it('says where the problems are and leads to them', async () => {
  await open();
  await add('Oracle');
  await saved();
  fireEvent.click(screen.getByRole('button', { name: '2 problems' }));
  type('Name of the workflow', 'Riddles');
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Oracle (riddle): has to be filled in',
    }),
  );
  expect(screen.getByLabelText('Riddle')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Oracle' }));
  await waitFor(() =>
    expect(stored.draft).toMatchObject({
      title: 'Riddles',
      start: null,
      blocks: {},
    }),
  );
});

it('shows blocks in their groups and finds them', async () => {
  await open();
  const groups = palette()
    .getAllByRole('group')
    .map(g => g.getAttribute('aria-label'));
  expect(groups).toEqual(['Magic', 'Ends', 'Triggers']);
  fireEvent.change(screen.getByLabelText('Search blocks'), {
    target: { value: 'stop' },
  });
  expect(palette().queryByRole('button', { name: 'Oracle' })).toBeNull();
  expect(palette().getByRole('button', { name: 'Stop' })).toBeInTheDocument();
});

it('adds a trigger from the list, removes it and offers it again', async () => {
  await open();
  await add('Stop');
  await add('Stars aligned');
  expect(
    palette().getByRole('button', { name: 'Stars aligned' }),
  ).toBeDisabled();
  await pick('Leads to', 'Stop');
  await waitFor(() =>
    expect(stored.draft.triggers).toEqual([
      { id: 'aligned', on: 'stars.aligned', to: 'stop' },
    ]),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Remove Stars aligned' }));
  await waitFor(() => expect(stored.draft.triggers).toEqual([]));
  expect(
    palette().getByRole('button', { name: 'Stars aligned' }),
  ).toBeEnabled();
});

it('names a block, and its variables go by that name', async () => {
  await open();
  await add('Oracle');
  type('Name', 'Pythia');
  // The type stands above the name on the drawing.
  expect(document.querySelector('[data-id="oracle"]')).toHaveTextContent(
    /OraclePythia/,
  );
  expect(
    await screen.findByRole('button', { name: /{{Pythia\.result}}/ }),
  ).toBeInTheDocument();
  // The id stays, so nothing that reads it breaks.
  await waitFor(() => expect(stored.draft.blocks.oracle.title).toBe('Pythia'));
});

it('goes back and forth between changes, and stores where it stands', async () => {
  await open();
  const undo = () => screen.getByRole('button', { name: 'Undo' });
  const redo = () => screen.getByRole('button', { name: 'Redo' });
  expect(undo()).toBeDisabled();
  const clock = jest.spyOn(Date, 'now');
  let time = 1_000_000;
  const later = () => clock.mockReturnValue((time += 10_000));
  try {
    later();
    await add('Oracle');
    later();
    // Letters that come one after another are one change.
    type('Riddle', 'W');
    type('Riddle', 'Wh');
    type('Riddle', 'Why?');
    later();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Oracle' }));
    await waitFor(() => expect(stored.draft.blocks).toEqual({}));

    fireEvent.click(undo());
    await waitFor(() =>
      expect(stored.draft.blocks.oracle.config.riddle).toBe('Why?'),
    );
    expect(stored.draft.start).toBe('oracle');
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Oracle (next): leads nowhere',
      }),
    );
    fireEvent.keyDown(screen.getByLabelText('Riddle'), {
      key: 'z',
      metaKey: true,
    });
    expect(screen.getByLabelText('Riddle')).toHaveValue('');
    await waitFor(() =>
      expect(stored.draft.blocks.oracle.config.riddle).toBe(''),
    );
    fireEvent.keyDown(screen.getByLabelText('Riddle'), {
      key: 'z',
      metaKey: true,
      shiftKey: true,
    });
    expect(screen.getByLabelText('Riddle')).toHaveValue('Why?');
    // The search is not a part of the draft.
    fireEvent.keyDown(screen.getByLabelText('Search blocks'), {
      key: 'z',
      metaKey: true,
    });
    expect(screen.getByLabelText('Riddle')).toHaveValue('Why?');
    // Something new takes away what could be done again.
    expect(redo()).toBeEnabled();
    later();
    type('Riddle', 'Who?');
    expect(redo()).toBeDisabled();
  } finally {
    clock.mockRestore();
  }
});

it('stores the last change when it is closed at once', async () => {
  const { unmount } = await open();
  type('Name of the workflow', 'Quick');
  unmount();
  await waitFor(() => expect(stored.draft.title).toBe('Quick'));
});

it('does not overwrite what somebody else stored', async () => {
  await open();
  refuse = {
    status: 409,
    body: { error: { name: 'ConflictError', message: 'Somebody else' } },
  };
  type('Name of the workflow', 'Mine');
  expect(await screen.findByText('Somebody else')).toBeInTheDocument();
  refuse = undefined;
  stored.draft = { ...stored.draft, title: 'Theirs' };
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Open what is stored' }),
    );
  });
  expect(await screen.findByLabelText('Name of the workflow')).toHaveValue(
    'Theirs',
  );
});

it('keeps constants with their types', async () => {
  await open();
  type('New constant', 'max_rounds');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await pick('Type', 'Number');
  type('max_rounds', '3');
  await waitFor(() =>
    expect(stored.draft.constants).toEqual({ max_rounds: 3 }),
  );
  const dialog = screen.getByRole('dialog', { name: 'Workflow editor' });
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Remove max_rounds' }),
  );
  await waitFor(() => expect(stored.draft.constants).toEqual({}));
});
